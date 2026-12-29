/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { HrTime, Attributes } from '@opentelemetry/api';
import { millisToHrTime } from '@opentelemetry/core';
import type { Maybe } from '../utils';
import { OVERFLOW_ATTRIBUTES, OVERFLOW_HASH_CODE } from '../utils';
import type { Accumulation, Aggregator } from '../aggregator/types';
import { AttributeHashMap } from './HashMap';
import type { CollectionRound } from './MetricCollector';

interface Observation<T> {
  accumulation: T;
  round?: CollectionRound;
}

/**
 * Internal interface.
 *
 * Allows synchronous collection of metrics. This processor should allow
 * allocation of new aggregation cells for metrics and convert cumulative
 * recording to delta data points.
 */
export class DeltaMetricProcessor<T extends Maybe<Accumulation>> {
  private _activeCollectionStorage = new AttributeHashMap<T>();
  // Coverage follows the bounded, post-view series, including the single
  // overflow point. An empty or failed callback doesn't advance any series.
  private _cumulativeMemoStorage = new AttributeHashMap<Observation<T>>();
  private _pendingOverflow?: Observation<T>;
  private _cardinalityLimit: number;
  private _aggregator: Aggregator<T>;

  constructor(aggregator: Aggregator<T>, aggregationCardinalityLimit?: number) {
    this._aggregator = aggregator;
    this._cardinalityLimit = (aggregationCardinalityLimit ?? 2000) - 1;
  }

  /** Fork a drained baseline. Subsequent observations replace memo entries. */
  fork() {
    const copy = new DeltaMetricProcessor(
      this._aggregator,
      this._cardinalityLimit + 1
    );
    copy._cumulativeMemoStorage = this._cumulativeMemoStorage.clone();
    return copy;
  }

  record(value: number, attributes: Attributes, collectionTime: number) {
    let accumulation = this._activeCollectionStorage.get(attributes);

    if (!accumulation) {
      const hrTime = millisToHrTime(collectionTime);
      if (this._activeCollectionStorage.size >= this._cardinalityLimit) {
        const overflowAccumulation = this._activeCollectionStorage.getOrDefault(
          OVERFLOW_ATTRIBUTES,
          () => this._aggregator.createAccumulation(hrTime)
        );
        overflowAccumulation?.record(value);
        return;
      }

      accumulation = this._aggregator.createAccumulation(hrTime);
      this._activeCollectionStorage.set(attributes, accumulation);
    }

    accumulation?.record(value);
  }

  batchCumulate(
    measurements: AttributeHashMap<number>,
    collectionTime: HrTime,
    round?: CollectionRound
  ) {
    for (const [attributes, value, hashCode] of measurements.entries()) {
      if (
        this._cumulativeMemoStorage.size >= this._cardinalityLimit &&
        !this._cumulativeMemoStorage.has(attributes, hashCode)
      ) {
        // Multiple callbacks can contribute to the same overflow point.
        // Diff their combined value only once, when collection is complete.
        this._pendingOverflow ??= {
          accumulation: this._aggregator.createAccumulation(collectionTime),
          round,
        };
        this._pendingOverflow.accumulation?.record(value);
        continue;
      }

      const accumulation = this._aggregator.createAccumulation(collectionTime);
      accumulation?.record(value);
      this._recordCumulative(attributes, hashCode, accumulation, round);
    }
  }

  private _recordCumulative(
    attributes: Attributes,
    hashCode: string,
    accumulation: T,
    round?: CollectionRound
  ) {
    const previous = this._cumulativeMemoStorage.get(attributes, hashCode);
    // A later observation already included this interval. Equal rounds
    // are separate callbacks contributing to the same collection.
    if (round && previous?.round && previous.round.id > round.id) return;
    let delta =
      previous === undefined
        ? accumulation
        : this._aggregator.diff(previous.accumulation, accumulation);
    // The live temporal processor has already moved on. Recover the
    // previous end time for a late point only if there was no gap.
    if (round?.superseded && previous?.round?.id === round.id - 1) {
      delta?.setStartTime(previous.round.time);
    }
    const active = this._activeCollectionStorage.get(attributes, hashCode);
    if (active !== undefined) {
      delta = this._aggregator.merge(active, delta);
    }
    this._cumulativeMemoStorage.set(
      attributes,
      { accumulation, round },
      hashCode
    );
    this._activeCollectionStorage.set(attributes, delta, hashCode);
  }

  /**
   * Returns a collection of delta metrics. Start time is the when first
   * time event collected.
   */
  collect() {
    if (this._pendingOverflow !== undefined) {
      this._recordCumulative(
        OVERFLOW_ATTRIBUTES,
        OVERFLOW_HASH_CODE,
        this._pendingOverflow.accumulation,
        this._pendingOverflow.round
      );
      this._pendingOverflow = undefined;
    }
    const unreportedDelta = this._activeCollectionStorage;
    this._activeCollectionStorage = new AttributeHashMap();

    return unreportedDelta;
  }
}
