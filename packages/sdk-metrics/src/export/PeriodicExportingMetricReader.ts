/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as api from '@opentelemetry/api';
import {
  internal,
  ExportResultCode,
  globalErrorHandler,
} from '@opentelemetry/core';
import { ExportCollection, MetricReader } from './MetricReader';
import { AggregationTemporality } from './AggregationTemporality';
import { isCarriedForward } from '../state/AsyncMetricStorage';
import { inCallback, isCollecting } from '../state/MetricCollector';
import type { PushMetricExporter } from './MetricExporter';
import { callWithTimeout, hashAttributes, TimeoutError } from '../utils';
import { DataPointType, InstrumentType, type ScopeMetrics } from './MetricData';
import { splitMetricData } from './MetricDataSplitter';
import type { ShutdownOptions } from '../types';
import type { MetricProducer } from './MetricProducer';
import { OTEL_COMPONENT_TYPE_VALUE_PERIODIC_METRIC_READER } from '../semconv';

export type PeriodicExportingMetricReaderOptions = {
  /**
   * The backing exporter for the metric reader.
   */
  exporter: PushMetricExporter;
  /**
   * An internal milliseconds for the metric reader to initiate metric
   * collection.
   */
  exportIntervalMillis?: number;
  /**
   * Milliseconds for the async observable callback to timeout.
   */
  exportTimeoutMillis?: number;
  /**
   * **Note, this option is experimental**. Additional MetricProducers to use as a source of
   * aggregated metric data in addition to the SDK's metric data. The resource returned by
   * these MetricProducers is ignored; the SDK's resource will be used instead.
   * @experimental
   */
  metricProducers?: MetricProducer[];
  /**
   * Cardinality limits for the metric reader, applied per instrument. If not configured, defaults to 2000 time series per instrument. These are wrapped in a cardinalitySelector function that returns limits based on the instrument type, so they can be configured differently per type if desired.
   *
   */
  cardinalityLimits?: {
    counter?: number;
    gauge?: number;
    histogram?: number;
    upDownCounter?: number;
    observableCounter?: number;
    observableGauge?: number;
    observableUpDownCounter?: number;
    default?: number;
  };
  /**
   * The maximum number of metric data points in a batch that are provided to a
   * single export. If configured, the reader will split batches larger than
   * this size into smaller batches.
   */
  maxExportBatchSize?: number;
};

/**
 * {@link MetricReader} which collects metrics based on a user-configurable time interval, and passes the metrics to
 * the configured {@link PushMetricExporter}
 */
export class PeriodicExportingMetricReader extends MetricReader {
  private _interval?: ReturnType<typeof setInterval>;
  private _exporter: PushMetricExporter;
  private readonly _exportInterval: number;
  private readonly _exportTimeout: number;
  private readonly _maxExportBatchSize?: number;
  // Keep every admitted collection until its combined export finishes.
  private readonly _runs = new Map<ExportCollection, Promise<void>>();
  private _exporting?: Promise<void>;
  private _shutdownPromise?: Promise<void>;
  private _closePromise?: Promise<void>;
  private _shutdownState: 'open' | 'closing' | 'draining' | 'closed' = 'open';

  constructor(options: PeriodicExportingMetricReaderOptions) {
    const {
      exporter,
      exportIntervalMillis = 60000,
      metricProducers,
      cardinalityLimits,
      maxExportBatchSize,
    } = options;
    let { exportTimeoutMillis = 30000 } = options;

    super({
      aggregationSelector: exporter.selectAggregation?.bind(exporter),
      aggregationTemporalitySelector:
        exporter.selectAggregationTemporality?.bind(exporter),
      otelComponentType: OTEL_COMPONENT_TYPE_VALUE_PERIODIC_METRIC_READER,
      metricProducers,
      cardinalitySelector: (instrumentType: InstrumentType) => {
        const limits = {
          default: 2000,
          ...cardinalityLimits,
        };

        switch (instrumentType) {
          case InstrumentType.COUNTER:
            return limits.counter ?? limits.default;
          case InstrumentType.GAUGE:
            return limits.gauge ?? limits.default;
          case InstrumentType.HISTOGRAM:
            return limits.histogram ?? limits.default;
          case InstrumentType.OBSERVABLE_COUNTER:
            return limits.observableCounter ?? limits.default;
          case InstrumentType.OBSERVABLE_UP_DOWN_COUNTER:
            return limits.observableUpDownCounter ?? limits.default;
          case InstrumentType.OBSERVABLE_GAUGE:
            return limits.observableGauge ?? limits.default;
          case InstrumentType.UP_DOWN_COUNTER:
            return limits.upDownCounter ?? limits.default;
          default:
            return limits.default;
        }
      },
    });

    if (exportIntervalMillis <= 0) {
      throw Error('exportIntervalMillis must be greater than 0');
    }

    if (exportTimeoutMillis <= 0) {
      throw Error('exportTimeoutMillis must be greater than 0');
    }

    if (
      maxExportBatchSize !== undefined &&
      (!Number.isInteger(maxExportBatchSize) || maxExportBatchSize <= 0)
    ) {
      throw Error('maxExportBatchSize must be a positive integer');
    }

    if (exportIntervalMillis < exportTimeoutMillis) {
      if (
        'exportIntervalMillis' in options &&
        'exportTimeoutMillis' in options
      ) {
        // An invalid combination of values was explicitly provided.
        throw Error(
          'exportIntervalMillis must be greater than or equal to exportTimeoutMillis'
        );
      } else {
        // An invalid combination of value was implicitly provided.
        api.diag.info(
          `Timeout of ${exportTimeoutMillis} exceeds the interval of ${exportIntervalMillis}. Clamping timeout to interval duration.`
        );
        exportTimeoutMillis = exportIntervalMillis;
      }
    }

    this._exportInterval = exportIntervalMillis;
    this._exportTimeout = exportTimeoutMillis;
    this._exporter = exporter;
    this._maxExportBatchSize = maxExportBatchSize;
  }

  private async _runOnce(flush = false): Promise<void> {
    try {
      await this._doRun(flush);
    } catch (err) {
      globalErrorHandler(err);
    }
  }

  private async _doRun(flush: boolean): Promise<void> {
    if (this._runs.size && !flush) {
      api.diag.debug(
        'PeriodicExportingMetricReader: export already in progress, skipping'
      );
      return;
    }

    // Register ownership before invoking callbacks, including synchronous
    // callbacks which request another flush.
    const run = new ExportCollection(this._exportTimeout);
    const current = Promise.resolve().then(() => this._collectAndExport(run));
    this._runs.set(run, current);
    try {
      await current;
    } finally {
      this._runs.delete(run);
      if (this._shutdownState === 'draining' && !this._runs.size) {
        await this._closeExporter();
      }
    }
  }

  private async _collectAndExport(options: ExportCollection): Promise<void> {
    const collection = this.collect(options);
    // Reserve the exporter in SDK drain order, even if another producer
    // delays the combined result. Never reserve it while an SDK callback
    // could itself be waiting for a flush.
    await (options.sdk ? Promise.race([options.sdk, collection]) : collection);
    await this._withExporter(async () => {
      const { resourceMetrics, errors } = await collection;
      if (errors.length > 0) {
        api.diag.error(
          'PeriodicExportingMetricReader: metrics collection errors',
          ...errors
        );
      }

      const scopes = this._uncoveredMetrics(
        options,
        resourceMetrics.scopeMetrics
      );
      if (resourceMetrics.resource.asyncAttributesPending) {
        try {
          await resourceMetrics.resource.waitForAsyncAttributes?.();
        } catch (e) {
          api.diag.debug(
            'Error while resolving async portion of resource: ',
            e
          );
          globalErrorHandler(e);
        }
      }

      if (scopes.length === 0) {
        return;
      }

      const metrics =
        scopes === resourceMetrics.scopeMetrics
          ? resourceMetrics
          : { resource: resourceMetrics.resource, scopeMetrics: scopes };
      const batches = this._maxExportBatchSize
        ? splitMetricData(metrics, this._maxExportBatchSize)
        : [metrics];

      let anyErr: Error | null = null;
      for (const batch of batches) {
        try {
          const result = await callWithTimeout(
            internal._export(this._exporter, batch),
            this._exportTimeout
          );
          if (result.code !== ExportResultCode.SUCCESS) {
            const err = new Error(
              `PeriodicExportingMetricReader: metrics export failed (error ${result.error})`
            );
            anyErr = err;
          }
        } catch (e) {
          if (e instanceof TimeoutError) {
            api.diag.error(
              `PeriodicExportingMetricReader: metrics export timed out after ${this._exportTimeout}ms`
            );
            break;
          } else {
            api.diag.error(
              'PeriodicExportingMetricReader: metrics export threw error',
              e
            );
            anyErr = e instanceof Error ? e : new Error(String(e));
          }
        }
      }
      if (anyErr) {
        throw anyErr;
      }
    });
  }

  private _uncoveredMetrics(run: ExportCollection, scopes: ScopeMetrics[]) {
    const earlier: Set<string>[] = [];
    for (const pending of this._runs.keys()) {
      if (pending === run) break;
      earlier.push(pending.covered);
    }
    if (!earlier.length && !run.covered.size) return scopes;

    // The collector already removed covered deltas. Suppress only the
    // cumulative points actually seen in a newer run of the same stream.
    return scopes
      .map(({ scope, metrics }) => ({
        scope,
        metrics: metrics.flatMap(metric => {
          if (metric.aggregationTemporality === AggregationTemporality.DELTA) {
            return [metric];
          }
          const { name, unit, valueType } = metric.descriptor;
          const stream = JSON.stringify([
            scope.name,
            scope.version,
            scope.schemaUrl,
            name,
            unit,
            valueType,
            metric.dataPointType,
            metric.dataPointType === DataPointType.SUM && metric.isMonotonic,
          ]);
          const dataPoints = metric.dataPoints.filter(point => {
            const key = stream + hashAttributes(point.attributes);
            if (run.covered.has(key)) return false;
            if (!isCarriedForward(point)) {
              for (const pending of earlier) pending.add(key);
            }
            return true;
          });
          return dataPoints.length
            ? [{ ...metric, dataPoints } as typeof metric]
            : [];
        }),
      }))
      .filter(scope => scope.metrics.length > 0);
  }

  // Sequence calls to the exporter, leaving callbacks free to collect again.
  private async _withExporter(operation: () => Promise<void>): Promise<void> {
    const exporting = (this._exporting ?? Promise.resolve()).then(
      operation,
      operation
    );
    this._exporting = exporting;
    try {
      await exporting;
    } finally {
      if (this._exporting === exporting) this._exporting = undefined;
    }
  }

  protected override onInitialized(): void {
    // start running the interval as soon as this reader is initialized and keep handle for shutdown.
    this._interval = setInterval(() => {
      // this._runOnce never rejects. Using void operator to suppress @typescript-eslint/no-floating-promises.
      void this._runOnce();
    }, this._exportInterval);
    unrefTimer(this._interval);
  }

  protected override _isShutdown(): boolean {
    return this._shutdownState !== 'open';
  }

  protected async onForceFlush(): Promise<void> {
    if (this._shutdownState === 'open') await this._flush();
  }

  private async _flush(
    reentrant = inCallback(this, 'forceFlush')
  ): Promise<void> {
    if (
      (reentrant || this._shutdownState === 'open') &&
      this._runs.size &&
      isCollecting(this)
    ) {
      // Keep collection concurrent, but an independent flush must include
      // every drain already admitted when the caller arrived.
      const previous = reentrant ? undefined : this._awaitOngoingRuns();
      await this._runOnce(true);
      await previous;
    } else {
      await this._awaitOngoingRuns();
      // Share a fresh collection started by another waiter.
      if (this._runs.size) {
        await this._awaitOngoingRuns();
      } else if (this._shutdownState !== 'closed') {
        await this._runOnce();
      }
    }
    if (this._shutdownState !== 'closed') {
      await this._withExporter(() => this._exporter.forceFlush());
    }
  }

  private async _awaitOngoingRuns(): Promise<void> {
    // The original _runOnce handles each failure.
    if (this._runs.size) await Promise.allSettled(this._runs.values());
  }

  private _closeExporter(): Promise<void> {
    if (!this._closePromise) {
      this._shutdownState = 'closed';
      this._markShutdown();
      this._closePromise = this._withExporter(() => this._exporter.shutdown());
    }
    return this._closePromise;
  }

  override async shutdown(options?: ShutdownOptions): Promise<void> {
    // A callback must never join a shutdown waiting on its own collection.
    const reentrant = inCallback(this, 'shutdown');
    if (this._shutdownPromise && reentrant) return;
    this._shutdownPromise ??= super.shutdown();
    const completion = reentrant ? this._shutdownPromise : this._waitForClose();
    if (options?.timeoutMillis == null) return completion;
    await callWithTimeout(completion, options.timeoutMillis);
  }

  private async _waitForClose(): Promise<void> {
    let flushFailure: { error: unknown } | undefined;
    try {
      await this._shutdownPromise;
    } catch (error) {
      flushFailure = { error };
    }
    // A reentrant initiator can return before the last run closes the exporter.
    while (this._shutdownState === 'draining' && this._runs.size) {
      await this._awaitOngoingRuns();
    }
    if (this._closePromise) {
      try {
        await this._closePromise;
      } catch (closeError) {
        if (!flushFailure) throw closeError;
      }
    }
    if (flushFailure) throw flushFailure.error;
  }

  protected async onShutdown(): Promise<void> {
    if (this._interval) clearInterval(this._interval);
    this._shutdownState = 'closing';
    const reentrant = inCallback(this, 'shutdown');
    for (const run of this._runs.keys()) run.draining = true;
    let flushFailure: { error: unknown } | undefined;
    try {
      await this._flush(reentrant);
    } catch (error) {
      flushFailure = { error };
    }
    if (reentrant && this._runs.size) {
      // Let the caller resume. The last admitted run owns the final close.
      this._shutdownState = 'draining';
      if (flushFailure) throw flushFailure.error;
      return;
    }
    await this._awaitOngoingRuns();
    try {
      await this._closeExporter();
    } catch (closeError) {
      if (!flushFailure) throw closeError;
      globalErrorHandler(closeError);
    }
    if (flushFailure) throw flushFailure.error;
  }
}

// Node.js timers keep the process alive unless unref'd; browsers return a number.
function unrefTimer(timer: ReturnType<typeof setInterval>): void {
  const handle = timer as number | { unref?: () => void };
  if (typeof handle !== 'number') handle.unref?.();
}
