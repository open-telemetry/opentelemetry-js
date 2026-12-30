/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  BatchObservableCallback,
  Observable,
  ObservableCallback,
} from '@opentelemetry/api';
import { diag } from '@opentelemetry/api';
import type { ObservableInstrument } from '../Instruments';
import { isObservableInstrument } from '../Instruments';
import {
  BatchObservableResultImpl,
  ObservableResultImpl,
} from '../ObservableResult';
import { callWithTimeout, setEquals } from '../utils';
import type { CollectionRound } from './MetricCollector';
import type { AttributeHashMap } from './HashMap';
import type { AsyncWritableMetricStorage } from './WritableMetricStorage';

/**
 * Records for single instrument observable callback.
 */
interface ObservableCallbackRecord {
  callback: ObservableCallback;
  instrument: ObservableInstrument;
}

/**
 * Records for multiple instruments observable callback.
 */
interface BatchObservableCallbackRecord {
  callback: BatchObservableCallback;
  instruments: Set<ObservableInstrument>;
}

async function invokeCallback<
  T extends ObservableResultImpl | BatchObservableResultImpl,
>(
  callback: (result: T) => void | Promise<void>,
  result: T,
  round: CollectionRound | undefined,
  timeoutMillis?: number
) {
  try {
    const pending = callback(result);
    const frame = round?.frame;
    // Keep a direct await edge to the callback across the timeout race.
    const promise =
      pending && frame
        ? {
            [frame]: async () => {
              await pending;
            },
          }[frame]()
        : Promise.resolve(pending);
    if (timeoutMillis == null) {
      await promise;
    } else {
      // A callback without async context may itself be waiting for shutdown.
      // At its normal deadline, drain the buffer before releasing shutdown.
      // Keep a callback rejection distinct from the SDK's own timeout.
      await callWithTimeout(promise, timeoutMillis, error => {
        if (!round?.exporting?.draining) throw error;
      });
    }
  } finally {
    // A different callback may still be running. Freeze this buffer now.
    result._closed = true;
  }
}

/** Successful callback buffers, in completion order, for one observation round. */
export class Observations {
  readonly buffers = new Map<
    AsyncWritableMetricStorage,
    AttributeHashMap<number>[]
  >();
  readonly errors: unknown[] = [];

  add(
    instrument: ObservableInstrument,
    measurements: AttributeHashMap<number>
  ) {
    for (const storage of instrument._metricStorages) {
      const buffers = this.buffers.get(storage);
      if (buffers === undefined) {
        this.buffers.set(storage, [measurements]);
      } else {
        buffers.push(measurements);
      }
    }
  }
}

/**
 * An internal interface for managing ObservableCallbacks.
 *
 * Every registered callback associated with a set of instruments are be evaluated
 * exactly once during collection prior to reading data for that instrument.
 */
export class ObservableRegistry {
  private _callbacks: ObservableCallbackRecord[] = [];
  private _batchCallbacks: BatchObservableCallbackRecord[] = [];

  addCallback(callback: ObservableCallback, instrument: ObservableInstrument) {
    const idx = this._findCallback(callback, instrument);
    if (idx >= 0) {
      return;
    }
    this._callbacks.push({ callback, instrument });
  }

  removeCallback(
    callback: ObservableCallback,
    instrument: ObservableInstrument
  ) {
    const idx = this._findCallback(callback, instrument);
    if (idx < 0) {
      return;
    }
    this._callbacks.splice(idx, 1);
  }

  addBatchCallback(
    callback: BatchObservableCallback,
    instruments: Observable[]
  ) {
    // Create a set of unique instruments.
    const observableInstruments = new Set(
      instruments.filter(isObservableInstrument)
    );
    if (observableInstruments.size === 0) {
      diag.error(
        'BatchObservableCallback is not associated with valid instruments',
        instruments
      );
      return;
    }
    const idx = this._findBatchCallback(callback, observableInstruments);
    if (idx >= 0) {
      return;
    }
    this._batchCallbacks.push({ callback, instruments: observableInstruments });
  }

  removeBatchCallback(
    callback: BatchObservableCallback,
    instruments: Observable[]
  ) {
    // Create a set of unique instruments.
    const observableInstruments = new Set(
      instruments.filter(isObservableInstrument)
    );
    const idx = this._findBatchCallback(callback, observableInstruments);
    if (idx < 0) {
      return;
    }
    this._batchCallbacks.splice(idx, 1);
  }

  async observe(timeoutMillis?: number, round?: CollectionRound) {
    // A callback may itself collect. Keep even the completed callbacks'
    // observations local until all callbacks in this round have settled.
    const observations = new Observations();
    const results = await Promise.allSettled([
      ...this._observeCallbacks(observations, round, timeoutMillis),
      ...this._observeBatchCallbacks(observations, round, timeoutMillis),
    ]);

    for (const result of results) {
      if (result.status === 'rejected') {
        observations.errors.push(result.reason);
      }
    }
    return observations;
  }

  private _observeCallbacks(
    observations: Observations,
    round: CollectionRound | undefined,
    timeoutMillis?: number
  ) {
    return this._callbacks.map(async ({ callback, instrument }) => {
      const observableResult = new ObservableResultImpl(
        instrument._descriptor.name,
        instrument._descriptor.valueType
      );
      await invokeCallback(callback, observableResult, round, timeoutMillis);
      observations.add(instrument, observableResult._buffer);
    });
  }

  private _observeBatchCallbacks(
    observations: Observations,
    round: CollectionRound | undefined,
    timeoutMillis?: number
  ) {
    return this._batchCallbacks.map(async ({ callback, instruments }) => {
      const observableResult = new BatchObservableResultImpl();
      await invokeCallback(callback, observableResult, round, timeoutMillis);
      instruments.forEach(instrument => {
        const buffer = observableResult._buffer.get(instrument);
        if (buffer == null) {
          return;
        }
        observations.add(instrument, buffer);
      });
    });
  }

  private _findCallback(
    callback: ObservableCallback,
    instrument: ObservableInstrument
  ) {
    return this._callbacks.findIndex(record => {
      return record.callback === callback && record.instrument === instrument;
    });
  }

  private _findBatchCallback(
    callback: BatchObservableCallback,
    instruments: Set<ObservableInstrument>
  ) {
    return this._batchCallbacks.findIndex(record => {
      return (
        record.callback === callback &&
        setEquals(record.instruments, instruments)
      );
    });
  }
}
