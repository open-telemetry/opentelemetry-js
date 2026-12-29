/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { context, createContextKey, type HrTime } from '@opentelemetry/api';
import { millisToHrTime } from '@opentelemetry/core';
import type { AggregationTemporalitySelector } from '../export/AggregationSelector';
import type {
  CollectionResult,
  InstrumentType,
  ScopeMetrics,
} from '../export/MetricData';
import type {
  MetricCollectOptions,
  MetricProducer,
} from '../export/MetricProducer';
import type { ExportCollection, IMetricReader } from '../export/MetricReader';
import type { ForceFlushOptions, ShutdownOptions } from '../types';
import type { MeterProviderSharedState } from './MeterProviderSharedState';

const collectingReaders = new WeakMap<IMetricReader, Set<CollectionRound>>();
let nextCallbackId = 0;
const invokingReaders = new WeakSet<IMetricReader>();
const callbackRound = createContextKey(
  'OpenTelemetry SDK Metrics callback round'
);

// A standalone MeterProvider need not have a global ContextManager. Use
// Node's built-in async propagation when present without a browser import.
const LocalStorage =
  globalThis.process?.getBuiltinModule?.('node:async_hooks')?.AsyncLocalStorage;
const callbackStorage = LocalStorage && new LocalStorage<CollectionRound>();

/** A lifecycle call from an observation cannot wait for its own caller. */
export function inCallback(
  reader: IMetricReader,
  operation: 'shutdown' | 'forceFlush'
): boolean {
  const active = collectingReaders.get(reader);
  if (!active) return false;
  if (invokingReaders.has(reader)) return true;
  const current =
    callbackStorage?.getStore() ??
    (context.active().getValue(callbackRound) as CollectionRound | undefined);
  if (current) return active.has(current);
  // Standalone Chromium has async await frames but no async context.
  // Match only the active round awaiting this callback. A continuation
  // woken by the callback has its own ancestry. If unavailable, wait.
  if (!callbackStorage && typeof Error.captureStackTrace === 'function') {
    try {
      const trace: { stack?: string } = {};
      Error.captureStackTrace(trace, reader[operation]);
      const stack = trace.stack;
      if (typeof stack === 'string') {
        for (const round of active) {
          if (
            round.frame &&
            stack.includes('at async Object.' + round.frame + ' (')
          )
            return true;
        }
      }
    } catch {
      // Application-defined stack formatting can throw.
    }
  }
  return false;
}

async function observeInRound<T>(
  reader: IMetricReader,
  round: CollectionRound,
  observe: () => Promise<T>[]
): Promise<T[]> {
  if (callbackStorage) return Promise.all(callbackStorage.run(round, observe));

  // A synchronous guard must never extend into another caller's microtask.
  invokingReaders.add(reader);
  try {
    const pending = context.with(
      context.active().setValue(callbackRound, round),
      observe
    );
    return Promise.all(pending);
  } finally {
    invokingReaders.delete(reader);
  }
}

/** Shared by all series drained together for one reader. */
export interface CollectionRound {
  readonly id: number;
  readonly time: HrTime;
  superseded: boolean;
  readonly frame?: string;
  readonly exporting?: ExportCollection;
  overlapping?: boolean;
}

/** An SDK callback may itself be waiting for this reader to flush. */
export function isCollecting(reader: IMetricReader): boolean {
  return collectingReaders.has(reader);
}

/**
 * An internal opaque interface that the MetricReader receives as
 * MetricProducer. It acts as the storage key to the internal metric stream
 * state for each MetricReader.
 */
export class MetricCollector implements MetricProducer {
  private _sharedState: MeterProviderSharedState;
  private _metricReader: IMetricReader;
  private readonly _activeCollections = new Set<CollectionRound>();
  private _nextRound = 0;
  private _shutdown = false;

  constructor(
    sharedState: MeterProviderSharedState,
    metricReader: IMetricReader
  ) {
    this._sharedState = sharedState;
    this._metricReader = metricReader;
  }

  async collect(
    options?: MetricCollectOptions,
    exporting?: ExportCollection
  ): Promise<CollectionResult> {
    const round: CollectionRound = {
      exporting,
      frame:
        exporting &&
        !callbackStorage &&
        typeof Error.captureStackTrace === 'function'
          ? `otelMetricCallback${++nextCallbackId}`
          : undefined,
      id: ++this._nextRound,
      time: millisToHrTime(Date.now()),
      superseded: false,
    };
    const overlapping = this._activeCollections.size > 0;
    this._activeCollections.add(round);
    collectingReaders.set(this._metricReader, this._activeCollections);
    try {
      const meters = Array.from(this._sharedState.meterSharedStates.values());
      for (const meter of meters) meter.checkpoint(this, round);
      // Let the current callback stack and its microtasks finish first.
      // Never wait on another collection: its callback may await this one.
      if (overlapping) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      if (this._shutdown) {
        throw new Error('MetricReader is shutdown');
      }
      const observations = await observeInRound(this._metricReader, round, () =>
        meters.map(meter =>
          meter.observableRegistry.observe(options?.timeoutMillis, round)
        )
      );

      // A later round can finish first. Preserve the cumulative baseline
      // for each round it overtakes before updating the live processors.
      const overtaken: CollectionRound[] = [];
      for (const earlier of this._activeCollections) {
        if (earlier === round) break;
        round.overlapping = true;
        if (!earlier.superseded) {
          earlier.superseded = true;
          overtaken.push(earlier);
        }
      }
      const scopeMetrics: ScopeMetrics[] = [];
      const errors: unknown[] = [];
      for (const [index, meter] of meters.entries()) {
        const batch = observations[index];
        const scope = meter.collect(this, batch, round, overtaken);
        if (scope != null) scopeMetrics.push(scope);
        errors.push(...batch.errors);
      }

      return {
        resourceMetrics: { resource: this._sharedState.resource, scopeMetrics },
        errors,
      };
    } finally {
      this._activeCollections.delete(round);
      if (this._activeCollections.size === 0) {
        collectingReaders.delete(this._metricReader);
      }
    }
  }

  /**
   * Delegates for MetricReader.forceFlush.
   */
  async forceFlush(options?: ForceFlushOptions): Promise<void> {
    await this._metricReader.forceFlush(options);
  }

  /**
   * Delegates for MetricReader.shutdown.
   */
  async shutdown(options?: ShutdownOptions): Promise<void> {
    await this._metricReader.shutdown(options);
    this.onShutdown();
  }

  /** Prevent a deferred collection from invoking callbacks after shutdown. */
  onShutdown(): void {
    this._shutdown = true;
  }

  selectAggregationTemporality(instrumentType: InstrumentType) {
    return this._metricReader.selectAggregationTemporality(instrumentType);
  }

  selectAggregation(instrumentType: InstrumentType) {
    return this._metricReader.selectAggregation(instrumentType);
  }

  /**
   * Select the cardinality limit for the given {@link InstrumentType} for this
   * collector.
   */
  selectCardinalityLimit(instrumentType: InstrumentType): number {
    return this._metricReader.selectCardinalityLimit?.(instrumentType) ?? 2000;
  }
}

/**
 * An internal interface for MetricCollector. Exposes the necessary
 * information for metric collection.
 */
export interface MetricCollectorHandle {
  selectAggregationTemporality: AggregationTemporalitySelector;
  selectCardinalityLimit(instrumentType: InstrumentType): number;
}
