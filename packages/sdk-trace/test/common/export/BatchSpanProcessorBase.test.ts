/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { diag, ROOT_CONTEXT } from '@opentelemetry/api';
import type { ExportResult } from '@opentelemetry/core';
import {
  ExportResultCode,
  loggingErrorHandler,
  setGlobalErrorHandler,
} from '@opentelemetry/core';
import * as assert from 'assert';
import * as sinon from 'sinon';
import type { ReadableSpan, Span, SpanExporter } from '../../../src';
import {
  AlwaysOnSampler,
  InMemorySpanExporter,
  BatchSpanProcessor,
  TracerProvider,
} from '../../../src';
import { context } from '@opentelemetry/api';
import { MeterProvider } from '@opentelemetry/sdk-metrics';
import { TestRecordOnlySampler } from './TestRecordOnlySampler';
import { TestTracingSpanExporter } from './TestTracingSpanExporter';
import { TestStackContextManager } from './TestStackContextManager';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { isSettledAfterTick, TestMetricReader, withResolvers } from '../util';

function createSampledSpan(spanName: string): Span {
  const tracer = new TracerProvider({
    sampler: new AlwaysOnSampler(),
  }).getTracer('default');
  const span = tracer.startSpan(spanName);
  span.end();
  return span as Span;
}

function createUnsampledSpan(spanName: string): Span {
  const tracer = new TracerProvider({
    sampler: new TestRecordOnlySampler(),
  }).getTracer('default');
  const span = tracer.startSpan(spanName);
  span.end();
  return span as Span;
}

describe('BatchSpanProcessorBase', () => {
  const name = 'span-name';
  const defaultBSPOptions = {
    maxExportBatchSize: 5,
    scheduledDelayMillis: 2500,
  };
  let exporter: InMemorySpanExporter;

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
  });

  afterEach(() => {
    exporter.reset();
    sinon.restore();
  });

  describe('timer', () => {
    it('unrefs the scheduled timer so it does not keep Node.js alive', () => {
      const unref = sinon.spy();
      sinon
        .stub(globalThis, 'setTimeout')
        .returns({ unref } as unknown as ReturnType<typeof setTimeout>);
      const processor = new BatchSpanProcessor({ exporter });
      processor.onEnd(createSampledSpan(name));
      assert.strictEqual(unref.callCount, 1);
    });
  });

  describe('constructor', () => {
    it('should create a BatchSpanProcessor instance', () => {
      const processor = new BatchSpanProcessor({ exporter });
      assert.ok(processor instanceof BatchSpanProcessor);
      processor.shutdown();
    });

    it('should create a BatchSpanProcessor instance with options', () => {
      const processor = new BatchSpanProcessor({
        exporter,
        ...defaultBSPOptions,
      });
      assert.ok(processor instanceof BatchSpanProcessor);
      processor.shutdown();
    });

    it('should create a BatchSpanProcessor instance with default options', () => {
      const processor = new BatchSpanProcessor({ exporter });
      assert.ok(processor instanceof BatchSpanProcessor);
      processor.shutdown();
    });
  });

  describe('.onStart/.onEnd/.shutdown', () => {
    it('should call onShutdown', async () => {
      const processor = new BatchSpanProcessor({
        exporter,
        ...defaultBSPOptions,
      }) as any;
      const onShutdownSpy = sinon.stub(processor, 'onShutdown');
      assert.strictEqual(onShutdownSpy.callCount, 0);
      await processor.shutdown();
      assert.strictEqual(onShutdownSpy.callCount, 1);
    });

    it('should do nothing after processor is shutdown', async () => {
      const processor = new BatchSpanProcessor({
        exporter,
        ...defaultBSPOptions,
      });
      const spy: sinon.SinonSpy = sinon.spy(exporter, 'export') as any;

      const span = createSampledSpan(`${name}_0`);

      processor.onStart(span, ROOT_CONTEXT);
      processor.onEnd(span);
      assert.strictEqual(processor['_finishedSpans'].length, 1);

      await processor.forceFlush();
      assert.strictEqual(exporter.getFinishedSpans().length, 1);

      processor.onStart(span, ROOT_CONTEXT);
      processor.onEnd(span);
      assert.strictEqual(processor['_finishedSpans'].length, 1);

      assert.strictEqual(spy.args.length, 1);
      await processor.shutdown();
      assert.strictEqual(spy.args.length, 2);
      assert.strictEqual(exporter.getFinishedSpans().length, 0);

      processor.onStart(span, ROOT_CONTEXT);
      processor.onEnd(span);
      assert.strictEqual(spy.args.length, 2);
      assert.strictEqual(processor['_finishedSpans'].length, 0);
      assert.strictEqual(exporter.getFinishedSpans().length, 0);
    });

    it('should not export unsampled spans', async () => {
      const processor = new BatchSpanProcessor({
        exporter,
        ...defaultBSPOptions,
      });
      const spy: sinon.SinonSpy = sinon.spy(exporter, 'export') as any;

      const span = createUnsampledSpan(`${name}_0`);

      processor.onStart(span, ROOT_CONTEXT);
      processor.onEnd(span);

      await processor.forceFlush();
      assert.strictEqual(processor['_finishedSpans'].length, 0);
      assert.strictEqual(exporter.getFinishedSpans().length, 0);
      assert.strictEqual(spy.args.length, 0);
    });

    it('should export the sampled spans with buffer size reached', async () => {
      const processor = new BatchSpanProcessor({
        exporter,
        ...defaultBSPOptions,
      });
      const span = createSampledSpan(name);
      for (let i = 1; i < defaultBSPOptions.maxExportBatchSize; i++) {
        processor.onStart(span, ROOT_CONTEXT);
        assert.strictEqual(exporter.getFinishedSpans().length, 0);

        processor.onEnd(span);
        assert.strictEqual(exporter.getFinishedSpans().length, 0);
      }
      processor.onStart(span, ROOT_CONTEXT);
      processor.onEnd(span);
      assert.strictEqual(exporter.getFinishedSpans().length, 5);
      await processor.shutdown();
      assert.strictEqual(exporter.getFinishedSpans().length, 0);
    });

    it('should force flush when timeout exceeded', done => {
      const clock = sinon.useFakeTimers();
      const processor = new BatchSpanProcessor({
        exporter,
        ...defaultBSPOptions,
      });
      const span = createSampledSpan(name);
      for (let i = 1; i < defaultBSPOptions.maxExportBatchSize; i++) {
        processor.onStart(span, ROOT_CONTEXT);
        processor.onEnd(span);
        assert.strictEqual(exporter.getFinishedSpans().length, 0);
      }

      setTimeout(() => {
        assert.strictEqual(exporter.getFinishedSpans().length, 4);
        done();
      }, defaultBSPOptions.scheduledDelayMillis + 1000);

      clock.tick(defaultBSPOptions.scheduledDelayMillis + 1000);

      clock.restore();
    });

    it('should force flush on demand', () => {
      const processor = new BatchSpanProcessor({
        exporter,
        ...defaultBSPOptions,
      });
      const span = createSampledSpan(name);
      for (let i = 1; i < defaultBSPOptions.maxExportBatchSize; i++) {
        processor.onStart(span, ROOT_CONTEXT);
        processor.onEnd(span);
      }
      assert.strictEqual(exporter.getFinishedSpans().length, 0);
      processor.forceFlush();
      assert.strictEqual(exporter.getFinishedSpans().length, 4);
    });

    it('should not export empty span lists', done => {
      const spy = sinon.spy(exporter, 'export');
      const clock = sinon.useFakeTimers();

      const tracer = new TracerProvider({
        sampler: new AlwaysOnSampler(),
      }).getTracer('default');
      const processor = new BatchSpanProcessor({
        exporter,
        ...defaultBSPOptions,
      });

      // start but do not end spans
      for (let i = 0; i < defaultBSPOptions.maxExportBatchSize; i++) {
        const span = tracer.startSpan('spanName');
        processor.onStart(span as Span, ROOT_CONTEXT);
      }

      setTimeout(() => {
        assert.strictEqual(exporter.getFinishedSpans().length, 0);
        // after the timeout, export should not have been called
        // because no spans are ended
        sinon.assert.notCalled(spy);
        done();
      }, defaultBSPOptions.scheduledDelayMillis + 1000);

      // no spans have been finished
      assert.strictEqual(exporter.getFinishedSpans().length, 0);
      clock.tick(defaultBSPOptions.scheduledDelayMillis + 1000);

      clock.restore();
    });

    it(
      'should export each sampled span exactly once with buffer size' +
        ' reached multiple times',
      done => {
        const originalTimeout = setTimeout;
        const clock = sinon.useFakeTimers({ shouldClearNativeTimers: true });
        const processor = new BatchSpanProcessor({
          exporter,
          ...defaultBSPOptions,
        });
        const totalSpans = defaultBSPOptions.maxExportBatchSize * 2;
        for (let i = 0; i < totalSpans; i++) {
          const span = createSampledSpan(`${name}_${i}`);
          processor.onStart(span, ROOT_CONTEXT);
          processor.onEnd(span);
        }
        const span = createSampledSpan(`${name}_last`);
        processor.onStart(span, ROOT_CONTEXT);
        processor.onEnd(span);
        clock.tick(defaultBSPOptions.scheduledDelayMillis + 10);

        // because there is an async promise that will be trigger original
        // timeout is needed to simulate a real tick to the next
        originalTimeout(() => {
          clock.tick(defaultBSPOptions.scheduledDelayMillis + 10);
          originalTimeout(async () => {
            clock.tick(defaultBSPOptions.scheduledDelayMillis + 10);
            clock.restore();

            diag.info(
              'finished spans count',
              exporter.getFinishedSpans().length
            );
            assert.strictEqual(
              exporter.getFinishedSpans().length,
              totalSpans + 1
            );

            await processor.shutdown();
            assert.strictEqual(exporter.getFinishedSpans().length, 0);
            done();
          });
        });
      }
    );
  });

  describe('force flush', () => {
    describe('no waiting spans', () => {
      it('should call an async callback when flushing is complete', done => {
        const processor = new BatchSpanProcessor({ exporter });
        processor.forceFlush().then(() => {
          done();
        });
      });

      it('should call an async callback when shutdown is complete', done => {
        const processor = new BatchSpanProcessor({ exporter });
        processor.shutdown().then(() => {
          done();
        });
      });
    });

    describe('spans waiting to flush', () => {
      let processor: BatchSpanProcessor;

      beforeEach(() => {
        processor = new BatchSpanProcessor({ exporter, ...defaultBSPOptions });
      });

      it('should call an async callback when flushing is complete', done => {
        const span = createSampledSpan('test');
        processor.onStart(span, ROOT_CONTEXT);
        processor.onEnd(span);
        processor.forceFlush().then(() => {
          assert.strictEqual(exporter.getFinishedSpans().length, 1);
          done();
        });
      });

      it('should call an async callback when shutdown is complete', done => {
        let exportedSpans = 0;
        sinon.stub(exporter, 'export').callsFake((spans, callback) => {
          setTimeout(() => {
            exportedSpans = exportedSpans + spans.length;
            callback({ code: ExportResultCode.SUCCESS });
          }, 0);
        });
        const span = createSampledSpan('test');
        processor.onStart(span, ROOT_CONTEXT);
        processor.onEnd(span);

        processor.shutdown().then(() => {
          assert.strictEqual(exportedSpans, 1);
          done();
        });
      });

      it('should call globalErrorHandler when exporting fails', done => {
        const clock = sinon.useFakeTimers();
        const expectedError = new Error('Exporter failed');
        sinon.stub(exporter, 'export').callsFake((_, callback) => {
          setTimeout(() => {
            callback({ code: ExportResultCode.FAILED, error: expectedError });
          }, 0);
        });

        const errorHandlerSpy = sinon.spy();

        setGlobalErrorHandler(errorHandlerSpy);

        for (let i = 0; i < defaultBSPOptions.maxExportBatchSize; i++) {
          const span = createSampledSpan('test');
          processor.onStart(span, ROOT_CONTEXT);
          processor.onEnd(span);
        }

        clock.tick(defaultBSPOptions.scheduledDelayMillis + 1000);
        clock.restore();
        setTimeout(async () => {
          assert.strictEqual(errorHandlerSpy.callCount, 1);

          const [[error]] = errorHandlerSpy.args;

          assert.deepStrictEqual(error, expectedError);

          //reset global error handler
          setGlobalErrorHandler(loggingErrorHandler());
          done();
        });
      });

      it('should still export when previously failed', async () => {
        // The scenario is made of several parts:
        // 1. The exporter tries to export some spans
        // 2. While it does so, more spans are processed
        // 3. The exporter fails
        // 4. Spans arriving during step 2 should be exported

        let firstCall = true;
        const fillingExportStub = sinon
          .stub(exporter, 'export')
          .callsFake((spans, cb) => {
            // The first time export is called, add some spans to the processor.
            // Any other time, call through. We don't simply restore the stub
            // so we can count the calls with `sinon.assert`
            if (!firstCall) {
              return fillingExportStub.wrappedMethod.call(exporter, spans, cb);
            }

            // Step 2: During export, add another span
            firstCall = false;
            processSpan();

            return fillingExportStub.wrappedMethod.call(exporter, spans, () => {
              // Step 3: Mock failure
              cb({
                code: ExportResultCode.FAILED,
              });
            });
          });

        const clock = sinon.useFakeTimers();

        // Step 1: Export a span
        processSpan();
        await clock.runAllAsync();

        clock.restore();
        fillingExportStub.restore();

        // Step 4: Make sure all spans were processed
        assert.equal(exporter['_finishedSpans'].length, 2);
        assert.equal(processor['_finishedSpans'].length, 0);
        sinon.assert.calledTwice(fillingExportStub);

        function processSpan() {
          const span = createSampledSpan('test');
          processor.onStart(span, ROOT_CONTEXT);
          processor.onEnd(span);
        }
      });

      it('should wait for every batch when one fails', async () => {
        const failure = new Error('export failed');
        const slow = withResolvers<void>();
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

        const batchProcessor = new BatchSpanProcessor({
          exporter,
          maxExportBatchSize: 1,
        });
        // Buffer directly: onEnd would export each span as soon as the batch
        // is full, but this test needs two batches flushed concurrently.
        batchProcessor['_finishedSpans'].push(
          createSampledSpan('fails'),
          createSampledSpan('slow')
        );
        const flush = batchProcessor.forceFlush();

        assert.strictEqual(await isSettledAfterTick(flush), false);
        slow.resolve();
        await assert.rejects(flush, error => error === failure);
      });

      it('should wait for pending resource on flush', async () => {
        const tracer = new TracerProvider({
          resource: resourceFromAttributes({
            async: new Promise<string>(resolve =>
              setTimeout(() => resolve('fromasync'), 1)
            ),
          }),
        }).getTracer('default');

        const span = tracer.startSpan('test') as Span;
        span.end();

        processor.onStart(span, ROOT_CONTEXT);
        processor.onEnd(span);

        await processor.forceFlush();

        assert.strictEqual(exporter.getFinishedSpans().length, 1);
      });

      it('should wait for a shared pending resource only once per flush', async () => {
        const resource = resourceFromAttributes({
          async: new Promise<string>(resolve =>
            setTimeout(() => resolve('fromasync'), 1)
          ),
        });
        const waitSpy = sinon.spy(resource, 'waitForAsyncAttributes');
        const tracer = new TracerProvider({ resource }).getTracer('default');

        // stay within one batch (maxExportBatchSize is 5 in this suite)
        for (let i = 0; i < 4; i++) {
          const span = tracer.startSpan('test') as Span;
          span.end();
          processor.onStart(span, ROOT_CONTEXT);
          processor.onEnd(span);
        }

        await processor.forceFlush();

        assert.strictEqual(waitSpy.callCount, 1);
        assert.strictEqual(exporter.getFinishedSpans().length, 4);
      });
    });

    describe('flushing spans with exporter triggering instrumentation', () => {
      beforeEach(() => {
        const contextManager = new TestStackContextManager().enable();
        context.setGlobalContextManager(contextManager);
      });

      afterEach(() => {
        context.disable();
      });

      it('should prevent instrumentation prior to export', done => {
        const testTracingExporter = new TestTracingSpanExporter();
        const processor = new BatchSpanProcessor({
          exporter: testTracingExporter,
        });

        const span = createSampledSpan('test');
        processor.onStart(span, ROOT_CONTEXT);
        processor.onEnd(span);

        processor.forceFlush().then(() => {
          const exporterCreatedSpans =
            testTracingExporter.getExporterCreatedSpans();
          assert.equal(exporterCreatedSpans.length, 0);

          done();
        });
      });
    });
  });

  describe('maxQueueSize', () => {
    let processor: BatchSpanProcessor;

    describe('when there are more spans then "maxQueueSize"', () => {
      beforeEach(() => {
        processor = new BatchSpanProcessor({
          exporter,
          ...defaultBSPOptions,
          maxQueueSize: 6,
        });
      });
      it('should drop spans', () => {
        const span = createSampledSpan('test');
        for (let i = 0, j = 20; i < j; i++) {
          processor.onStart(span, ROOT_CONTEXT);
          processor.onEnd(span);
        }
        assert.equal(processor['_finishedSpans'].length, 6);
      });
      it('should count and report dropped spans', done => {
        const debugStub = sinon.spy(diag, 'debug');
        const warnStub = sinon.spy(diag, 'warn');
        const span = createSampledSpan('test');
        for (let i = 0, j = 12; i < j; i++) {
          processor.onStart(span, ROOT_CONTEXT);
          processor.onEnd(span);
        }
        assert.equal(processor['_finishedSpans'].length, 6);
        assert.equal(processor['_droppedSpansCount'], 1);
        sinon.assert.calledOnce(debugStub);

        processor.forceFlush().then(() => {
          processor.onStart(span, ROOT_CONTEXT);
          processor.onEnd(span);

          assert.equal(processor['_finishedSpans'].length, 1);
          assert.equal(processor['_droppedSpansCount'], 0);

          sinon.assert.calledOnceWithExactly(
            warnStub,
            'Dropped 1 spans because maxQueueSize reached'
          );

          done();
        });
      });
    });
  });

  describe('maxExportBatchSize', () => {
    let processor: BatchSpanProcessor;

    describe('when "maxExportBatchSize" is greater than "maxQueueSize"', () => {
      beforeEach(() => {
        processor = new BatchSpanProcessor({
          exporter,
          maxExportBatchSize: 7,
          maxQueueSize: 6,
        });
      });
      it('should match maxQueueSize', () => {
        assert.equal(
          processor['_maxExportBatchSize'],
          processor['_maxQueueSize']
        );
      });
    });
  });

  describe('Concurrency', () => {
    it('should only send a single batch at a time', async () => {
      const callbacks: ((result: ExportResult) => void)[] = [];
      const spans: ReadableSpan[] = [];
      const exporter: SpanExporter = {
        export: async (
          exportedSpans: ReadableSpan[],
          resultCallback: (result: ExportResult) => void
        ) => {
          callbacks.push(resultCallback);
          spans.push(...exportedSpans);
        },
        shutdown: async () => {},
      };
      const processor = new BatchSpanProcessor({
        exporter,
        maxExportBatchSize: 5,
        maxQueueSize: 6,
      });
      const totalSpans = 50;
      for (let i = 0; i < totalSpans; i++) {
        const span = createSampledSpan(`${name}_${i}`);
        processor.onStart(span, ROOT_CONTEXT);
        processor.onEnd(span);
      }
      assert.equal(callbacks.length, 1);
      assert.equal(spans.length, 5);
      callbacks[0]({ code: ExportResultCode.SUCCESS });
      await new Promise(resolve => setTimeout(resolve, 0));
      // After the first batch completes we will have dropped a number
      // of spans and the next batch will be smaller
      assert.equal(callbacks.length, 2);
      assert.equal(spans.length, 10);
      callbacks[1]({ code: ExportResultCode.SUCCESS });

      // We expect that all the other spans have been dropped
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.equal(callbacks.length, 2);
      assert.equal(spans.length, 10);
    });
  });

  describe('Metrics', () => {
    it('should record metrics', async () => {
      const metricReader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        readers: [metricReader],
      });
      const processor = new BatchSpanProcessor({
        exporter,
        maxQueueSize: 1,
        maxExportBatchSize: 1,
        scheduledDelayMillis: 1_000_000_000, // Manually flush
        selfObsMeterProvider: meterProvider,
      });

      const exportStub = sinon.stub(exporter, 'export');

      const { resolve: resolveExport1, promise: export1Promise } =
        withResolvers<ExportResult>();
      const { resolve: resolveExport2, promise: export2Promise } =
        withResolvers<ExportResult>();

      // Signal for when export has started
      const { resolve: resolveFirstExport, promise: firstExportPromise } =
        withResolvers<void>();

      exportStub
        .onFirstCall()
        .callsFake((_spans, resultCallback: (result: ExportResult) => void) => {
          resolveFirstExport();
          export1Promise.then(result => resultCallback(result));
        })
        .onSecondCall()
        .callsFake((_spans, resultCallback: (result: ExportResult) => void) => {
          export2Promise.then(result => resultCallback(result));
        });

      const span1 = createSampledSpan('span1');
      // Immediately processed
      processor.onStart(span1, ROOT_CONTEXT);
      processor.onEnd(span1);

      // Wait for span to be sent to exporter.
      await firstExportPromise;

      // Queue empty, export in progress, this span is queued.
      const span2 = createSampledSpan('span2');
      processor.onStart(span2, ROOT_CONTEXT);
      processor.onEnd(span2);

      // Queue full, this span is dropped.
      const span3 = createSampledSpan('span3');
      processor.onStart(span3, ROOT_CONTEXT);
      processor.onEnd(span3);

      let { resourceMetrics } = await metricReader.collect();
      let scopeMetrics = resourceMetrics.scopeMetrics.find(
        sm => sm.scope.name === '@opentelemetry/sdk-trace'
      );
      assert.ok(scopeMetrics);
      let processedSpansMetric = scopeMetrics.metrics.find(
        m => m.descriptor.name === 'otel.sdk.processor.span.processed'
      );
      assert.ok(processedSpansMetric);
      let processedSpansDataPoints = processedSpansMetric.dataPoints as Array<{
        value: number;
        attributes: Record<string, unknown>;
      }>;
      let queueFullPoint = processedSpansDataPoints.find(
        dataPoint => dataPoint.attributes['error.type'] === 'queue_full'
      );
      assert.ok(queueFullPoint);
      assert.strictEqual(queueFullPoint.value, 1);
      assert.strictEqual(
        queueFullPoint.attributes['otel.component.type'],
        'batching_span_processor'
      );
      assert.ok(
        queueFullPoint.attributes['otel.component.name']
          ?.toString()
          .startsWith('batching_span_processor/')
      );
      let spanCapacityMetric = scopeMetrics.metrics.find(
        m => m.descriptor.name === 'otel.sdk.processor.span.queue.capacity'
      );
      assert.ok(spanCapacityMetric);
      assert.strictEqual(spanCapacityMetric.dataPoints[0].value, 1);
      assert.strictEqual(
        spanCapacityMetric.dataPoints[0].attributes['otel.component.type'],
        'batching_span_processor'
      );
      assert.ok(
        spanCapacityMetric.dataPoints[0].attributes['otel.component.name']
          ?.toString()
          .startsWith('batching_span_processor/')
      );
      assert.strictEqual(spanCapacityMetric.dataPoints[0].value, 1);
      let spanQueueSizeMetric = scopeMetrics.metrics.find(
        m => m.descriptor.name === 'otel.sdk.processor.span.queue.size'
      );
      assert.ok(spanQueueSizeMetric);
      assert.strictEqual(spanQueueSizeMetric.dataPoints[0].value, 1);
      assert.strictEqual(
        spanQueueSizeMetric.dataPoints[0].attributes['otel.component.type'],
        'batching_span_processor'
      );
      assert.ok(
        spanQueueSizeMetric.dataPoints[0].attributes['otel.component.name']
          ?.toString()
          .startsWith('batching_span_processor/')
      );
      sinon.assert.calledOnce(exportStub);

      resolveExport1({ code: ExportResultCode.SUCCESS });
      const error = new Error('Export failed');
      error.name = 'BackendError';
      resolveExport2({
        code: ExportResultCode.FAILED,
        error,
      });

      await assert.rejects(processor.forceFlush(), err => {
        assert.strictEqual(err, error);
        return true;
      });
      sinon.assert.calledTwice(exportStub);

      ({ resourceMetrics } = await metricReader.collect());
      scopeMetrics = resourceMetrics.scopeMetrics.find(
        sm => sm.scope.name === '@opentelemetry/sdk-trace'
      );
      assert.ok(scopeMetrics);

      processedSpansMetric = scopeMetrics.metrics.find(
        m => m.descriptor.name === 'otel.sdk.processor.span.processed'
      );
      assert.ok(processedSpansMetric);
      processedSpansDataPoints = processedSpansMetric.dataPoints as Array<{
        value: number;
        attributes: Record<string, unknown>;
      }>;
      queueFullPoint = processedSpansDataPoints.find(
        dataPoint => dataPoint.attributes['error.type'] === 'queue_full'
      );
      assert.ok(queueFullPoint);
      assert.strictEqual(queueFullPoint.value, 1);
      assert.strictEqual(
        queueFullPoint.attributes['otel.component.type'],
        'batching_span_processor'
      );
      assert.ok(
        queueFullPoint.attributes['otel.component.name']
          ?.toString()
          .startsWith('batching_span_processor/')
      );
      const successPoint = processedSpansDataPoints.find(
        dataPoint => dataPoint.attributes['error.type'] === undefined
      );
      assert.ok(successPoint);
      assert.strictEqual(successPoint.value, 2);
      assert.strictEqual(
        successPoint.attributes['otel.component.type'],
        'batching_span_processor'
      );
      assert.ok(
        successPoint.attributes['otel.component.name']
          ?.toString()
          .startsWith('batching_span_processor/')
      );
      const failedPoint = processedSpansDataPoints.find(
        dataPoint => dataPoint.attributes['error.type'] === 'BackendError'
      );
      assert.strictEqual(failedPoint, undefined);

      spanCapacityMetric = scopeMetrics.metrics.find(
        m => m.descriptor.name === 'otel.sdk.processor.span.queue.capacity'
      );
      assert.ok(spanCapacityMetric);
      assert.strictEqual(spanCapacityMetric.dataPoints[0].value, 1);
      assert.strictEqual(
        spanCapacityMetric.dataPoints[0].attributes['otel.component.type'],
        'batching_span_processor'
      );
      assert.ok(
        spanCapacityMetric.dataPoints[0].attributes['otel.component.name']
          ?.toString()
          .startsWith('batching_span_processor/')
      );
      assert.strictEqual(spanCapacityMetric.dataPoints[0].value, 1);

      spanQueueSizeMetric = scopeMetrics.metrics.find(
        m => m.descriptor.name === 'otel.sdk.processor.span.queue.size'
      );
      assert.ok(spanQueueSizeMetric);
      assert.strictEqual(spanQueueSizeMetric.dataPoints[0].value, 0);
      assert.strictEqual(
        spanQueueSizeMetric.dataPoints[0].attributes['otel.component.type'],
        'batching_span_processor'
      );
      assert.ok(
        spanQueueSizeMetric.dataPoints[0].attributes['otel.component.name']
          ?.toString()
          .startsWith('batching_span_processor/')
      );
    });

    it('should record already_shutdown for sampled spans ended after shutdown', async () => {
      const metricReader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        readers: [metricReader],
      });
      const processor = new BatchSpanProcessor({
        exporter,
        maxQueueSize: 5,
        maxExportBatchSize: 1,
        scheduledDelayMillis: 1_000_000_000,
        selfObsMeterProvider: meterProvider,
      });
      await processor.shutdown();

      processor.onEnd(createSampledSpan('sampled'));
      processor.onEnd(createUnsampledSpan('unsampled'));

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
      const shutdownPoint = processedSpansDataPoints.find(
        dataPoint => dataPoint.attributes['error.type'] === 'already_shutdown'
      );
      assert.ok(shutdownPoint);
      assert.strictEqual(shutdownPoint.value, 1);
      const otherPoint = processedSpansDataPoints.find(
        dataPoint => dataPoint.attributes['error.type'] !== 'already_shutdown'
      );
      assert.strictEqual(otherPoint, undefined);
    });

    it('should count processed spans when export times out', async () => {
      const clock = sinon.useFakeTimers();
      const metricReader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        readers: [metricReader],
      });
      const exportTimeoutMillis = 1000;
      sinon.stub(exporter, 'export').callsFake(() => {
        // never call the callback to simulate a hung export
      });
      const processor = new BatchSpanProcessor({
        exporter,
        maxExportBatchSize: 1,
        scheduledDelayMillis: 2500,
        exportTimeoutMillis,
        selfObsMeterProvider: meterProvider,
      });

      processor.onEnd(createSampledSpan('span1'));
      await clock.tickAsync(exportTimeoutMillis + 100);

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
      const processedPoint = processedSpansDataPoints.find(
        dataPoint => dataPoint.attributes['error.type'] === undefined
      );
      assert.ok(processedPoint);
      assert.strictEqual(processedPoint.value, 1);
      const failedPoint = processedSpansDataPoints.find(
        dataPoint => dataPoint.attributes['error.type'] !== undefined
      );
      assert.strictEqual(failedPoint, undefined);
    });
  });
});
