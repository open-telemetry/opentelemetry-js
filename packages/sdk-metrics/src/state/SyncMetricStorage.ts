/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Context, HrTime, Attributes } from '@opentelemetry/api';
import { context as contextApi } from '@opentelemetry/api';
import type { WritableMetricStorage } from './WritableMetricStorage';
import type { Accumulation, Aggregator } from '../aggregator/types';
import type { InstrumentDescriptor } from '../InstrumentDescriptor';
import type { IAttributesProcessor } from '../view/AttributesProcessor';
import { MetricStorage } from './MetricStorage';
import type { MetricData } from '../export/MetricData';
import { DeltaMetricProcessor } from './DeltaMetricProcessor';
import { TemporalMetricProcessor } from './TemporalMetricProcessor';
import type { Maybe } from '../utils';
import type { MetricCollectorHandle } from './MetricCollector';
import type { ExemplarFilter } from '../exemplar/ExemplarFilter';
import type { ExemplarReservoir } from '../exemplar/ExemplarReservoir';
import { AttributeHashMap } from './HashMap';
import type { Exemplar } from '../exemplar/Exemplar';

/**
 * Internal interface.
 *
 * Stores and aggregates {@link MetricData} for synchronous instruments.
 */
export class SyncMetricStorage<T extends Maybe<Accumulation>>
  extends MetricStorage
  implements WritableMetricStorage
{
  private _aggregationCardinalityLimit?: number;
  private _deltaMetricStorage: DeltaMetricProcessor<T>;
  private _temporalMetricStorage: TemporalMetricProcessor<T>;
  private _attributesProcessor?: IAttributesProcessor;
  private _exemplarFilter?: ExemplarFilter;
  private _exemplarReservoirFactory?: () => ExemplarReservoir;
  private _exemplarReservoirs = new AttributeHashMap<ExemplarReservoir>();

  constructor(
    instrumentDescriptor: InstrumentDescriptor,
    aggregator: Aggregator<T>,
    attributesProcessor: IAttributesProcessor | undefined,
    collectorHandles: MetricCollectorHandle[],
    aggregationCardinalityLimit?: number,
    exemplarFilter?: ExemplarFilter,
    exemplarReservoirFactory?: () => ExemplarReservoir
  ) {
    super(instrumentDescriptor);
    this._aggregationCardinalityLimit = aggregationCardinalityLimit;
    this._deltaMetricStorage = new DeltaMetricProcessor(
      aggregator,
      this._aggregationCardinalityLimit
    );
    this._temporalMetricStorage = new TemporalMetricProcessor(
      aggregator,
      collectorHandles,
      this._aggregationCardinalityLimit
    );
    this._attributesProcessor = attributesProcessor;
    this.hasAttributeProcessor = attributesProcessor !== undefined;
    this._exemplarFilter = exemplarFilter;
    this._exemplarReservoirFactory = exemplarReservoirFactory;
  }

  readonly hasAttributeProcessor: boolean;

  record(
    value: number,
    attributes: Attributes,
    context: Context | undefined,
    recordTime: number
  ) {
    // Keep the original measurement attributes for the exemplar reservoir:
    // exemplars must retain attributes that the view configuration drops from
    // the data point (the reservoir diffs them against the point attributes
    // at collection time to compute filteredAttributes).
    const measurementAttributes = attributes;
    if (this._attributesProcessor !== undefined) {
      attributes = this._attributesProcessor.process(
        attributes,
        context ?? contextApi.active()
      );
    }
    const pointAttributes = this._deltaMetricStorage.record(
      value,
      attributes,
      recordTime
    );

    if (this._exemplarFilter && this._exemplarReservoirFactory) {
      const exemplarContext = context ?? contextApi.active();
      if (
        this._exemplarFilter.shouldSample(
          value,
          recordTime,
          attributes,
          exemplarContext
        )
      ) {
        const reservoir = this._exemplarReservoirs.getOrDefault(
          pointAttributes,
          this._exemplarReservoirFactory
        );
        reservoir?.offer(
          value,
          recordTime,
          measurementAttributes,
          exemplarContext
        );
      }
    }
  }

  /**
   * Collects the metrics from this storage.
   *
   * Note: This is a stateful operation and may reset any interval-related
   * state for the MetricCollector.
   */
  collect(
    collector: MetricCollectorHandle,
    collectionTime: HrTime
  ): Maybe<MetricData> {
    const accumulations = this._deltaMetricStorage.collect();

    // Collect exemplars for each attribute set
    let exemplars: AttributeHashMap<Exemplar[]> | undefined;
    if (this._exemplarFilter) {
      exemplars = new AttributeHashMap<Exemplar[]>();
      for (const [
        attributes,
        reservoir,
        hashCode,
      ] of this._exemplarReservoirs.entries()) {
        const collected = reservoir.collect(attributes);
        if (collected.length > 0) {
          exemplars.set(attributes, collected, hashCode);
        }
      }
      // Start over like the delta storage does, so that the number of retained
      // reservoirs stays bounded by the cardinality limit.
      this._exemplarReservoirs = new AttributeHashMap();
    }

    return this._temporalMetricStorage.buildMetrics(
      collector,
      this._instrumentDescriptor,
      accumulations,
      collectionTime,
      exemplars
    );
  }
}
