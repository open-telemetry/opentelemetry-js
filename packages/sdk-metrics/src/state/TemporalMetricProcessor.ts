/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { HrTime } from '@opentelemetry/api';
import type {
  Accumulation,
  AccumulationRecord,
  Aggregator,
} from '../aggregator/types';
import type { MetricData } from '../export/MetricData';
import type { InstrumentDescriptor } from '../InstrumentDescriptor';
import { AggregationTemporality } from '../export/AggregationTemporality';
import type { Maybe } from '../utils';
import { OVERFLOW_ATTRIBUTES, OVERFLOW_HASH_CODE } from '../utils';
import type { MetricCollectorHandle } from './MetricCollector';
import { AttributeHashMap } from './HashMap';

/**
 * Remembers what was presented to a specific exporter.
 */
interface LastReportedHistory<T extends Maybe<Accumulation>> {
  /**
   * The last accumulation of metric data.
   */
  accumulations: AttributeHashMap<T>;
  /**
   * The timestamp the data was reported.
   */
  collectionTime: HrTime;
  /**
   * The AggregationTemporality used to aggregate reports.
   */
  aggregationTemporality: AggregationTemporality;
}

/**
 * Internal interface.
 *
 * Provides unique reporting for each collector. Allows synchronous collection
 * of metrics and reports given temporality values.
 */
export class TemporalMetricProcessor<T extends Maybe<Accumulation>> {
  private _aggregator: Aggregator<T>;
  private _cardinalityLimit: number;
  private _unreportedAccumulations = new Map<
    MetricCollectorHandle,
    AttributeHashMap<T>
  >();
  private _reportHistory = new Map<
    MetricCollectorHandle,
    LastReportedHistory<T>
  >();

  constructor(
    aggregator: Aggregator<T>,
    collectorHandles: MetricCollectorHandle[],
    aggregationCardinalityLimit?: number
  ) {
    this._aggregator = aggregator;
    this._cardinalityLimit = aggregationCardinalityLimit ?? 2000;
    collectorHandles.forEach(handle => {
      this._unreportedAccumulations.set(handle, new AttributeHashMap<T>());
    });
  }

  /** Snapshot only established cumulative history, before another report mutates it. */
  forkCumulative(collector: MetricCollectorHandle) {
    const last = this._reportHistory.get(collector);
    if (last?.aggregationTemporality !== AggregationTemporality.CUMULATIVE) {
      return undefined;
    }
    const copy = new TemporalMetricProcessor(
      this._aggregator,
      [collector],
      this._cardinalityLimit
    );
    copy._reportHistory.set(collector, {
      ...last,
      accumulations: last.accumulations.clone(),
    });
    return copy;
  }

  /** Apply only uncovered deltas without moving the last report time back. */
  recover(collector: MetricCollectorHandle, deltas: AttributeHashMap<T>) {
    const last = this._reportHistory.get(collector);
    if (last) {
      TemporalMetricProcessor.merge(
        last.accumulations,
        deltas,
        this._aggregator,
        this._cardinalityLimit
      );
    }
  }

  /** Stash shared measurements for all readers and detach this reader's interval. */
  takeAccumulations(
    collector: MetricCollectorHandle,
    current: AttributeHashMap<T>
  ) {
    this._stashAccumulations(current);
    return this._getMergedUnreportedAccumulations(collector);
  }

  /**
   * Builds the {@link MetricData} streams to report against a specific MetricCollector.
   * @param collector The information of the MetricCollector.
   * @param collectors The registered collectors.
   * @param instrumentDescriptor The instrumentation descriptor that these metrics generated with.
   * @param currentAccumulations The current accumulation of metric data from instruments.
   * @param collectionTime The current collection timestamp.
   * @returns The {@link MetricData} points or `null`.
   */
  buildMetrics(
    collector: MetricCollectorHandle,
    instrumentDescriptor: InstrumentDescriptor,
    currentAccumulations: AttributeHashMap<T>,
    collectionTime: HrTime
  ): Maybe<MetricData> {
    return this.report(
      collector,
      instrumentDescriptor,
      this.takeAccumulations(collector, currentAccumulations),
      collectionTime
    );
  }

  report(
    collector: MetricCollectorHandle,
    instrumentDescriptor: InstrumentDescriptor,
    unreportedAccumulations: AttributeHashMap<T>,
    collectionTime: HrTime
  ): Maybe<MetricData> {
    let result = unreportedAccumulations;
    let aggregationTemporality: AggregationTemporality;
    // Check our last report time.
    if (this._reportHistory.has(collector)) {
      const last = this._reportHistory.get(collector)!;
      const lastCollectionTime = last.collectionTime;
      aggregationTemporality = last.aggregationTemporality;

      // Use aggregation temporality + instrument to determine if we do a merge or a diff of
      // previous. We have the following four scenarios:
      // 1. Cumulative Aggregation (temporality) + Delta recording (sync instrument).
      //    Here we merge with our last record to get a cumulative aggregation.
      // 2. Cumulative Aggregation + Cumulative recording (async instrument).
      //    Cumulative records are converted to delta recording with DeltaMetricProcessor.
      //    Here we merge with our last record to get a cumulative aggregation.
      // 3. Delta Aggregation + Delta recording
      //    Calibrate the startTime of metric streams to be the reader's lastCollectionTime.
      // 4. Delta Aggregation + Cumulative recording.
      //    Cumulative records are converted to delta recording with DeltaMetricProcessor.
      //    Calibrate the startTime of metric streams to be the reader's lastCollectionTime.
      if (aggregationTemporality === AggregationTemporality.CUMULATIVE) {
        // We need to make sure the current delta recording gets merged into the previous cumulative
        // for the next cumulative recording.
        result = TemporalMetricProcessor.merge(
          last.accumulations,
          unreportedAccumulations,
          this._aggregator,
          this._cardinalityLimit
        );
      } else {
        result = TemporalMetricProcessor.calibrateStartTime(
          last.accumulations,
          unreportedAccumulations,
          lastCollectionTime
        );
      }
    } else {
      // Call into user code to select aggregation temporality for the instrument.
      aggregationTemporality = collector.selectAggregationTemporality(
        instrumentDescriptor.type
      );
    }

    // Update last reported (cumulative) accumulation.
    this._reportHistory.set(collector, {
      accumulations: result,
      collectionTime,
      aggregationTemporality,
    });

    const accumulationRecords = AttributesMapToAccumulationRecords(result);

    // do not convert to metric data if there is nothing to convert.
    if (accumulationRecords.length === 0) {
      return undefined;
    }

    return this._aggregator.toMetricData(
      instrumentDescriptor,
      aggregationTemporality,
      accumulationRecords,
      /* endTime */ collectionTime
    );
  }

  /**
   * Merges the current accumulations into the unreported accumulations of each
   * registered collector. Merging eagerly (instead of appending to a list)
   * keeps what is retained for a collector bounded by the cardinality limit,
   * no matter how often the other collectors collect before it does.
   */
  private _stashAccumulations(currentAccumulation: AttributeHashMap<T>) {
    for (const unreported of this._unreportedAccumulations.values()) {
      TemporalMetricProcessor.merge(
        unreported,
        currentAccumulation,
        this._aggregator,
        this._cardinalityLimit
      );
    }
  }

  private _getMergedUnreportedAccumulations(collector: MetricCollectorHandle) {
    const unreported = this._unreportedAccumulations.get(collector);
    this._unreportedAccumulations.set(collector, new AttributeHashMap<T>());
    return unreported ?? new AttributeHashMap<T>();
  }

  /**
   * Merges the current accumulations into the last ones. If a cardinality
   * limit is given, attribute sets that would exceed it are merged into the
   * overflow attribute set instead.
   */
  static merge<T extends Maybe<Accumulation>>(
    last: AttributeHashMap<T>,
    current: AttributeHashMap<T>,
    aggregator: Aggregator<T>,
    cardinalityLimit = 2000
  ) {
    const result = last;
    const iterator = current.entries();
    let next = iterator.next();
    while (next.done !== true) {
      const [originalKey, record, originalHash] = next.value;
      let key = originalKey;
      let hash = originalHash;
      if (!last.has(key, hash) && hash !== OVERFLOW_HASH_CODE) {
        // The overflow attribute set reserves one of the cardinality-limit
        // slots whether or not it is currently populated, so that a new
        // attribute set cannot push an already-tracked one into overflow.
        const size = last.has(OVERFLOW_ATTRIBUTES, OVERFLOW_HASH_CODE)
          ? last.size - 1
          : last.size;
        if (size >= cardinalityLimit - 1) {
          key = OVERFLOW_ATTRIBUTES;
          hash = OVERFLOW_HASH_CODE;
        }
      }
      if (last.has(key, hash)) {
        const lastAccumulation = last.get(key, hash);
        // last.has() returned true, lastAccumulation is present.
        const accumulation = aggregator.merge(lastAccumulation!, record);
        result.set(key, accumulation, hash);
      } else {
        result.set(key, record, hash);
      }

      next = iterator.next();
    }
    return result;
  }

  /**
   * Calibrate the reported metric streams' startTime to lastCollectionTime. Leaves
   * the new stream to be the initial observation time unchanged.
   */
  static calibrateStartTime<T extends Maybe<Accumulation>>(
    last: AttributeHashMap<T>,
    current: AttributeHashMap<T>,
    lastCollectionTime: HrTime
  ) {
    for (const [key, hash] of last.keys()) {
      const currentAccumulation = current.get(key, hash);
      currentAccumulation?.setStartTime(lastCollectionTime);
    }
    return current;
  }
}

// TypeScript complains about converting 3 elements tuple to AccumulationRecord<T>.
function AttributesMapToAccumulationRecords<T>(
  map: AttributeHashMap<T>
): AccumulationRecord<T>[] {
  return Array.from(map.entries()) as unknown as AccumulationRecord<T>[];
}
