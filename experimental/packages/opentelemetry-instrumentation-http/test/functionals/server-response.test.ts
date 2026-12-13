/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import { context, SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { getRPCMetadata, RPCType } from '@opentelemetry/core';
import {
  AggregationTemporality,
  DataPointType,
  InMemoryMetricExporter,
  MeterProvider,
} from '@opentelemetry/sdk-metrics';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import {
  ATTR_ERROR_TYPE,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_HTTP_ROUTE,
} from '@opentelemetry/semantic-conventions';
import * as assert from 'assert';
import { readFileSync } from 'fs';
import * as net from 'net';
import * as sinon from 'sinon';
import * as tls from 'tls';
import { HttpInstrumentation } from '../../src/http';
import { TestMetricReader } from '../utils/TestMetricReader';

class TestHttpInstrumentation extends HttpInstrumentation {
  wrap = this._wrap;
  unwrap = this._unwrap;
}

const instrumentation = new TestHttpInstrumentation();
instrumentation.enable();
instrumentation.disable();

import * as http from 'http';
import * as https from 'https';

for (const protocol of ['http', 'https']) {
  describe(`${protocol} server response completion`, () => {
    let server: http.Server;
    let socket: net.Socket;
    let contextManager: AsyncLocalStorageContextManager;
    let spanExporter: InMemorySpanExporter;
    let tracerProvider: TracerProvider;
    let metricExporter: InMemoryMetricExporter;
    let metricReader: TestMetricReader;
    let meterProvider: MeterProvider;
    let customHookCalls: number;

    beforeEach(async () => {
      contextManager = new AsyncLocalStorageContextManager().enable();
      context.setGlobalContextManager(contextManager);
      spanExporter = new InMemorySpanExporter();
      tracerProvider = new TracerProvider({
        spanProcessors: [new SimpleSpanProcessor({ exporter: spanExporter })],
      });
      metricExporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
      metricReader = new TestMetricReader(metricExporter);
      meterProvider = new MeterProvider({ readers: [metricReader] });
      instrumentation.setTracerProvider(tracerProvider);
      instrumentation.setMeterProvider(meterProvider);
      customHookCalls = 0;
      instrumentation.setConfig({
        disableOutgoingRequestInstrumentation: true,
        requestHook: () => {
          const rpcData = getRPCMetadata(context.active());
          if (rpcData?.type === RPCType.HTTP) {
            rpcData.route = '/upload';
          }
        },
        applyCustomAttributesOnSpan: span => {
          customHookCalls++;
          span.setAttribute('custom', true);
        },
      });
      instrumentation.enable();
      server =
        protocol === 'http'
          ? http.createServer()
          : https.createServer({
              key: readFileSync('test/fixtures/server-key.pem'),
              cert: readFileSync('test/fixtures/server-cert.pem'),
            });
      await new Promise<void>(resolve =>
        server.listen(0, '127.0.0.1', resolve)
      );
    });

    afterEach(async () => {
      socket?.destroy();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      sinon.restore();
      instrumentation.disable();
      await tracerProvider.shutdown();
      await meterProvider.shutdown();
      contextManager.disable();
      context.disable();
    });

    function request(
      onRequest: (
        request: http.IncomingMessage,
        response: http.ServerResponse
      ) => void,
      body = 'hello',
      method = 'POST'
    ): Promise<http.ServerResponse> {
      return new Promise((resolve, reject) => {
        server.once('request', (request, response) => {
          response.once('close', () => resolve(response));
          onRequest(request, response);
        });
        const options = {
          host: '127.0.0.1',
          port: (server.address() as net.AddressInfo).port,
        };
        socket =
          protocol === 'http'
            ? net.connect(options)
            : tls.connect({
                ...options,
                ca: readFileSync('test/fixtures/server-cert.pem'),
                servername: 'ca',
                rejectUnauthorized: true,
              });
        socket.once('error', reject);
        socket.once(protocol === 'http' ? 'connect' : 'secureConnect', () => {
          if (socket instanceof tls.TLSSocket) {
            assert.strictEqual(socket.authorized, true);
          }
          socket.write(
            `${method} /upload HTTP/1.1\r\nHost: localhost\r\nContent-Length: 10\r\nConnection: close\r\n\r\n${body}`
          );
        });
      });
    }

    async function assertTelemetry(statusCode?: number, errorType?: string) {
      const spans = spanExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 1);
      const [span] = spans;
      assert.strictEqual(span.kind, SpanKind.SERVER);
      assert.strictEqual(
        span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE],
        statusCode
      );
      assert.strictEqual(span.attributes[ATTR_ERROR_TYPE], errorType);
      assert.strictEqual(
        span.status.code,
        errorType === undefined ? SpanStatusCode.UNSET : SpanStatusCode.ERROR
      );
      assert.strictEqual(span.attributes[ATTR_HTTP_ROUTE], '/upload');
      assert.strictEqual(span.attributes.custom, true);
      assert.strictEqual(customHookCalls, 1);
      assert.deepStrictEqual(span.events, []);

      await metricReader.collectAndExport();
      const metrics = metricExporter.getMetrics()[0].scopeMetrics[0].metrics;
      assert.strictEqual(metrics.length, 1);
      const [metric] = metrics;
      assert.strictEqual(
        metric.descriptor.name,
        'http.server.request.duration'
      );
      assert.ok(metric.dataPointType === DataPointType.HISTOGRAM);
      assert.strictEqual(metric.dataPoints.length, 1);
      const [point] = metric.dataPoints;
      assert.strictEqual(point.value.count, 1);
      assert.strictEqual(
        point.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE],
        statusCode
      );
      assert.strictEqual(point.attributes[ATTR_ERROR_TYPE], errorType);
      assert.strictEqual(point.attributes[ATTR_HTTP_ROUTE], '/upload');
    }

    for (const statusCode of [200, 503]) {
      it(`omits an unsent ${statusCode} when the client disconnects`, async () => {
        const response = await request((request, response) => {
          request.resume();
          response.statusCode = statusCode;
          socket.destroy();
        });
        assert.strictEqual(response.headersSent, false);
        assert.strictEqual(response.writableFinished, false);
        await assertTelemetry(undefined, 'ERR_STREAM_PREMATURE_CLOSE');
      });
    }

    for (const statusCode of [200, 503]) {
      it(`preserves a sent ${statusCode} when the client disconnects`, async () => {
        const response = await request((request, response) => {
          request.resume();
          socket.once('data', () => socket.destroy());
          response.writeHead(statusCode);
          response.flushHeaders();
        });
        assert.strictEqual(response.headersSent, true);
        assert.strictEqual(response.writableFinished, false);
        await assertTelemetry(statusCode, 'ERR_STREAM_PREMATURE_CLOSE');
      });
    }

    for (const clearSocket of [false, true]) {
      it(`records a failed buffered write${clearSocket ? ' with a cleared request socket' : ''}`, async () => {
        let writeFailed = false;
        const failWrite = (callback: (error?: Error | null) => void) => {
          setImmediate(() => {
            writeFailed = true;
            callback(new Error('write failed'));
          });
        };
        const response = await request((request, response) => {
          request.resume();
          sinon
            .stub(request.socket, '_write')
            .callsFake((_data, _encoding, cb) => {
              failWrite(cb);
            });
          sinon.stub(request.socket, '_writev').callsFake((_data, cb) => {
            failWrite(cb);
          });
          response.end('hello', () => {});
          if (clearSocket) {
            Object.defineProperty(request, 'socket', { value: null });
          }
        }, 'helloworld');
        assert.strictEqual(writeFailed, true);
        assert.strictEqual(response.headersSent, true);
        assert.strictEqual(response.writableEnded, true);
        await assertTelemetry(200, 'ERR_STREAM_PREMATURE_CLOSE');
      });
    }

    it('preserves completion when the socket fails after finish', async () => {
      const failure = new Error('later socket failure');
      const response = await request((request, response) => {
        request.resume();
        response.once('finish', () => request.socket.destroy(failure));
        response.end();
      }, 'helloworld');
      assert.strictEqual(response.writableFinished, true);
      await assertTelemetry(200);
    });

    it('preserves completion when a prepended finish listener destroys the socket', async () => {
      const response = await request((request, response) => {
        request.resume();
        response.prependOnceListener('finish', () =>
          request.socket.destroy(new Error('cleanup'))
        );
        response.end();
      }, 'helloworld');
      assert.strictEqual(response.writableFinished, true);
      await assertTelemetry(200);
    });

    it('preserves completion when the end callback destroys the socket', async () => {
      const response = await request((request, response) => {
        request.resume();
        response.end('ok', 'utf8', () =>
          request.socket.destroy(new Error('cleanup'))
        );
      }, 'helloworld');
      assert.strictEqual(response.writableFinished, true);
      await assertTelemetry(200);
    });

    for (const method of ['emit', 'end'] as const) {
      it(`preserves an existing response ${method} wrapper`, async () => {
        const prototype = http.ServerResponse.prototype;
        const wrapper = sinon.spy(prototype[method]);
        instrumentation.wrap(
          prototype,
          method,
          () => wrapper as http.ServerResponse[typeof method]
        );
        try {
          const response = await request((request, response) => {
            request.resume();
            response.end();
          }, 'helloworld');
          assert.strictEqual(prototype[method], wrapper);
          sinon.assert.calledOn(wrapper, response);
          await assertTelemetry(200);
        } finally {
          instrumentation.unwrap(prototype, method);
        }
      });
    }

    it('preserves errors passed to the end callback', async () => {
      let callbackError: NodeJS.ErrnoException | undefined;
      let emittedError: Error | undefined;
      await request((request, response) => {
        request.resume();
        response.on('error', error => {
          emittedError = error;
        });
        response.end('ok');
        response.end('again', (error?: NodeJS.ErrnoException) => {
          callbackError = error;
        });
      }, 'helloworld');
      assert.strictEqual(callbackError?.code, 'ERR_STREAM_WRITE_AFTER_END');
      assert.strictEqual(callbackError, emittedError);
    });

    it('preserves completion from a response hook', async () => {
      instrumentation.setConfig({
        ...instrumentation.getConfig(),
        responseHook: (_span, response) => {
          assert.ok(response instanceof http.ServerResponse);
          const transport = response.socket;
          assert.ok(transport);
          response.end(() => transport.destroy(new Error('cleanup')));
        },
      });
      await request(request => request.resume(), 'helloworld');
      await assertTelemetry(200);
    });

    it('preserves completion when the request socket is cleared before finish', async () => {
      const response = await request((request, response) => {
        request.resume();
        request.on('end', () => {
          Object.defineProperty(request, 'socket', { value: null });
          response.end();
        });
      }, 'helloworld');
      assert.strictEqual(response.writableFinished, true);
      await assertTelemetry(200);
    });

    it('records server destruction while an ended response is still buffered', async () => {
      const response = await request((request, response) => {
        request.resume();
        socket.pause();
        response.end(Buffer.alloc(8 * 1024 * 1024));
        response.destroy();
      });
      assert.strictEqual(response.writableEnded, true);
      await assertTelemetry(200, 'ERR_STREAM_PREMATURE_CLOSE');
    });

    it('preserves a thrown handler error when the response closes', async () => {
      const failure = new RangeError('application failure');
      const emit = server.emit;
      server.emit = function (event: string, ...args: unknown[]) {
        try {
          return Reflect.apply(emit, this, [event, ...args]);
        } catch (error) {
          if (event !== 'request') {
            throw error;
          }
          assert.strictEqual(error, failure);
          (args[1] as http.ServerResponse).destroy();
          return true;
        }
      };
      await request(request => {
        request.resume();
        throw failure;
      });

      const spans = spanExporter.getFinishedSpans();
      assert.strictEqual(spans.length, 1);
      assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
      assert.strictEqual(spans[0].attributes[ATTR_ERROR_TYPE], 'RangeError');
      assert.strictEqual(spans[0].events.length, 1);
      assert.strictEqual(customHookCalls, 0);
      await metricReader.collectAndExport();
      const [metric] = metricExporter.getMetrics()[0].scopeMetrics[0].metrics;
      assert.ok(metric.dataPointType === DataPointType.HISTOGRAM);
      assert.strictEqual(metric.dataPoints.length, 1);
      assert.strictEqual(metric.dataPoints[0].value.count, 1);
      assert.strictEqual(
        metric.dataPoints[0].attributes[ATTR_ERROR_TYPE],
        'RangeError'
      );
    });

    for (const statusCode of [200, 204, 302, 404, 500]) {
      it(`preserves a completed ${statusCode} response`, async () => {
        const response = await request((request, response) => {
          request.resume();
          request.on('end', () => {
            response.statusCode = statusCode;
            response.end();
          });
        }, 'helloworld');
        assert.strictEqual(response.writableFinished, true);
        await assertTelemetry(
          statusCode,
          statusCode === 500 ? '500' : undefined
        );
      });
    }

    it('preserves a completed response to an incomplete request body', async () => {
      const response = await request((request, response) => {
        request.resume();
        response.writeHead(413);
        response.end();
      });
      assert.strictEqual(response.writableFinished, true);
      await assertTelemetry(413);
    });

    it('preserves a completed HEAD response', async () => {
      const response = await request(
        (request, response) => {
          request.resume();
          response.end();
        },
        'helloworld',
        'HEAD'
      );
      assert.strictEqual(response.writableFinished, true);
      await assertTelemetry(200);
    });
  });
}
