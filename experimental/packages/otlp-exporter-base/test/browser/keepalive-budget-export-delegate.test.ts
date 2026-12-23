/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as sinon from 'sinon';
import * as assert from 'assert';
import { ExportResultCode } from '@opentelemetry/core';
import type { ISerializer } from '@opentelemetry/otlp-transformer';
import type { IOtlpExportDelegate } from '../../src/otlp-export-delegate';
import type { ExporterMetrics } from '../../src/ExporterMetrics';
import { createKeepaliveBudgetExportDelegate } from '../../src/platform/browser/keepalive-budget-export-delegate';
import { createOtlpFetchExportDelegate } from '../../src/platform/browser/otlp-browser-http-export-delegate';
import { registerMockDiagLogger } from '../common/test-utils';

interface Item {
  id: number;
  size: number;
}

// 60KB is the max cumulative body size for keepalive
const BUDGET = 60 * 1024;
const BYTES_PER_ITEM = 1000;
// Written once per request, like the resource and scope in OTLP.
const ENVELOPE_BYTES = 400;
// An item is only added when it fits together with an envelope of its own, so
// the last one added still has room for two.
const FITTING_ITEMS = Math.floor(
  (BUDGET - 2 * ENVELOPE_BYTES) / BYTES_PER_ITEM
);

const serializer: ISerializer<Item[], unknown> = {
  serializeRequest: items =>
    new Uint8Array(
      items.reduce((total, item) => total + item.size, ENVELOPE_BYTES)
    ),
  deserializeResponse: () => undefined,
};

function makeItems(count: number, size = BYTES_PER_ITEM): Item[] {
  return Array.from({ length: count }, (_, id) => ({ id, size }));
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

function createStubDelegate() {
  return {
    export: sinon.stub(),
    forceFlush: sinon.stub().resolves(),
    shutdown: sinon.stub().resolves(),
    setMetrics: sinon.stub(),
  };
}

describe('KeepaliveBudgetExportDelegate', function () {
  let inner: ReturnType<typeof createStubDelegate>;
  let overflow: ReturnType<typeof createStubDelegate>;

  function create() {
    return createKeepaliveBudgetExportDelegate(
      inner as IOtlpExportDelegate<Item[]>,
      overflow as IOtlpExportDelegate<Item[]>,
      serializer
    );
  }

  beforeEach(function () {
    inner = createStubDelegate();
    overflow = createStubDelegate();
    registerMockDiagLogger();
  });

  afterEach(function () {
    delete (document as { visibilityState?: unknown }).visibilityState;
    sinon.restore();
  });

  it('passes the batch through while the page is visible', function () {
    const items = makeItems(FITTING_ITEMS + 20);
    const callback = sinon.stub();

    create().export(items, callback);

    sinon.assert.calledOnceWithExactly(inner.export, items, callback);
    sinon.assert.notCalled(overflow.export);
  });

  it('passes a batch that fits the budget through while the page is hidden', function () {
    setVisibility('hidden');
    const items = makeItems(FITTING_ITEMS);
    const callback = sinon.stub();

    create().export(items, callback);

    sinon.assert.calledOnceWithExactly(inner.export, items, callback);
    sinon.assert.notCalled(overflow.export);
  });

  it('fills the budget in input order and exports the rest separately', function () {
    setVisibility('hidden');
    const items = makeItems(FITTING_ITEMS + 20);

    create().export(items, sinon.stub());

    sinon.assert.calledOnce(inner.export);
    assert.deepStrictEqual(
      inner.export.firstCall.args[0],
      items.slice(0, FITTING_ITEMS)
    );
    sinon.assert.calledOnce(overflow.export);
    assert.deepStrictEqual(
      overflow.export.firstCall.args[0],
      items.slice(FITTING_ITEMS)
    );
    sinon.assert.callOrder(inner.export, overflow.export);
  });

  it('skips an item larger than the budget and keeps the ones behind it', function () {
    setVisibility('hidden');
    const [large, ...small] = makeItems(21);
    large.size = BUDGET + 1;

    create().export([large, ...small], sinon.stub());

    assert.deepStrictEqual(inner.export.firstCall.args[0], small);
    assert.deepStrictEqual(overflow.export.firstCall.args[0], [large]);
  });

  it('passes the batch through when no item fits', function () {
    setVisibility('hidden');
    const items = makeItems(3, BUDGET + 1);
    const callback = sinon.stub();

    create().export(items, callback);

    sinon.assert.calledOnceWithExactly(inner.export, items, callback);
    sinon.assert.notCalled(overflow.export);
  });

  it('reports one result after both exports finish', function () {
    setVisibility('hidden');
    const callback = sinon.stub();

    create().export(makeItems(FITTING_ITEMS + 20), callback);

    overflow.export.firstCall.args[1]({ code: ExportResultCode.SUCCESS });
    sinon.assert.notCalled(callback);
    inner.export.firstCall.args[1]({ code: ExportResultCode.SUCCESS });
    sinon.assert.calledOnceWithExactly(callback, {
      code: ExportResultCode.SUCCESS,
    });
  });

  it('reports a failure when either export fails', function () {
    setVisibility('hidden');
    const failure = {
      code: ExportResultCode.FAILED,
      error: new Error('page is gone'),
    };

    for (const failing of [inner, overflow]) {
      const callback = sinon.stub();
      create().export(makeItems(FITTING_ITEMS + 20), callback);
      for (const delegate of [inner, overflow]) {
        delegate.export.lastCall.args[1](
          delegate === failing ? failure : { code: ExportResultCode.SUCCESS }
        );
      }
      sinon.assert.calledOnceWithExactly(callback, failure);
    }
  });

  it('does not split a batch that is not a list of items', function () {
    setVisibility('hidden');
    const batch = { resourceMetrics: [] };
    const callback = sinon.stub();
    const delegate = createKeepaliveBudgetExportDelegate(
      inner as unknown as IOtlpExportDelegate<typeof batch>,
      overflow as unknown as IOtlpExportDelegate<typeof batch>,
      {
        serializeRequest: () => new Uint8Array(BUDGET + 1),
        deserializeResponse: () => undefined,
      }
    );

    delegate.export(batch, callback);

    sinon.assert.calledOnceWithExactly(inner.export, batch as never, callback);
    sinon.assert.notCalled(overflow.export);
  });

  it('forwards setMetrics, forceFlush and shutdown to both delegates', async function () {
    const delegate = create();
    const metrics = {} as ExporterMetrics<Item[]>;

    delegate.setMetrics(metrics);
    await delegate.forceFlush();
    await delegate.shutdown();

    for (const target of [inner, overflow]) {
      sinon.assert.calledWith(target.setMetrics, metrics);
      sinon.assert.calledOnce(target.forceFlush);
      sinon.assert.calledOnce(target.shutdown);
    }
  });

  it('sends the rest without keepalive, even with a concurrency limit of 1', async function () {
    setVisibility('hidden');
    const fetchStub = sinon
      .stub(globalThis, 'fetch')
      .callsFake(async () => new Response('', { status: 200 }));
    const metrics = { startExport: () => () => {} };
    const delegate = createOtlpFetchExportDelegate(
      {
        url: 'http://localhost:4318/v1/traces',
        headers: async () => ({}),
        concurrencyLimit: 1,
        timeoutMillis: 1000,
        compression: 'none',
      } as unknown as Parameters<typeof createOtlpFetchExportDelegate>[0],
      serializer,
      metrics as unknown as ExporterMetrics<Item[]>
    );

    const result = await new Promise(resolve =>
      delegate.export(makeItems(FITTING_ITEMS + 20), resolve)
    );

    assert.deepStrictEqual(result, { code: ExportResultCode.SUCCESS });
    assert.deepStrictEqual(
      fetchStub
        .getCalls()
        .map(({ args: [, init] }) => [
          init?.keepalive,
          (init?.body as Uint8Array).byteLength,
        ]),
      [
        [true, ENVELOPE_BYTES + FITTING_ITEMS * BYTES_PER_ITEM],
        [false, ENVELOPE_BYTES + 20 * BYTES_PER_ITEM],
      ]
    );
  });
});
