/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { SpanContext } from '@opentelemetry/api';
import {
  context,
  ROOT_CONTEXT,
  SpanKind,
  TraceFlags,
} from '@opentelemetry/api';
import {
  type ExportResult,
  ExportResultCode,
  loggingErrorHandler,
  setGlobalErrorHandler,
} from '@opentelemetry/core';
import { MeterProvider } from '@opentelemetry/sdk-metrics';
import * as assert from 'assert';
import * as sinon from 'sinon';
import { InMemorySpanExporter, SimpleSpanProcessor } from '../../../src';
import { TracerProvider } from '../../../src';
import { SpanImpl } from '../../../src/Span';
import { TestStackContextManager } from './TestStackContextManager';
import { TestTracingSpanExporter } from './TestTracingSpanExporter';
import { TestExporterWithDelay } from './TestExporterWithDelay';
import type { Tracer } from '../../../src/Tracer';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  cheatSpanLimitsFromTracer,
  isSettledAfterTick,
  TestMetricReader,
  withResolvers,
} from '../util';

describe('SimpleSpanProcessor', () => {
  let provider: TracerProvider;
  let exporter: InMemorySpanExporter;

  beforeEach(() => {
    provider = new TracerProvider();
    exporter = new InMemorySpanExporter();
  });

  describe('constructor', () => {
    it('should create a SimpleSpanProcessor instance', () => {
      const processor = new SimpleSpanProcessor({ exporter });
      assert.ok(processor instanceof SimpleSpanProcessor);
    });
  });

  describe('.onStart/.onEnd/.shutdown', () => {
    it('should handle span started and ended when SAMPLED', async () => {
      const processor = new SimpleSpanProcessor({ exporter });
      const spanContext: SpanContext = {
        traceId: 'a3cda95b652f4a1592b449d5929fda1b',
        spanId: '5e0c63257de34c92',
        traceFlags: TraceFlags.SAMPLED,
      };
      const tracer = provider.getTracer('default') as Tracer;
      const span = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext,
        name: 'span-name',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });
      processor.onStart(span, ROOT_CONTEXT);
      assert.strictEqual(exporter.getFinishedSpans().length, 0);

      processor.onEnd(span);
      assert.strictEqual(exporter.getFinishedSpans().length, 1);

      await processor.shutdown();
      assert.strictEqual(exporter.getFinishedSpans().length, 0);
    });

    it('should handle span started and ended when UNSAMPLED', async () => {
      const processor = new SimpleSpanProcessor({ exporter });
      const spanContext: SpanContext = {
        traceId: 'a3cda95b652f4a1592b449d5929fda1b',
        spanId: '5e0c63257de34c92',
        traceFlags: TraceFlags.NONE,
      };
      const tracer = provider.getTracer('default') as Tracer;
      const span = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext,
        name: 'span-name',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });
      processor.onStart(span, ROOT_CONTEXT);
      assert.strictEqual(exporter.getFinishedSpans().length, 0);

      processor.onEnd(span);
      assert.strictEqual(exporter.getFinishedSpans().length, 0);

      await processor.shutdown();
      assert.strictEqual(exporter.getFinishedSpans().length, 0);
    });

    it('should call globalErrorHandler when exporting fails', async () => {
      const expectedError = new Error('Exporter failed');
      const processor = new SimpleSpanProcessor({ exporter });
      const spanContext: SpanContext = {
        traceId: 'a3cda95b652f4a1592b449d5929fda1b',
        spanId: '5e0c63257de34c92',
        traceFlags: TraceFlags.SAMPLED,
      };
      const tracer = provider.getTracer('default') as Tracer;
      const span = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext,
        name: 'span-name',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });
      processor.onStart(span, ROOT_CONTEXT);

      sinon.stub(exporter, 'export').callsFake((_, callback) => {
        setTimeout(() => {
          callback({ code: ExportResultCode.FAILED, error: expectedError });
        }, 0);
      });

      const errorHandlerSpy = sinon.spy();

      setGlobalErrorHandler(errorHandlerSpy);

      processor.onEnd(span);

      await new Promise<void>(resolve => {
        setTimeout(() => {
          resolve();
        }, 0);
      });

      assert.strictEqual(errorHandlerSpy.callCount, 1);

      const [[error]] = errorHandlerSpy.args;

      assert.deepStrictEqual(error, expectedError);

      //reset global error handler
      setGlobalErrorHandler(loggingErrorHandler());
    });
  });

  describe('force flush', () => {
    it('should call forceflush on exporter', () => {
      const spyflush = sinon.spy(exporter, 'forceFlush');
      const processor = new SimpleSpanProcessor({ exporter });
      processor.forceFlush().then(() => {
        assert.ok(spyflush.calledOnce);
      });
    });

    it('should await unresolved resources', async () => {
      const processor = new SimpleSpanProcessor({ exporter });
      const providerWithAsyncResource = new TracerProvider({
        resource: resourceFromAttributes({
          async: new Promise<string>(resolve =>
            setTimeout(() => resolve('fromasync'), 1)
          ),
        }),
      });
      const spanContext: SpanContext = {
        traceId: 'a3cda95b652f4a1592b449d5929fda1b',
        spanId: '5e0c63257de34c92',
        traceFlags: TraceFlags.SAMPLED,
      };

      const tracer = providerWithAsyncResource.getTracer('default') as Tracer;
      const span = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext,
        name: 'span-name',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });
      processor.onStart(span, ROOT_CONTEXT);
      assert.strictEqual(exporter.getFinishedSpans().length, 0);

      processor.onEnd(span);
      assert.strictEqual(exporter.getFinishedSpans().length, 0);

      await processor.forceFlush();

      const exportedSpans = exporter.getFinishedSpans();

      assert.strictEqual(exportedSpans.length, 1);
      assert.strictEqual(
        exportedSpans[0].resource.attributes['async'],
        'fromasync'
      );
    });

    it('should await doExport() and delete from _pendingExports', async () => {
      const testExporterWithDelay = new TestExporterWithDelay();
      const processor = new SimpleSpanProcessor({
        exporter: testExporterWithDelay,
      });
      const spanContext: SpanContext = {
        traceId: 'a3cda95b652f4a1592b449d5929fda1b',
        spanId: '5e0c63257de34c92',
        traceFlags: TraceFlags.SAMPLED,
      };
      const tracer = provider.getTracer('default') as Tracer;
      const span = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext,
        name: 'span-name',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });
      processor.onStart(span, ROOT_CONTEXT);
      processor.onEnd(span);

      assert.strictEqual(processor['_pendingExports'].size, 1);

      await processor.forceFlush();

      assert.strictEqual(processor['_pendingExports'].size, 0);

      const exportedSpans = testExporterWithDelay.getFinishedSpans();

      assert.strictEqual(exportedSpans.length, 1);
    });

    it('should reject when a pending export fails', async () => {
      const expectedError = new Error('Exporter failed');
      const processor = new SimpleSpanProcessor({ exporter });
      const exporterForceFlushSpy = sinon.spy(exporter, 'forceFlush');
      const spanContext: SpanContext = {
        traceId: 'a3cda95b652f4a1592b449d5929fda1b',
        spanId: '5e0c63257de34c92',
        traceFlags: TraceFlags.SAMPLED,
      };
      const tracer = provider.getTracer('default') as Tracer;
      const span = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext,
        name: 'span-name',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });
      processor.onStart(span, ROOT_CONTEXT);

      sinon.stub(exporter, 'export').callsFake((_, callback) => {
        setTimeout(() => {
          callback({ code: ExportResultCode.FAILED, error: expectedError });
        }, 0);
      });

      const errorHandlerSpy = sinon.spy();
      setGlobalErrorHandler(errorHandlerSpy);

      try {
        processor.onEnd(span);

        await assert.rejects(processor.forceFlush(), err => {
          assert.strictEqual(err, expectedError);
          return true;
        });

        assert.strictEqual(errorHandlerSpy.callCount, 1);
        assert.strictEqual(exporterForceFlushSpy.callCount, 1);
        assert.strictEqual(processor['_pendingExports'].size, 0);
      } finally {
        // reset global error handler
        setGlobalErrorHandler(loggingErrorHandler());
      }
    });

    it('should wait for every pending export when one fails', async () => {
      const failure = new Error('export failed');
      const slow = withResolvers<void>();
      const processor = new SimpleSpanProcessor({ exporter });
      const tracer = new TracerProvider({
        spanProcessors: [processor],
      }).getTracer('default');
      const exporterForceFlushSpy = sinon.spy(exporter, 'forceFlush');
      sinon
        .stub(exporter, 'export')
        .onFirstCall()
        .callsFake((_, callback) => {
          setTimeout(() =>
            callback({ code: ExportResultCode.FAILED, error: failure })
          );
        })
        .onSecondCall()
        .callsFake((_, callback) => {
          void slow.promise.then(() =>
            callback({ code: ExportResultCode.SUCCESS })
          );
        });
      setGlobalErrorHandler(() => {});

      try {
        tracer.startSpan('fails').end();
        tracer.startSpan('slow').end();

        const flush = processor.forceFlush();

        assert.strictEqual(await isSettledAfterTick(flush), false);
        assert.strictEqual(exporterForceFlushSpy.callCount, 0);
        slow.resolve();
        await assert.rejects(flush, error => error === failure);
        assert.strictEqual(exporterForceFlushSpy.callCount, 1);
      } finally {
        setGlobalErrorHandler(loggingErrorHandler());
      }
    });

    it('should await doExport() and delete from _pendingExports with async resource', async () => {
      const testExporterWithDelay = new TestExporterWithDelay();
      const processor = new SimpleSpanProcessor({
        exporter: testExporterWithDelay,
      });

      const providerWithAsyncResource = new TracerProvider({
        resource: resourceFromAttributes({
          async: new Promise<string>(resolve =>
            setTimeout(() => resolve('fromasync'), 1)
          ),
        }),
      });
      const spanContext: SpanContext = {
        traceId: 'a3cda95b652f4a1592b449d5929fda1b',
        spanId: '5e0c63257de34c92',
        traceFlags: TraceFlags.SAMPLED,
      };
      const tracer = providerWithAsyncResource.getTracer('default') as Tracer;
      const span = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext,
        name: 'span-name',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });
      processor.onStart(span, ROOT_CONTEXT);
      processor.onEnd(span);

      assert.strictEqual(processor['_pendingExports'].size, 1);

      await processor.forceFlush();

      assert.strictEqual(processor['_pendingExports'].size, 0);

      const exportedSpans = testExporterWithDelay.getFinishedSpans();

      assert.strictEqual(exportedSpans.length, 1);
    });

    describe('when flushing complete', () => {
      it('should call an async callback', done => {
        const processor = new SimpleSpanProcessor({ exporter });
        processor.forceFlush().then(() => {
          done();
        });
      });
    });

    describe('when shutdown is complete', () => {
      it('should call an async callback', done => {
        const processor = new SimpleSpanProcessor({ exporter });
        processor.shutdown().then(() => {
          done();
        });
      });
    });
  });

  describe('onEnd', () => {
    beforeEach(() => {
      const contextManager = new TestStackContextManager().enable();
      context.setGlobalContextManager(contextManager);
    });

    afterEach(() => {
      context.disable();
    });

    it('should prevent instrumentation prior to export', () => {
      const testTracingExporter = new TestTracingSpanExporter();
      const processor = new SimpleSpanProcessor({
        exporter: testTracingExporter,
      });

      const spanContext: SpanContext = {
        traceId: 'a3cda95b652f4a1592b449d5929fda1b',
        spanId: '5e0c63257de34c92',
        traceFlags: TraceFlags.SAMPLED,
      };
      const tracer = provider.getTracer('default') as Tracer;
      const span = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext,
        name: 'span-name',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });

      processor.onStart(span, ROOT_CONTEXT);
      processor.onEnd(span);

      const exporterCreatedSpans =
        testTracingExporter.getExporterCreatedSpans();
      assert.equal(exporterCreatedSpans.length, 0);
    });
  });

  describe('Metrics', () => {
    it('should record metrics', async () => {
      const metricReader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        readers: [metricReader],
      });
      const processor = new SimpleSpanProcessor({
        exporter,
        selfObsMeterProvider: meterProvider,
      });
      const exportError = new Error('Export failed');
      exportError.name = 'SystemError';

      const exportStub = sinon.stub(exporter, 'export');
      exportStub
        .onFirstCall()
        .callsFake((_spans, resultCallback: (result: ExportResult) => void) => {
          resultCallback({ code: ExportResultCode.SUCCESS });
        })
        .onSecondCall()
        .callsFake((_spans, resultCallback: (result: ExportResult) => void) => {
          resultCallback({ code: ExportResultCode.FAILED, error: exportError });
        });

      const spanContext: SpanContext = {
        traceId: 'a3cda95b652f4a1592b449d5929fda1b',
        spanId: '5e0c63257de34c92',
        traceFlags: TraceFlags.SAMPLED,
      };
      const tracer = provider.getTracer('default') as Tracer;
      const span = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext,
        name: 'span-name',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });
      processor.onStart(span, ROOT_CONTEXT);
      processor.onEnd(span);
      processor.onStart(span, ROOT_CONTEXT);
      processor.onEnd(span);

      await assert.rejects(processor.forceFlush(), err => {
        assert.strictEqual(err, exportError);
        return true;
      });

      const { resourceMetrics } = await metricReader.collect();
      const scopeMetrics = resourceMetrics.scopeMetrics.find(
        sm => sm.scope.name === '@opentelemetry/sdk-trace'
      );
      assert.ok(scopeMetrics);
      const processedSpansMetric = scopeMetrics.metrics.find(
        m => m.descriptor.name === 'otel.sdk.processor.span.processed'
      );
      assert.ok(processedSpansMetric);
      const processedSpansDataPoints =
        processedSpansMetric.dataPoints as Array<{
          value: number;
          attributes: Record<string, unknown>;
        }>;
      const successPoint = processedSpansDataPoints.find(
        dataPoint => dataPoint.attributes['error.type'] === undefined
      );
      assert.ok(successPoint);
      assert.strictEqual(successPoint.value, 2);
      assert.strictEqual(
        successPoint.attributes['otel.component.type'],
        'simple_span_processor'
      );
      assert.ok(
        successPoint.attributes['otel.component.name']
          ?.toString()
          .startsWith('simple_span_processor/')
      );
      const failedPoint = processedSpansDataPoints.find(
        dataPoint => dataPoint.attributes['error.type'] === 'SystemError'
      );
      assert.strictEqual(failedPoint, undefined);
    });

    it('should record processed spans before export completes', async () => {
      const metricReader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        readers: [metricReader],
      });
      const processor = new SimpleSpanProcessor({
        exporter,
        selfObsMeterProvider: meterProvider,
      });

      const { resolve: resolveExportStarted, promise: exportStarted } =
        withResolvers<void>();
      let resultCallback: ((result: ExportResult) => void) | undefined;
      sinon
        .stub(exporter, 'export')
        .callsFake((_spans, callback: (result: ExportResult) => void) => {
          resultCallback = callback;
          resolveExportStarted();
        });

      const spanContext: SpanContext = {
        traceId: 'a3cda95b652f4a1592b449d5929fda1b',
        spanId: '5e0c63257de34c92',
        traceFlags: TraceFlags.SAMPLED,
      };
      const tracer = provider.getTracer('default') as Tracer;
      const span = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext,
        name: 'span-name',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });
      processor.onStart(span, ROOT_CONTEXT);
      processor.onEnd(span);

      await exportStarted;

      const { resourceMetrics } = await metricReader.collect();
      const scopeMetrics = resourceMetrics.scopeMetrics.find(
        sm => sm.scope.name === '@opentelemetry/sdk-trace'
      );
      assert.ok(scopeMetrics);
      const processedSpansMetric = scopeMetrics.metrics.find(
        m => m.descriptor.name === 'otel.sdk.processor.span.processed'
      );
      assert.ok(processedSpansMetric);
      const processedSpansDataPoints =
        processedSpansMetric.dataPoints as Array<{
          value: number;
          attributes: Record<string, unknown>;
        }>;
      const successPoint = processedSpansDataPoints.find(
        dataPoint => dataPoint.attributes['error.type'] === undefined
      );
      assert.ok(successPoint);
      assert.strictEqual(successPoint.value, 1);

      assert.ok(resultCallback);
      resultCallback({ code: ExportResultCode.SUCCESS });
      await processor.forceFlush();
    });

    it('should record already_shutdown for sampled spans ended after shutdown', async () => {
      const metricReader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        readers: [metricReader],
      });
      const processor = new SimpleSpanProcessor({
        exporter,
        selfObsMeterProvider: meterProvider,
      });
      await processor.shutdown();

      const tracer = provider.getTracer('default') as Tracer;
      const sampledSpan = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext: {
          traceId: 'a3cda95b652f4a1592b449d5929fda1b',
          spanId: '5e0c63257de34c92',
          traceFlags: TraceFlags.SAMPLED,
        },
        name: 'sampled-span',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });
      const unsampledSpan = new SpanImpl({
        scope: tracer.instrumentationScope,
        resource: tracer['_resource'],
        context: ROOT_CONTEXT,
        spanContext: {
          traceId: 'a3cda95b652f4a1592b449d5929fda1b',
          spanId: '5e0c63257de34c93',
          traceFlags: TraceFlags.NONE,
        },
        name: 'unsampled-span',
        kind: SpanKind.CLIENT,
        spanLimits: cheatSpanLimitsFromTracer(tracer),
        spanProcessor: tracer['_spanProcessor'],
      });
      processor.onEnd(sampledSpan);
      processor.onEnd(unsampledSpan);

      const { resourceMetrics } = await metricReader.collect();
      const scopeMetrics = resourceMetrics.scopeMetrics.find(
        sm => sm.scope.name === '@opentelemetry/sdk-trace'
      );
      assert.ok(scopeMetrics);
      const processedSpansMetric = scopeMetrics.metrics.find(
        m => m.descriptor.name === 'otel.sdk.processor.span.processed'
      );
      assert.ok(processedSpansMetric);
      const processedSpansDataPoints =
        processedSpansMetric.dataPoints as Array<{
          value: number;
          attributes: Record<string, unknown>;
        }>;
      assert.deepStrictEqual(
        processedSpansDataPoints.map(dataPoint => [
          dataPoint.attributes['error.type'],
          dataPoint.value,
        ]),
        [['already_shutdown', 1]]
      );
    });
  });
});
