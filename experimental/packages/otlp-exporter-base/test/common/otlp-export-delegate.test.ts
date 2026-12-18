/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as sinon from 'sinon';
import * as assert from 'assert';
import type { IExporterTransport } from '../../src';
import { ExportResultCode } from '@opentelemetry/core';
import { type Histogram, MeterProvider } from '@opentelemetry/sdk-metrics';
import { createOtlpExportDelegate } from '../../src/otlp-export-delegate';
import type { ExportResponse } from '../../src';
import type { ISerializer } from '@opentelemetry/otlp-transformer';
import type { IExportPromiseHandler } from '../../src/bounded-queue-export-promise-handler';
import { ExporterMetrics, RequestTooLargeError } from '../../src';
import { registerMockDiagLogger, withResolvers } from './test-utils';
import { TestMetricReader } from '../testHelper';

interface FakeInternalRepresentation {
  foo: string;
}

interface FakeSignalResponse {
  partialSuccess?: { foo: string };
}

type FakeSerializer = ISerializer<
  FakeInternalRepresentation,
  FakeSignalResponse
>;

const internalRepresentation: FakeInternalRepresentation = {
  foo: 'internal',
};

const noopMetrics = new ExporterMetrics({
  componentType: 'test',
  metricsHelper: { name: 'span', countItems: () => 1 },
  url: 'http://example.com',
  meterProvider: undefined,
  responseAttributesFromError: () => ({}),
});

describe('OTLPExportDelegate', function () {
  describe('forceFlush', function () {
    afterEach(function () {
      sinon.restore();
    });

    it('awaits promise queue', async function () {
      // transport does not need to do anything in this case.
      const transportStubs = {
        send: sinon.stub(),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        serializeRequest: sinon.stub(),
        deserializeResponse: sinon.stub(),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // promise queue has not reached capacity yet
      const promiseQueueStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub(),
        awaitAll: sinon.stub().returns(Promise.resolve()),
      };
      const promiseQueue = promiseQueueStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseQueue,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      await exporter.forceFlush();
      sinon.assert.calledOnce(promiseQueueStubs.awaitAll);
    });
  });

  describe('shutdown', function () {
    afterEach(function () {
      sinon.restore();
    });

    it('awaits promise queue', async function () {
      // transport does not need to do anything in this case.
      const transportStubs = {
        send: sinon.stub(),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        serializeRequest: sinon.stub(),
        deserializeResponse: sinon.stub(),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // promise queue has not reached capacity yet
      const promiseQueueStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub(),
        awaitAll: sinon.stub().returns(Promise.resolve()),
      };
      const promiseQueue = promiseQueueStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseQueue,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      await exporter.shutdown();
      sinon.assert.calledOnce(promiseQueueStubs.awaitAll);
    });
  });

  describe('export', function () {
    afterEach(function () {
      sinon.restore();
    });

    it('fails if serializer returns undefined', function (done) {
      // transport does not need to do anything in this case.
      const transportStubs = {
        send: sinon.stub(),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        serializeRequest: sinon.stub().returns(undefined),
        deserializeResponse: sinon.stub(),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // promise queue has not reached capacity yet
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      exporter.export(internalRepresentation, result => {
        try {
          assert.strictEqual(result.code, ExportResultCode.FAILED);
          assert.ok(result.error);
        } catch (err) {
          // ensures we throw if there are more calls to result;
          done(err);
        }
      });

      sinon.assert.calledOnceWithExactly(
        serializerStubs.serializeRequest,
        internalRepresentation
      );
      sinon.assert.notCalled(serializerStubs.deserializeResponse);
      sinon.assert.notCalled(transportStubs.send);
      sinon.assert.notCalled(promiseHandlerStubs.pushPromise);
      sinon.assert.calledOnce(promiseHandlerStubs.hasReachedLimit);
      sinon.assert.notCalled(promiseHandlerStubs.awaitAll);
      done();
    });

    it('fails if promise queue is full', function (done) {
      // transport does not need to do anything in this case.
      const transportStubs = {
        send: sinon.stub(),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      // serializer should be never used when the queue is full, so it does not need to do anything.
      const serializerStubs = {
        serializeRequest: sinon.stub(),
        deserializeResponse: sinon.stub(),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // make queue signal that it is full.
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(true),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      exporter.export(internalRepresentation, result => {
        try {
          assert.strictEqual(result.code, ExportResultCode.FAILED);
          assert.ok(result.error);
        } catch (err) {
          // ensures we throw if there are more calls to result;
          done(err);
        }
      });

      sinon.assert.notCalled(serializerStubs.serializeRequest);
      sinon.assert.notCalled(serializerStubs.deserializeResponse);
      sinon.assert.notCalled(transportStubs.send);
      sinon.assert.notCalled(promiseHandlerStubs.pushPromise);
      sinon.assert.calledOnce(promiseHandlerStubs.hasReachedLimit);
      sinon.assert.notCalled(promiseHandlerStubs.awaitAll);
      done();
    });

    it('fails and records metrics without sending if serialized request exceeds maxRequestSize', async function () {
      const metricReader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        readers: [metricReader],
      });
      const transportStubs = {
        send: sinon.stub(),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        serializeRequest: sinon.stub().returns(Uint8Array.from([1, 2, 3])),
        deserializeResponse: sinon.stub(),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: new ExporterMetrics({
            componentType: 'test',
            metricsHelper: { name: 'span', countItems: () => 5 },
            url: undefined,
            meterProvider,
            responseAttributesFromError: () => ({}),
          }),
        },
        {
          timeout: 1000,
          maxRequestSize: 2,
        }
      );

      await new Promise<void>(resolve => {
        exporter.export(internalRepresentation, result => {
          assert.strictEqual(result.code, ExportResultCode.FAILED);
          assert.ok(result.error instanceof RequestTooLargeError);
          assert.strictEqual(result.error.requestSize, 3);
          assert.strictEqual(result.error.maxRequestSize, 2);
          resolve();
        });
      });

      sinon.assert.notCalled(transportStubs.send);
      sinon.assert.notCalled(promiseHandlerStubs.pushPromise);

      const { resourceMetrics } = await metricReader.collect();
      const exported = resourceMetrics.scopeMetrics[0].metrics.find(
        metric => metric.descriptor.name === 'otel.sdk.exporter.span.exported'
      );
      assert.ok(exported);
      assert.strictEqual(exported.dataPoints[0].value, 5);
      assert.strictEqual(
        exported.dataPoints[0].attributes['error.type'],
        'RequestTooLargeError'
      );
    });

    for (const maxRequestSize of [3, 0]) {
      it(`sends request when maxRequestSize is ${maxRequestSize}`, function (done) {
        const exportResponse: ExportResponse = {
          data: Uint8Array.from([]),
          status: 'success',
        };
        const transportStubs = {
          send: sinon.stub().returns(Promise.resolve(exportResponse)),
          shutdown: sinon.stub(),
        };
        const mockTransport = transportStubs as IExporterTransport;

        const serializerStubs = {
          serializeRequest: sinon.stub().returns(Uint8Array.from([1, 2, 3])),
          deserializeResponse: sinon.stub().returns({}),
        };
        const mockSerializer = serializerStubs as FakeSerializer;

        const promiseHandlerStubs = {
          pushPromise: sinon.stub(),
          hasReachedLimit: sinon.stub().returns(false),
          awaitAll: sinon.stub(),
        };
        const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

        const exporter = createOtlpExportDelegate(
          {
            promiseHandler: promiseHandler,
            serializer: mockSerializer,
            transport: mockTransport,
            metrics: noopMetrics,
          },
          {
            timeout: 1000,
            maxRequestSize,
          }
        );

        exporter.export(internalRepresentation, result => {
          try {
            assert.strictEqual(result.code, ExportResultCode.SUCCESS);
            sinon.assert.calledOnce(transportStubs.send);
            done();
          } catch (err) {
            done(err);
          }
        });
      });
    }

    it('returns success if send promise resolves with success', function (done) {
      const exportResponse: ExportResponse = {
        data: Uint8Array.from([]),
        status: 'success',
      };
      // transport fakes empty response
      const transportStubs = {
        send: sinon.stub().returns(Promise.resolve(exportResponse)),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        // simulate that the serializer returns something to send
        serializeRequest: sinon.stub().returns(Uint8Array.from([1])),
        // simulate that it returns a full success (empty response)
        deserializeResponse: sinon.stub().returns({}),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // mock a queue that has not yet reached capacity
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      exporter.export(internalRepresentation, result => {
        try {
          assert.strictEqual(result.code, ExportResultCode.SUCCESS);
          assert.strictEqual(result.error, undefined);

          // assert here as otherwise the promise will not have executed yet
          sinon.assert.calledOnce(serializerStubs.serializeRequest);
          sinon.assert.calledOnce(transportStubs.send);
          sinon.assert.calledOnce(promiseHandlerStubs.pushPromise);
          sinon.assert.calledOnce(promiseHandlerStubs.hasReachedLimit);
          sinon.assert.notCalled(promiseHandlerStubs.awaitAll);
          done();
        } catch (err) {
          // ensures we throw if there are more calls to result;
          done(err);
        }
      });
    });

    it('returns failure if send promise resolves with failure', function (done) {
      const exportResponse: ExportResponse = {
        status: 'failure',
        error: new Error('failure'),
      };
      // transport fakes empty response
      const transportStubs = {
        send: sinon.stub().returns(Promise.resolve(exportResponse)),
        shutdown: sinon.stub,
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        // simulate that the serializer returns something to send
        serializeRequest: sinon.stub().returns(Uint8Array.from([1])),
        // simulate that it returns a full success (empty response)
        deserializeResponse: sinon.stub().returns({}),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // mock a queue that has not yet reached capacity
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      exporter.export(internalRepresentation, result => {
        try {
          assert.strictEqual(result.code, ExportResultCode.FAILED);
          assert.strictEqual(result.error, exportResponse.error);

          // assert here as otherwise the promise will not have executed yet
          sinon.assert.calledOnce(serializerStubs.serializeRequest);
          sinon.assert.calledOnce(transportStubs.send);
          sinon.assert.calledOnce(promiseHandlerStubs.pushPromise);
          sinon.assert.calledOnce(promiseHandlerStubs.hasReachedLimit);
          sinon.assert.notCalled(promiseHandlerStubs.awaitAll);
          done();
        } catch (err) {
          // ensures we throw if there are more calls to result;
          done(err);
        }
      });
    });

    it('returns unknown failure if send promise resolves with failure but no error', function (done) {
      const exportResponse: ExportResponse = {
        status: 'failure',
        error: undefined as any,
      };
      // transport fakes empty response
      const transportStubs = {
        send: sinon.stub().returns(Promise.resolve(exportResponse)),
        shutdown: sinon.stub,
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        // simulate that the serializer returns something to send
        serializeRequest: sinon.stub().returns(Uint8Array.from([1])),
        // simulate that it returns a full success (empty response)
        deserializeResponse: sinon.stub().returns({}),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // mock a queue that has not yet reached capacity
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      exporter.export(internalRepresentation, result => {
        try {
          assert.strictEqual(result.code, ExportResultCode.FAILED);
          assert.strictEqual(
            result.error?.message,
            'Export failed with unknown error'
          );

          // assert here as otherwise the promise will not have executed yet
          sinon.assert.calledOnce(serializerStubs.serializeRequest);
          sinon.assert.calledOnce(transportStubs.send);
          sinon.assert.calledOnce(promiseHandlerStubs.pushPromise);
          sinon.assert.calledOnce(promiseHandlerStubs.hasReachedLimit);
          sinon.assert.notCalled(promiseHandlerStubs.awaitAll);
          done();
        } catch (err) {
          // ensures we throw if there are more calls to result;
          done(err);
        }
      });
    });

    it('returns failure if send promise resolves with retryable', function (done) {
      const exportResponse: ExportResponse = {
        status: 'retryable',
      };
      // transport fakes empty response
      const transportStubs = {
        send: sinon.stub().returns(Promise.resolve(exportResponse)),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        // simulate that the serializer returns something to send
        serializeRequest: sinon.stub().returns(Uint8Array.from([1])),
        // simulate that it returns a full success (empty response)
        deserializeResponse: sinon.stub().returns({}),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // mock a queue that has not yet reached capacity
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      exporter.export(internalRepresentation, result => {
        try {
          assert.strictEqual(result.code, ExportResultCode.FAILED);
          assert.strictEqual(
            result.error?.message,
            'Export failed with retryable status'
          );

          // assert here as otherwise the promise will not have executed yet
          sinon.assert.calledOnce(serializerStubs.serializeRequest);
          sinon.assert.calledOnce(transportStubs.send);
          sinon.assert.calledOnce(promiseHandlerStubs.pushPromise);
          sinon.assert.calledOnce(promiseHandlerStubs.hasReachedLimit);
          sinon.assert.notCalled(promiseHandlerStubs.awaitAll);
          done();
        } catch (err) {
          // ensures we throw if there are more calls to result;
          done(err);
        }
      });
    });

    it('returns success if response is returned', function (done) {
      // returns full success response (empty body)
      const exportResponse: ExportResponse = {
        data: Uint8Array.from([]),
        status: 'success',
      };

      // transport does not need to do anything in this case.
      const transportStubs = {
        send: sinon.stub().returns(Promise.resolve(exportResponse)),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const response: FakeSignalResponse = {};

      const serializerStubs = {
        // simulate that the serializer returns something to send
        serializeRequest: sinon.stub().returns(Uint8Array.from([1])),
        // simulate that it returns a partial success (response with contents)
        deserializeResponse: sinon.stub().returns(response),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // mock a queue that has not yet reached capacity
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      exporter.export(internalRepresentation, result => {
        try {
          assert.strictEqual(result.code, ExportResultCode.SUCCESS);
          assert.strictEqual(result.error, undefined);

          // assert here as otherwise the promise will not have executed yet
          sinon.assert.calledOnce(serializerStubs.serializeRequest);
          sinon.assert.calledOnce(transportStubs.send);
          sinon.assert.calledOnce(promiseHandlerStubs.pushPromise);
          sinon.assert.calledOnce(promiseHandlerStubs.hasReachedLimit);
          sinon.assert.notCalled(promiseHandlerStubs.awaitAll);
          done();
        } catch (err) {
          // ensures we throw if there are more calls to result;
          done(err);
        }
      });
    });

    it('returns success even if response cannot be deserialized', function (done) {
      const { warn } = registerMockDiagLogger();
      // returns mock success response (empty body)
      const exportResponse: ExportResponse = {
        data: Uint8Array.from([]),
        status: 'success',
      };

      // transport does not need to do anything in this case.
      const transportStubs = {
        send: sinon.stub().returns(Promise.resolve(exportResponse)),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        // simulate that the serializer returns something to send
        serializeRequest: sinon.stub().returns(Uint8Array.from([1])),
        // simulate that it returns a partial success (response with contents)
        deserializeResponse: sinon.stub().throws(new Error()),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // mock a queue that has not yet reached capacity
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      exporter.export(internalRepresentation, result => {
        try {
          assert.strictEqual(result.code, ExportResultCode.SUCCESS);
          assert.strictEqual(result.error, undefined);

          // assert here as otherwise the promise will not have executed yet
          sinon.assert.calledOnceWithMatch(
            warn,
            'OTLPExportDelegate',
            'Export succeeded but could not deserialize response - is the response specification compliant?',
            sinon.match.instanceOf(Error),
            exportResponse.data
          );
          sinon.assert.calledOnce(serializerStubs.serializeRequest);
          sinon.assert.calledOnce(transportStubs.send);
          sinon.assert.calledOnce(promiseHandlerStubs.pushPromise);
          sinon.assert.calledOnce(promiseHandlerStubs.hasReachedLimit);
          sinon.assert.notCalled(promiseHandlerStubs.awaitAll);
          done();
        } catch (err) {
          // ensures we throw if there are more calls to result;
          done(err);
        }
      });
    });

    it('returns success and warns on partial success response', function (done) {
      const { warn } = registerMockDiagLogger();
      // returns mock success response (empty body)
      const exportResponse: ExportResponse = {
        data: Uint8Array.from([]),
        status: 'success',
      };

      // transport does not need to do anything in this case.
      const transportStubs = {
        send: sinon.stub().returns(Promise.resolve(exportResponse)),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const partialSuccessResponse: FakeSignalResponse = {
        partialSuccess: { foo: 'bar' },
      };

      const serializerStubs = {
        // simulate that the serializer returns something to send
        serializeRequest: sinon.stub().returns(Uint8Array.from([1])),
        // simulate that it returns a partial success (response with contents)
        deserializeResponse: sinon.stub().returns(partialSuccessResponse),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // mock a queue that has not yet reached capacity
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      exporter.export(internalRepresentation, result => {
        try {
          assert.strictEqual(result.code, ExportResultCode.SUCCESS);
          assert.strictEqual(result.error, undefined);

          // assert here as otherwise the promise will not have executed yet
          sinon.assert.calledOnceWithMatch(
            warn,
            'Received Partial Success response:',
            JSON.stringify(partialSuccessResponse.partialSuccess)
          );
          sinon.assert.calledOnce(serializerStubs.serializeRequest);
          sinon.assert.calledOnce(transportStubs.send);
          sinon.assert.calledOnce(promiseHandlerStubs.pushPromise);
          sinon.assert.calledOnce(promiseHandlerStubs.hasReachedLimit);
          sinon.assert.notCalled(promiseHandlerStubs.awaitAll);
          done();
        } catch (err) {
          // ensures we throw if there are more calls to result;
          done(err);
        }
      });
    });

    it('returns failure when send rejects', function (done) {
      const transportStubs = {
        // make transport reject
        send: sinon.stub().returns(Promise.reject(new Error())),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        // simulate that the serializer returns something to send
        serializeRequest: sinon.stub().returns(Uint8Array.from([1])),
        // does not need to do anything, should never be called.
        deserializeResponse: sinon.stub(),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // mock a queue that has not yet reached capacity
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler: promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: noopMetrics,
        },
        {
          timeout: 1000,
        }
      );

      exporter.export(internalRepresentation, result => {
        try {
          assert.strictEqual(result.code, ExportResultCode.FAILED);
          assert.ok(result.error);

          // assert here as otherwise the promise will not have executed yet
          sinon.assert.calledOnce(serializerStubs.serializeRequest);
          sinon.assert.notCalled(serializerStubs.deserializeResponse);
          sinon.assert.calledOnce(transportStubs.send);
          sinon.assert.calledOnce(promiseHandlerStubs.pushPromise);
          sinon.assert.calledOnce(promiseHandlerStubs.hasReachedLimit);
          sinon.assert.notCalled(promiseHandlerStubs.awaitAll);
          done();
        } catch (err) {
          // ensures we throw if there are more calls to result;
          done(err);
        }
      });
    });
  });

  describe('sdk metrics', () => {
    it('records metrics for success', async () => {
      const metricReader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        readers: [metricReader],
      });
      const exportResponse: ExportResponse = {
        data: Uint8Array.from([]),
        status: 'success',
      };

      const { resolve: resolveSend, promise: sendPromise } =
        withResolvers<typeof exportResponse>();

      const transportStubs = {
        send: sinon.stub().returns(sendPromise),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        // simulate that the serializer returns something to send
        serializeRequest: sinon.stub().returns(Uint8Array.from([1])),
        // simulate that it returns a full success (empty response)
        deserializeResponse: sinon.stub().returns({}),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // mock a queue that has not yet reached capacity
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: new ExporterMetrics({
            componentType: 'test_exporter',
            metricsHelper: { name: 'span', countItems: () => 5 },
            url: 'http://localhost:12234',
            meterProvider,
            responseAttributesFromError: () => ({}),
          }),
        },
        {
          timeout: 1000,
        }
      );

      const exportPromise = new Promise<void>(resolve => {
        exporter.export(internalRepresentation, result => {
          assert.strictEqual(result.code, ExportResultCode.SUCCESS);
          assert.strictEqual(result.error, undefined);
          resolve();
        });
      });

      let { resourceMetrics } = await metricReader.collect();
      let metrics = resourceMetrics.scopeMetrics[0].metrics;
      let inflight = metrics.find(
        metric => metric.descriptor.name === 'otel.sdk.exporter.span.inflight'
      );
      assert.ok(inflight);
      assert.strictEqual(inflight.dataPoints[0].value, 5);
      assert.deepStrictEqual(inflight.dataPoints[0].attributes, {
        'otel.component.type': 'test_exporter',
        'otel.component.name': 'test_exporter/0',
        'server.address': 'localhost',
        'server.port': 12234,
      });

      resolveSend(exportResponse);
      await exportPromise;

      ({ resourceMetrics } = await metricReader.collect());
      metrics = resourceMetrics.scopeMetrics[0].metrics;
      inflight = metrics.find(
        metric => metric.descriptor.name === 'otel.sdk.exporter.span.inflight'
      );
      const exported = metrics.find(
        metric => metric.descriptor.name === 'otel.sdk.exporter.span.exported'
      );
      const duration = metrics.find(
        metric =>
          metric.descriptor.name === 'otel.sdk.exporter.operation.duration'
      );
      assert.ok(inflight);
      assert.strictEqual(inflight.dataPoints[0].value, 0);
      assert.deepStrictEqual(inflight.dataPoints[0].attributes, {
        'otel.component.type': 'test_exporter',
        'otel.component.name': 'test_exporter/0',
        'server.address': 'localhost',
        'server.port': 12234,
      });

      assert.ok(exported);
      assert.ok(duration);
      assert.strictEqual(exported.dataPoints[0].value, 5);
      assert.deepStrictEqual(exported.dataPoints[0].attributes, {
        'otel.component.type': 'test_exporter',
        'otel.component.name': 'test_exporter/0',
        'server.address': 'localhost',
        'server.port': 12234,
      });
      const histogram = duration.dataPoints[0].value as Histogram;
      assert.strictEqual(histogram.count, 1);
      assert.deepStrictEqual(duration.dataPoints[0].attributes, {
        'otel.component.type': 'test_exporter',
        'otel.component.name': 'test_exporter/0',
        'server.address': 'localhost',
        'server.port': 12234,
      });

      await exporter.shutdown();
    });

    it('records metrics for Error', async () => {
      const metricReader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        readers: [metricReader],
      });
      const exportResponse: ExportResponse = {
        status: 'failure',
        error: TypeError('code 123'),
      };

      const transportStubs = {
        send: sinon.stub().returns(Promise.resolve(exportResponse)),
        shutdown: sinon.stub(),
      };
      const mockTransport = transportStubs as IExporterTransport;

      const serializerStubs = {
        // simulate that the serializer returns something to send
        serializeRequest: sinon.stub().returns(Uint8Array.from([1])),
        // simulate that it returns a full success (empty response)
        deserializeResponse: sinon.stub().returns({}),
      };
      const mockSerializer = serializerStubs as FakeSerializer;

      // mock a queue that has not yet reached capacity
      const promiseHandlerStubs = {
        pushPromise: sinon.stub(),
        hasReachedLimit: sinon.stub().returns(false),
        awaitAll: sinon.stub(),
      };
      const promiseHandler = promiseHandlerStubs as IExportPromiseHandler;

      const exporter = createOtlpExportDelegate(
        {
          promiseHandler,
          serializer: mockSerializer,
          transport: mockTransport,
          metrics: new ExporterMetrics({
            componentType: 'test_exporter',
            metricsHelper: { name: 'span', countItems: () => 5 },
            url: 'http://localhost:12234',
            meterProvider,
            responseAttributesFromError: (e: Error | string | undefined) => {
              if (e instanceof TypeError) {
                return { code: e.message.split(' ')[1] };
              }
              return {};
            },
          }),
        },
        {
          timeout: 1000,
        }
      );

      await new Promise<void>(resolve => {
        exporter.export(internalRepresentation, result => {
          assert.strictEqual(result.code, ExportResultCode.FAILED);
          resolve();
        });
      });

      const { resourceMetrics } = await metricReader.collect();
      const metrics = resourceMetrics.scopeMetrics[0].metrics;
      const exported = metrics.find(
        metric => metric.descriptor.name === 'otel.sdk.exporter.span.exported'
      );
      const duration = metrics.find(
        metric =>
          metric.descriptor.name === 'otel.sdk.exporter.operation.duration'
      );
      assert.ok(exported);
      assert.ok(duration);
      assert.strictEqual(exported.dataPoints[0].value, 5);
      assert.deepStrictEqual(exported.dataPoints[0].attributes, {
        'otel.component.type': 'test_exporter',
        'otel.component.name': 'test_exporter/1',
        'server.address': 'localhost',
        'server.port': 12234,
        'error.type': 'TypeError',
      });
      const histogram = duration.dataPoints[0].value as Histogram;
      assert.strictEqual(histogram.count, 1);
      assert.strictEqual(histogram.count, 1);
      assert.deepStrictEqual(duration.dataPoints[0].attributes, {
        'otel.component.type': 'test_exporter',
        'otel.component.name': 'test_exporter/1',
        'server.address': 'localhost',
        'server.port': 12234,
        'error.type': 'TypeError',
        code: '123',
      });

      await exporter.shutdown();
    });
  });
});
