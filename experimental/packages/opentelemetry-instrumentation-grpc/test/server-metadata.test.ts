/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { EventEmitter } from 'events';
import type {
  Context,
  TextMapGetter,
  TextMapPropagator,
} from '@opentelemetry/api';
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { Metadata } from '@grpc/grpc-js';
import { GrpcInstrumentation } from '../src';

describe('server metadata extraction and response metadata wrapping', () => {
  const memoryExporter = new InMemorySpanExporter();
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter: memoryExporter })],
  });
  let contextManager: AsyncLocalStorageContextManager;
  let instrumentation: GrpcInstrumentation;

  function createPatchedUnaryHandler(
    inst: GrpcInstrumentation,
    handler: (call: any, cb: (err: null, res?: unknown) => void) => void
  ) {
    const patchServer = (inst as any)._patchServer();
    const handlers = new Map<string, { func: (...args: any[]) => void }>();
    const fakeServer = { handlers };
    const origRegister = function (
      this: typeof fakeServer,
      name: string,
      fn: (...args: any[]) => void
    ) {
      this.handlers.set(name, { func: fn });
      return true;
    };
    const patchedRegister = patchServer(origRegister);
    patchedRegister.call(
      fakeServer,
      '/pkg_test.GrpcTester/UnaryMethod',
      handler,
      (v: unknown) => v,
      (v: unknown) => v,
      'unary'
    );
    return handlers.get('/pkg_test.GrpcTester/UnaryMethod')!;
  }

  beforeEach(() => {
    memoryExporter.reset();
    contextManager = new AsyncLocalStorageContextManager().enable();
    context.setGlobalContextManager(contextManager);
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    instrumentation = new GrpcInstrumentation();
    instrumentation.setTracerProvider(provider);
  });

  afterEach(() => {
    propagation.disable();
    context.disable();
  });

  it('extracts missing, single string, binary, and multi-value metadata entries', () => {
    let observedMissing: string | string[] | undefined = 'sentinel';
    let observedSingle: string | string[] | undefined;
    let observedBinary: string | string[] | undefined;
    let observedMulti: string | string[] | undefined;
    let observedKeys: string[] = [];

    const inspectingPropagator: TextMapPropagator = {
      inject() {},
      fields() {
        return [];
      },
      extract(
        ctx: Context,
        carrier: unknown,
        getter: TextMapGetter<unknown>
      ): Context {
        observedMissing = getter.get(carrier, 'x-missing');
        observedSingle = getter.get(carrier, 'x-single');
        observedBinary = getter.get(carrier, 'x-binary-bin');
        observedMulti = getter.get(carrier, 'x-multi');
        observedKeys = getter.keys(carrier);
        return ctx;
      },
    };
    propagation.disable();
    propagation.setGlobalPropagator(inspectingPropagator);

    const handlerSet = createPatchedUnaryHandler(
      instrumentation,
      (_call, cb) => {
        cb(null, {});
      }
    );

    const metadata = new Metadata();
    metadata.set('x-single', 'one');
    metadata.set('x-binary-bin', Buffer.from('bin-value'));
    metadata.add('x-multi', 'first');
    metadata.add('x-multi', 'second');

    const call: any = new EventEmitter();
    call.metadata = metadata;
    call.sendMetadata = () => {};

    handlerSet.func(call, () => {});

    assert.strictEqual(observedMissing, undefined);
    assert.strictEqual(observedSingle, 'one');
    assert.strictEqual(observedBinary, 'bin-value');
    assert.deepStrictEqual(observedMulti, ['first', 'second']);
    assert.deepStrictEqual(observedKeys.sort(), [
      'x-binary-bin',
      'x-multi',
      'x-single',
    ]);
  });

  it('does not wrap call.sendMetadata when server.responseMetadata is not configured', () => {
    const originalSendMetadata = () => {};
    let seenSendMetadata: unknown;

    const handlerSet = createPatchedUnaryHandler(
      instrumentation,
      (call, cb) => {
        seenSendMetadata = call.sendMetadata;
        cb(null, {});
      }
    );

    const call: any = new EventEmitter();
    call.metadata = new Metadata();
    call.sendMetadata = originalSendMetadata;

    handlerSet.func(call, () => {});

    assert.strictEqual(seenSendMetadata, originalSendMetadata);
  });

  it('wraps call.sendMetadata and captures response metadata when configured', () => {
    instrumentation.setConfig({
      metadataToSpanAttributes: {
        server: {
          responseMetadata: ['x-response-id'],
        },
      },
    });

    let forwardedMetadata: Metadata | undefined;
    const originalSendMetadata = (meta: Metadata) => {
      forwardedMetadata = meta;
    };

    const responseMetadata = new Metadata();
    responseMetadata.set('x-response-id', 'res-123');

    let activeSpanInHandler: ReturnType<typeof trace.getSpan>;
    const handlerSet = createPatchedUnaryHandler(
      instrumentation,
      (call, cb) => {
        activeSpanInHandler = trace.getSpan(context.active());
        call.sendMetadata(responseMetadata);
        cb(null, {});
      }
    );

    const incomingMetadata = new Metadata();
    incomingMetadata.set(
      'traceparent',
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
    );

    const call: any = new EventEmitter();
    call.metadata = incomingMetadata;
    call.sendMetadata = originalSendMetadata;

    handlerSet.func(call, () => {});

    assert.strictEqual(forwardedMetadata, responseMetadata);
    assert.ok(activeSpanInHandler);

    const spans = memoryExporter.getFinishedSpans();
    assert.strictEqual(spans.length, 1);
    assert.strictEqual(
      spans[0].spanContext().traceId,
      '4bf92f3577b34da6a3ce929d0e0e4736'
    );
    assert.strictEqual(spans[0].parentSpanContext?.spanId, '00f067aa0ba902b7');
    assert.deepStrictEqual(
      spans[0].attributes['rpc.response.metadata.x_response_id'],
      ['res-123']
    );
  });
});
