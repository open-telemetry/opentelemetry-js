/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { HrTime } from '@opentelemetry/api';
import type { Accumulation, Aggregator } from '../aggregator/types';
import type { InstrumentDescriptor } from '../InstrumentDescriptor';
import { MetricStorage } from './MetricStorage';
import type { MetricData } from '../export/MetricData';
import { AggregationTemporality } from '../export/AggregationTemporality';
import { DeltaMetricProcessor } from './DeltaMetricProcessor';
import { TemporalMetricProcessor } from './TemporalMetricProcessor';
import type { Maybe } from '../utils';
import type { CollectionRound, MetricCollectorHandle } from './MetricCollector';
import type { Observations } from './ObservableRegistry';
import { AttributeHashMap } from './HashMap';
import type { AsyncWritableMetricStorage } from './WritableMetricStorage';
import type { IAttributesProcessor } from '../view/AttributesProcessor';

// An overlapping cumulative report can include history carried forward
// verbatim. Only fresh observations can supersede a pending export.
const carried = new WeakSet<object>();
export function isCarriedForward(point: object) {
  return carried.has(point);
}

interface Processors<T extends Maybe<Accumulation>> {
  delta: DeltaMetricProcessor<T>;
  temporal: TemporalMetricProcessor<T>;
}

/**
 * Internal interface.
 *
 * Stores and aggregates {@link MetricData} for asynchronous instruments.
 */
export class AsyncMetricStorage<T extends Maybe<Accumulation>>
  extends MetricStorage
  implements AsyncWritableMetricStorage
{
  // A view can share this storage across readers, but both the observations
  // and the previous values used to compute deltas belong to one reader.
  private readonly _processors = new Map<
    MetricCollectorHandle,
    Processors<T>
  >();
  private readonly _snapshots = new WeakMap<CollectionRound, Processors<T>>();
  private readonly _aggregator: Aggregator<T>;
  private readonly _attributesProcessor?: IAttributesProcessor;
  private readonly _aggregationCardinalityLimit?: number;

  constructor(
    instrumentDescriptor: InstrumentDescriptor,
    aggregator: Aggregator<T>,
    attributesProcessor: IAttributesProcessor | undefined,
    collectorHandles: MetricCollectorHandle[],
    aggregationCardinalityLimit?: number
  ) {
    super(instrumentDescriptor);
    this._aggregator = aggregator;
    this._attributesProcessor = attributesProcessor;
    this._aggregationCardinalityLimit = aggregationCardinalityLimit;
    for (const collector of collectorHandles) {
      this._processors.set(collector, {
        delta: new DeltaMetricProcessor(
          aggregator,
          aggregationCardinalityLimit
        ),
        temporal: new TemporalMetricProcessor(
          aggregator,
          [collector],
          aggregationCardinalityLimit
        ),
      });
    }
  }

  record(
    collector: MetricCollectorHandle,
    measurements: AttributeHashMap<number>,
    observationTime: HrTime
  ) {
    const processors = this._processors.get(collector);
    if (processors === undefined) {
      // Without a view the instrument also references other readers' storages.
      return;
    }
    processors.delta.batchCumulate(
      this._process(measurements),
      observationTime
    );
  }

  private _process(measurements: AttributeHashMap<number>) {
    if (this._attributesProcessor === undefined) return measurements;
    const processed = new AttributeHashMap<number>();
    for (const [attributes, value] of measurements.entries()) {
      processed.set(this._attributesProcessor.process(attributes), value);
    }
    return processed;
  }

  /**
   * Apply all successful buffers and drain the processor without yielding.
   */
  collect(
    collector: MetricCollectorHandle,
    collectionTime: HrTime,
    observations?: Observations,
    round?: CollectionRound,
    overtaken?: CollectionRound[]
  ): Maybe<MetricData> {
    const processors = this._processors.get(collector);
    if (!processors) return undefined;
    let { delta, temporal } = processors;
    if (overtaken) {
      for (const earlier of overtaken) {
        const snapshot = temporal.forkCumulative(collector);
        if (snapshot) {
          this._snapshots.set(earlier, {
            delta: delta.fork(),
            temporal: snapshot,
          });
        }
      }
    }
    const originalRound = round;
    const snapshot = round && this._snapshots.get(round);
    if (round && snapshot) {
      this._snapshots.delete(round);
      ({ delta, temporal } = snapshot);
      // This isolated history has not moved past the pending observation.
      // Normal cumulative reset and start time rules apply.
      round = undefined;
    } else if (round?.superseded) {
      // Never rewind the latest report's timestamps. Cumulative snapshots
      // stand alone, but late deltas need the live per-series baselines.
      temporal = new TemporalMetricProcessor(
        this._aggregator,
        [collector],
        this._aggregationCardinalityLimit
      );
      if (
        collector.selectAggregationTemporality(
          this._instrumentDescriptor.type
        ) === AggregationTemporality.CUMULATIVE
      ) {
        delta = new DeltaMetricProcessor(
          this._aggregator,
          this._aggregationCardinalityLimit
        );
      }
    }
    const buffers = observations?.buffers.get(this);
    if (observations && buffers) {
      for (const buffer of buffers) {
        try {
          const processed = this._process(buffer);
          delta.batchCumulate(processed, collectionTime, round);
          if (delta !== processors.delta) {
            // The live memo rejects observations covered by a newer round.
            processors.delta.batchCumulate(
              processed,
              collectionTime,
              originalRound
            );
          }
        } catch (err) {
          observations.errors.push(err);
        }
      }
    }
    if (delta !== processors.delta) {
      processors.temporal.recover(collector, processors.delta.collect());
    }
    const fresh = delta.collect();
    const metric = temporal.buildMetrics(
      collector,
      this._instrumentDescriptor,
      fresh,
      collectionTime
    );
    if (
      metric?.aggregationTemporality === AggregationTemporality.CUMULATIVE &&
      (originalRound?.overlapping || originalRound?.superseded)
    ) {
      for (const point of metric.dataPoints) {
        if (!fresh.has(point.attributes)) carried.add(point);
      }
    }
    return metric;
  }
}
