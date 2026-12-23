/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ExportResult } from '@opentelemetry/core';
import { ExportResultCode } from '@opentelemetry/core';
import type { ISerializer } from '@opentelemetry/otlp-transformer';
import type { IOtlpExportDelegate } from '../../otlp-export-delegate';
import type { ExporterMetrics } from '../../ExporterMetrics';
import {
  getAvailableKeepaliveBudget,
  isDocumentHidden,
} from './transport/fetch-transport';

type Item<Internal> = Internal extends readonly (infer T)[] ? T : never;

/**
 * While the page is hidden, splits a batch that exceeds the keepalive budget:
 * the items that fit go out with `keepalive`, the rest in a second request
 * without it. The first survives the page being unloaded, the second is still
 * delivered when the page lives long enough.
 */
class KeepaliveBudgetExportDelegate<
  Internal,
  Response,
> implements IOtlpExportDelegate<Internal> {
  private readonly _delegate: IOtlpExportDelegate<Internal>;
  private readonly _overflowDelegate: IOtlpExportDelegate<Internal>;
  private readonly _serializer: ISerializer<Internal, Response>;

  constructor(
    delegate: IOtlpExportDelegate<Internal>,
    overflowDelegate: IOtlpExportDelegate<Internal>,
    serializer: ISerializer<Internal, Response>
  ) {
    this._delegate = delegate;
    this._overflowDelegate = overflowDelegate;
    this._serializer = serializer;
  }

  export(
    internalRepresentation: Internal,
    resultCallback: (result: ExportResult) => void
  ): void {
    if (!isDocumentHidden() || !Array.isArray(internalRepresentation)) {
      this._delegate.export(internalRepresentation, resultCallback);
      return;
    }

    const items = internalRepresentation as unknown as Item<Internal>[];
    const budget = getAvailableKeepaliveBudget();
    if (this._sizeOf(items) <= budget) {
      this._delegate.export(internalRepresentation, resultCallback);
      return;
    }

    const { fitting, overflow } = this._split(items, budget);
    if (fitting.length === 0) {
      // Nothing to protect, the transport sends the batch without keepalive.
      this._delegate.export(internalRepresentation, resultCallback);
      return;
    }

    let pending = 2;
    let result: ExportResult = { code: ExportResultCode.SUCCESS };
    const onResult = (partResult: ExportResult) => {
      if (partResult.code !== ExportResultCode.SUCCESS) {
        result = partResult;
      }
      pending--;
      if (pending === 0) {
        resultCallback(result);
      }
    };
    // The fitting part goes first so that it is the one to claim the budget.
    this._delegate.export(fitting as unknown as Internal, onResult);
    this._overflowDelegate.export(overflow as unknown as Internal, onResult);
  }

  async forceFlush(): Promise<void> {
    await Promise.all([
      this._delegate.forceFlush(),
      this._overflowDelegate.forceFlush(),
    ]);
  }

  async shutdown(): Promise<void> {
    await Promise.all([
      this._delegate.shutdown(),
      this._overflowDelegate.shutdown(),
    ]);
  }

  setMetrics(metrics: ExporterMetrics<Internal>): void {
    this._delegate.setMetrics(metrics);
    this._overflowDelegate.setMetrics(metrics);
  }

  private _sizeOf(items: Item<Internal>[]): number {
    return (
      this._serializer.serializeRequest(items as unknown as Internal)
        ?.byteLength ?? 0
    );
  }

  /**
   * Fills the budget in input order, skipping items that do not fit so that a
   * large one does not hold back smaller ones behind it.
   *
   * An item serialized alone carries its own resource and scope, so the sum of
   * such sizes is never less than the size of the items serialized together.
   * Each pass adds items by that upper bound, then measures what was really
   * used and offers the difference to the items that were skipped. That can
   * leave about one resource and scope worth of the budget unused, but never
   * exceeds it.
   */
  private _split(
    items: Item<Internal>[],
    budget: number
  ): { fitting: Item<Internal>[]; overflow: Item<Internal>[] } {
    const sizes = items.map(item => this._sizeOf([item]));
    const fits = new Array<boolean>(items.length).fill(false);
    let used = 0;
    let added = true;
    while (added) {
      added = false;
      for (let i = 0; i < items.length; i++) {
        if (!fits[i] && used + sizes[i] <= budget) {
          fits[i] = true;
          used += sizes[i];
          added = true;
        }
      }
      if (added) {
        used = this._sizeOf(items.filter((_, i) => fits[i]));
      }
    }
    return {
      fitting: items.filter((_, i) => fits[i]),
      overflow: items.filter((_, i) => !fits[i]),
    };
  }
}

/**
 * @param delegate exports everything except the overflow of a split batch
 * @param overflowDelegate exports that overflow. Separate, so that the second
 * request of a split batch does not count against the concurrency limit of the
 * first and take the place of another batch.
 * @param serializer used to measure items
 */
export function createKeepaliveBudgetExportDelegate<Internal, Response>(
  delegate: IOtlpExportDelegate<Internal>,
  overflowDelegate: IOtlpExportDelegate<Internal>,
  serializer: ISerializer<Internal, Response>
): IOtlpExportDelegate<Internal> {
  return new KeepaliveBudgetExportDelegate(
    delegate,
    overflowDelegate,
    serializer
  );
}
