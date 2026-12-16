/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as api from '@opentelemetry/api';
import type { AggregationTemporality } from './AggregationTemporality';
import type { MetricProducer } from './MetricProducer';
import type { CollectionResult, InstrumentType } from './MetricData';
import { callWithTimeout } from '../utils';
import type {
  CollectionOptions,
  ForceFlushOptions,
  ShutdownOptions,
} from '../types';
import type {
  AggregationSelector,
  AggregationTemporalitySelector,
} from './AggregationSelector';
import {
  DEFAULT_AGGREGATION_SELECTOR,
  DEFAULT_AGGREGATION_TEMPORALITY_SELECTOR,
} from './AggregationSelector';
import type { AggregationOption } from '../view/AggregationOption';
import type { CardinalitySelector } from './CardinalitySelector';
import { MetricReaderMetrics } from './MetricReaderMetrics';
import { VERSION } from '../version';
import {
  BindOnceFuture,
  hrTime,
  hrTimeDuration,
  hrTimeToSeconds,
} from '@opentelemetry/core';

export interface MetricReaderOptions {
  /**
   * Aggregation selector based on metric instrument types. If no views are
   * configured for a metric instrument, a per-metric-reader aggregation is
   * selected with this selector.
   *
   * <p> NOTE: the provided function MUST be pure
   */
  aggregationSelector?: AggregationSelector;
  /**
   * Aggregation temporality selector based on metric instrument types. If
   * not configured, cumulative is used for all instruments.
   *
   * <p> NOTE: the provided function MUST be pure
   */
  aggregationTemporalitySelector?: AggregationTemporalitySelector;
  /**
   * Cardinality selector based on metric instrument types. If not configured,
   * a default value is used.
   *
   * <p> NOTE: the provided function MUST be pure
   */
  cardinalitySelector?: CardinalitySelector;
  /**
   * **Note, this option is experimental**. Additional MetricProducers to use as a source of
   * aggregated metric data in addition to the SDK's metric data. The resource returned by
   * these MetricProducers is ignored; the SDK's resource will be used instead.
   * @experimental
   */
  metricProducers?: MetricProducer[];
  /**
   * The component type used for reporting self-observability SDK metrics.
   * @experimental This option is experimental and is subject to breaking changes in minor releases.
   */
  otelComponentType?: string;
}

/**
 * Reads metrics from the SDK. Implementations MUST follow the Metric Reader Specification as well as the requirements
 * listed in this interface. Consider extending {@link MetricReader} to get a specification-compliant base implementation
 * of this interface
 */
export interface IMetricReader {
  /**
   * Set the {@link MetricProducer} used by this instance. **This should only be called once by the
   * SDK and should be considered internal.**
   *
   * <p> NOTE: implementations MUST throw when called more than once
   *
   * @param metricProducer
   */
  setMetricProducer(metricProducer: MetricProducer): void;

  /**
   * Select the {@link AggregationOption} for the given {@link InstrumentType} for this
   * reader.
   *
   * <p> NOTE: implementations MUST be pure
   */
  selectAggregation(instrumentType: InstrumentType): AggregationOption;

  /**
   * Select the {@link AggregationTemporality} for the given
   * {@link InstrumentType} for this reader.
   *
   * <p> NOTE: implementations MUST be pure
   */
  selectAggregationTemporality(
    instrumentType: InstrumentType
  ): AggregationTemporality;

  /**
   * Select the cardinality limit for the given {@link InstrumentType} for this
   * reader.
   *
   * <p> NOTE: implementations MUST be pure
   */
  selectCardinalityLimit(instrumentType: InstrumentType): number;

  /**
   * Collect all metrics from the associated {@link MetricProducer}
   */
  collect(options?: CollectionOptions): Promise<CollectionResult>;

  /**
   * Shuts down the metric reader, the promise will reject after the optional timeout or resolve after completion.
   *
   * <p> NOTE: this operation MAY continue even after the promise rejects due to a timeout.
   * @param options options with timeout.
   */
  shutdown(options?: ShutdownOptions): Promise<void>;

  /**
   * Flushes metrics read by this reader, the promise will reject after the optional timeout or resolve after completion.
   *
   * <p> NOTE: this operation MAY continue even after the promise rejects due to a timeout.
   * @param options options with timeout.
   */
  forceFlush(options?: ForceFlushOptions): Promise<void>;
}

/**
 * A registered reader of metrics that, when linked to a {@link MetricProducer}, offers global
 * control over metrics.
 */
export abstract class MetricReader implements IMetricReader {
  // Tracks the shutdown state.
  private _shutdownOnce: BindOnceFuture<void>;
  // Tracks whether onShutdown() is currently executing the authorized shutdown sequence.
  private _shutdownInProgress = false;
  // Additional MetricProducers which will be combined with the SDK's output
  private _metricProducers: MetricProducer[];
  // MetricProducer used by this instance which produces metrics from the SDK
  private _sdkMetricProducer?: MetricProducer;
  // Metrics about the MetricReader itself
  private _selfObsMetrics: MetricReaderMetrics;
  private readonly _aggregationTemporalitySelector: AggregationTemporalitySelector;
  private readonly _aggregationSelector: AggregationSelector;
  private readonly _cardinalitySelector?: CardinalitySelector;
  private readonly _otelComponentType: string;

  constructor(options?: MetricReaderOptions) {
    this._aggregationSelector =
      options?.aggregationSelector ?? DEFAULT_AGGREGATION_SELECTOR;
    this._aggregationTemporalitySelector =
      options?.aggregationTemporalitySelector ??
      DEFAULT_AGGREGATION_TEMPORALITY_SELECTOR;
    this._metricProducers = options?.metricProducers ?? [];
    this._cardinalitySelector = options?.cardinalitySelector;
    this._otelComponentType =
      options?.otelComponentType ?? this.constructor.name;
    this._selfObsMetrics = new MetricReaderMetrics(
      this._otelComponentType,
      api.createNoopMeter()
    );
    this._shutdownOnce = new BindOnceFuture(this._shutdown, this);
  }

  private async _shutdown(): Promise<void> {
    this._shutdownInProgress = true;
    try {
      await this.onShutdown();
    } finally {
      this._shutdownInProgress = false;
    }
  }

  setMetricProducer(metricProducer: MetricProducer) {
    if (this._sdkMetricProducer) {
      // This check ensures the following requirement from the spec
      // (https://opentelemetry.io/docs/specs/otel/metrics/sdk/#metricreader):
      // > The SDK MUST NOT allow a `MetricReader` instance to be registered
      // > on more than one `MeterProvider` instance.
      //
      // So while the argument is a `MetricProducer`, the relevant user-level
      // error message is about the **MeterProvider**.
      throw new Error(
        'MetricReader can not be bound to a MeterProvider again.'
      );
    }
    this._sdkMetricProducer = metricProducer;
    this.onInitialized();
  }

  _setSelfObsMeterProvider(meterProvider: api.MeterProvider): void {
    const meter = meterProvider.getMeter('@opentelemetry/sdk-metrics', VERSION);
    this._selfObsMetrics = new MetricReaderMetrics(
      this._otelComponentType,
      meter
    );
  }

  selectAggregation(instrumentType: InstrumentType): AggregationOption {
    return this._aggregationSelector(instrumentType);
  }

  selectAggregationTemporality(
    instrumentType: InstrumentType
  ): AggregationTemporality {
    return this._aggregationTemporalitySelector(instrumentType);
  }

  selectCardinalityLimit(instrumentType: InstrumentType): number {
    return this._cardinalitySelector
      ? this._cardinalitySelector(instrumentType)
      : 2000; // default value if no selector is provided
  }

  /**
   * Handle once the SDK has initialized this {@link MetricReader}
   * Overriding this method is optional.
   */
  protected onInitialized(): void {
    // Default implementation is empty.
  }

  /**
   * Handle a shutdown signal by the SDK.
   *
   * <p> For push exporters, this should shut down any intervals and close any open connections.
   * @protected
   */
  protected abstract onShutdown(): Promise<void>;

  /**
   * Handle a force flush signal by the SDK.
   *
   * <p> In all scenarios metrics should be collected via {@link collect()}.
   * <p> For push exporters, this should collect and report metrics.
   * @protected
   */
  protected abstract onForceFlush(): Promise<void>;

  async collect(options?: CollectionOptions): Promise<CollectionResult> {
    if (this._sdkMetricProducer === undefined) {
      throw new Error('MetricReader is not bound to a MetricProducer');
    }

    // Subsequent invocations to collect are not allowed. SDKs SHOULD return some failure for these calls.
    if (this._shutdownOnce.isCalled) {
      throw new Error('MetricReader is shutdown');
    }

    return this._collect(this._sdkMetricProducer, options);
  }

  /**
   * Whether shutdown has been initiated.
   *
   * @protected
   */
  protected get _isShutdown(): boolean {
    return this._shutdownOnce.isCalled;
  }

  /**
   * Promise for the shared shutdown operation once shutdown has been initiated.
   *
   * @protected
   */
  protected get _shutdownPromise(): Promise<void> {
    return this._shutdownOnce.promise;
  }

  /**
   * Collect metrics during the final shutdown flush initiated by {@link shutdown()}.
   * Rejects unless shutdown is currently in progress.
   *
   * @protected
   */
  protected async _collectOnShutdown(
    options?: CollectionOptions
  ): Promise<CollectionResult> {
    if (!this._shutdownInProgress) {
      if (this._shutdownOnce.isCalled) {
        throw new Error('MetricReader is shutdown');
      }
      throw new Error(
        'MetricReader._collectOnShutdown can only be called during shutdown'
      );
    }

    if (this._sdkMetricProducer === undefined) {
      throw new Error('MetricReader is not bound to a MetricProducer');
    }

    return this._collect(this._sdkMetricProducer, options);
  }

  private async _collect(
    sdkMetricProducer: MetricProducer,
    options?: CollectionOptions
  ): Promise<CollectionResult> {
    const startTime = hrTime();
    const [sdkCollectionResults, ...additionalCollectionResults] =
      await Promise.all([
        sdkMetricProducer.collect({
          timeoutMillis: options?.timeoutMillis,
        }),
        ...this._metricProducers.map(producer =>
          producer.collect({
            timeoutMillis: options?.timeoutMillis,
          })
        ),
      ]);
    const endTime = hrTime();

    // Merge the results, keeping the SDK's Resource
    const errors = sdkCollectionResults.errors.concat(
      additionalCollectionResults.flatMap(result => result.errors)
    );

    const collectDuration = hrTimeToSeconds(hrTimeDuration(startTime, endTime));
    this._selfObsMetrics.recordCollection(
      collectDuration,
      errors.length > 0
        ? ((errors[0] as Error).name ?? 'collect_error')
        : undefined
    );

    const resource = sdkCollectionResults.resourceMetrics.resource;
    const scopeMetrics =
      sdkCollectionResults.resourceMetrics.scopeMetrics.concat(
        additionalCollectionResults.flatMap(
          result => result.resourceMetrics.scopeMetrics
        )
      );
    return {
      resourceMetrics: {
        resource,
        scopeMetrics,
      },
      errors,
    };
  }

  async shutdown(options?: ShutdownOptions): Promise<void> {
    let promise: Promise<void>;
    // Do not call shutdown again if it has already been called.
    if (this._shutdownOnce.isCalled) {
      api.diag.error('Cannot call shutdown twice.');
      promise = this._shutdownOnce.promise;
    } else {
      promise = this._shutdownOnce.call();
    }

    // No timeout if timeoutMillis is undefined or null.
    if (options?.timeoutMillis == null) {
      await promise;
    } else {
      await callWithTimeout(promise, options.timeoutMillis);
    }
  }

  async forceFlush(options?: ForceFlushOptions): Promise<void> {
    if (this._shutdownOnce.isCalled) {
      api.diag.warn('Cannot forceFlush on already shutdown MetricReader.');
      return;
    }

    // No timeout if timeoutMillis is undefined or null.
    if (options?.timeoutMillis == null) {
      await this.onForceFlush();
      return;
    }

    await callWithTimeout(this.onForceFlush(), options.timeoutMillis);
  }
}
