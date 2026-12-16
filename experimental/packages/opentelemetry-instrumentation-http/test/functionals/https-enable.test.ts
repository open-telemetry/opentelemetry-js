/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Span as ISpan } from '@opentelemetry/api';
import {
  SpanStatusCode,
  context,
  propagation,
  SpanKind,
  trace,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import type { ContextManager } from '@opentelemetry/api';
import {
  TracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace';
import {
  ATTR_CLIENT_ADDRESS,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_NETWORK_PROTOCOL_VERSION,
  ATTR_SERVER_PORT,
} from '@opentelemetry/semantic-conventions';
import * as assert from 'assert';
import * as fs from 'fs';
import { HttpInstrumentation } from '../../';
import { assertSpan } from '../utils/assertSpan';
import { DummyPropagation } from '../utils/DummyPropagation';

const instrumentation = new HttpInstrumentation();
instrumentation.enable();
instrumentation.disable();

import * as http from 'http';
import * as https from 'https';
import { httpsRequest } from '../utils/httpsRequest';

const applyCustomAttributesOnSpanErrorMessage =
  'bad applyCustomAttributesOnSpan function';

let server: https.Server;
const serverPort = 32345;
const protocol = 'https';
const hostname = 'localhost';
const pathname = '/test';
const memoryExporter = new InMemorySpanExporter();
const provider = new TracerProvider({
  spanProcessors: [new SimpleSpanProcessor({ exporter: memoryExporter })],
});
instrumentation.setTracerProvider(provider);
const tracer = provider.getTracer('test-https');

export const customAttributeFunction = (span: ISpan): void => {
  span.setAttribute('span kind', SpanKind.CLIENT);
};

describe('HttpsInstrumentation', () => {
  let contextManager: ContextManager;

  beforeEach(() => {
    contextManager = new AsyncLocalStorageContextManager().enable();
    propagation.setGlobalPropagator(new DummyPropagation());
    context.setGlobalContextManager(contextManager);
  });

  afterEach(() => {
    contextManager.disable();
    context.disable();
    propagation.disable();
  });

  describe('enable()', () => {
    describe('with bad instrumentation options', () => {
      beforeEach(() => {
        memoryExporter.reset();
      });

      before(() => {
        instrumentation.setConfig({
          ignoreIncomingRequestHook: _request => {
            throw new Error('bad ignoreIncomingRequestHook function');
          },
          ignoreOutgoingRequestHook2: _request => {
            throw new Error('bad ignoreOutgoingRequestHook2 function');
          },
          applyCustomAttributesOnSpan: () => {
            throw new Error(applyCustomAttributesOnSpanErrorMessage);
          },
        });
        instrumentation.enable();
        server = https.createServer(
          {
            key: fs.readFileSync('test/fixtures/server-key.pem'),
            cert: fs.readFileSync('test/fixtures/server-cert.pem'),
          },
          (request, response) => {
            response.end('Test Server Response');
          }
        );

        server.listen(serverPort);
      });

      after(() => {
        server.close();
        instrumentation.disable();
      });

      it('should generate valid spans (client side and server side)', async () => {
        const result = await httpsRequest.get(
          `${protocol}://${hostname}:${serverPort}${pathname}`,
          {
            headers: {
              'user-agent': 'tester',
            },
          }
        );
        const spans = memoryExporter.getFinishedSpans();
        const [incomingSpan, outgoingSpan] = spans;
        const validations = {
          hostname,
          httpStatusCode: result.statusCode!,
          httpMethod: result.method!,
          pathname,
          resHeaders: result.resHeaders,
          reqHeaders: result.reqHeaders,
          component: 'https',
        };

        assert.strictEqual(spans.length, 2);
        assertSpan(incomingSpan, SpanKind.SERVER, validations);
        assertSpan(outgoingSpan, SpanKind.CLIENT, validations);
        assert.strictEqual(
          incomingSpan.attributes[ATTR_SERVER_PORT],
          serverPort
        );
        assert.strictEqual(
          outgoingSpan.attributes[ATTR_SERVER_PORT],
          serverPort
        );
      });
    });

    describe('with good instrumentation options', () => {
      beforeEach(() => {
        memoryExporter.reset();
      });

      before(() => {
        instrumentation.setConfig({
          ignoreIncomingRequestHook: request => {
            return (
              request.headers['user-agent']?.match('ignored-string') != null
            );
          },
          ignoreOutgoingRequestHook2: request => {
            const userAgent = request.getHeader('user-agent');
            if (typeof userAgent === 'string') {
              return userAgent.match('ignored-string') != null;
            }
            return false;
          },
          applyCustomAttributesOnSpan: customAttributeFunction,
        });
        instrumentation.enable();
        server = https.createServer(
          {
            key: fs.readFileSync('test/fixtures/server-key.pem'),
            cert: fs.readFileSync('test/fixtures/server-cert.pem'),
          },
          async (request, response) => {
            if (request.url?.includes('?delay')) {
              await new Promise(resolve => setTimeout(resolve, 50));
            }
            if (request.url?.includes('/send-body')) {
              // Write some response body with a delay, such that a Node.js http
              // client will receive a 'data' event in a separate tick from the
              // 'end' event.
              response.write('x'.repeat(100) + '\n');
              await new Promise(resolve => setTimeout(resolve, 10));
            }
            if (request.url?.includes('/ignored')) {
              tracer.startSpan('some-span').end();
            }
            const status = request.url?.match(/\/status\/(\d+)/);
            if (status) {
              response.statusCode = Number(status[1]);
            }
            response.end('Test Server Response');
          }
        );

        server.listen(serverPort);
      });

      after(() => {
        server.close();
        instrumentation.disable();
      });

      it('should generate valid spans (client side and server side)', async () => {
        const result = await httpsRequest.get(
          `${protocol}://${hostname}:${serverPort}${pathname}`,
          {
            headers: {
              'x-forwarded-for': '<client>, <proxy1>, <proxy2>',
              'user-agent': 'chrome',
            },
          }
        );
        const spans = memoryExporter.getFinishedSpans();
        const [incomingSpan, outgoingSpan] = spans;
        const validations = {
          hostname,
          httpStatusCode: result.statusCode!,
          httpMethod: result.method!,
          pathname,
          resHeaders: result.resHeaders,
          reqHeaders: result.reqHeaders,
          component: 'https',
        };

        assert.strictEqual(spans.length, 2);
        assert.strictEqual(
          incomingSpan.attributes[ATTR_CLIENT_ADDRESS],
          '<client>'
        );
        assert.strictEqual(
          incomingSpan.attributes[ATTR_SERVER_PORT],
          serverPort
        );
        assert.strictEqual(
          outgoingSpan.attributes[ATTR_SERVER_PORT],
          serverPort
        );

        [
          { span: incomingSpan, kind: SpanKind.SERVER },
          { span: outgoingSpan, kind: SpanKind.CLIENT },
        ].forEach(({ span, kind }) => {
          assert.strictEqual(
            span.attributes[ATTR_NETWORK_PROTOCOL_VERSION],
            '1.1'
          );
          assertSpan(span, kind, validations);
        });
      });

      const httpErrorCodes = [400, 401, 403, 404, 429, 501, 503, 504, 500, 505];

      for (const httpErrorCode of httpErrorCodes) {
        it(`should create client span for req responding with http error ${httpErrorCode}`, async () => {
          const isReset = memoryExporter.getFinishedSpans().length === 0;
          assert.ok(isReset);

          const result = await httpsRequest.get(
            `${protocol}://${hostname}:${serverPort}/status/${httpErrorCode}`
          );
          const spans = memoryExporter.getFinishedSpans();
          const reqSpan = spans[1];

          assert.strictEqual(spans.length, 2);
          const validations = {
            hostname,
            httpStatusCode: result.statusCode!,
            httpMethod: 'GET',
            pathname: `/status/${httpErrorCode}`,
            resHeaders: result.resHeaders,
            reqHeaders: result.reqHeaders,
            component: 'https',
          };

          assertSpan(reqSpan, SpanKind.CLIENT, validations);
        });
      }

      it('should create a child span for GET requests', async () => {
        const name = 'TestRootSpan';
        const span = tracer.startSpan(name);
        return context.with(trace.setSpan(context.active(), span), async () => {
          const result = await httpsRequest.get(
            `${protocol}://${hostname}:${serverPort}/`
          );
          span.end();
          const spans = memoryExporter.getFinishedSpans();
          const [_serverSpan, reqSpan, localSpan] = spans;
          const validations = {
            hostname,
            httpStatusCode: result.statusCode!,
            httpMethod: 'GET',
            pathname: '/',
            resHeaders: result.resHeaders,
            reqHeaders: result.reqHeaders,
            component: 'https',
          };

          assert.ok(localSpan.name.indexOf('TestRootSpan') >= 0);
          assert.strictEqual(spans.length, 3);
          assert.strictEqual(reqSpan.name, 'GET');
          assert.strictEqual(
            localSpan.spanContext().traceId,
            reqSpan.spanContext().traceId
          );
          assertSpan(reqSpan, SpanKind.CLIENT, validations);
          assert.notStrictEqual(
            localSpan.spanContext().spanId,
            reqSpan.spanContext().spanId
          );
        });
      });

      it('should create multiple child spans for GET requests', async () => {
        const name = 'TestRootSpan';
        const span = tracer.startSpan(name);
        await context.with(trace.setSpan(context.active(), span), async () => {
          for (let i = 0; i < 5; i++) {
            await httpsRequest.get(`${protocol}://${hostname}:${serverPort}/`);
            const spans = memoryExporter.getFinishedSpans();
            assert.strictEqual(spans[spans.length - 1].name, 'GET');
            assert.strictEqual(
              span.spanContext().traceId,
              spans[spans.length - 1].spanContext().traceId
            );
          }
          span.end();
          const spans = memoryExporter.getFinishedSpans();
          // 5 child server spans + 5 child client spans + 1 span (root)
          assert.strictEqual(spans.length, 11);
        });
      });

      it('should trace requests when ignore hook returns false', async () => {
        const testValue = 'ignored-string';

        await Promise.all([
          httpsRequest.get(`${protocol}://${hostname}:${serverPort}`, {
            headers: {
              'user-agent': testValue,
            },
          }),
        ]);
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 0);
      });

      const weirdHttpGetArgs: [unknown, string, number][] = [
        // Some of these will attempt a request to localhost:80.  This will be
        // flaky if the local computer *has an HTTP server listening there*.
        [{}, 'ECONNREFUSED', 1],
        [true, 'ECONNREFUSED', 1],
        [1, 'ECONNREFUSED', 1],
        [false, 'ECONNREFUSED', 1],
        [0, 'ECONNREFUSED', 1],
        [new Date(), 'ECONNREFUSED', 1],
        ['', 'ERR_INVALID_URL', 0],
        [`${protocol}://instrumentation.test:string-as-port/`, 'ERR_INVALID_URL', 0],
        [{ protocol: 'telnet' }, 'ERR_INVALID_PROTOCOL', 0],
      ];
      for (const [arg, errCode, numSpans] of weirdHttpGetArgs) {
        const testName = `should handle weird arg to ${protocol}.get: ${JSON.stringify(arg)}`;
        it(testName, async () => {
          let err;
          try {
            // This will attempt a request to localhost:80.  This will be flaky if
            // the local computer *has an HTTP server there*.
            await httpsRequest.get(arg as any);
          } catch (getErr) {
            err = getErr;
          }
          assert.equal(err.code, errCode);
          const spans = memoryExporter.getFinishedSpans();
          assert.strictEqual(spans.length, numSpans);
        });
      }

      it('should have 1 ended span when response.end throw an exception', async () => {
        const promiseRequest = new Promise((resolve, reject) => {
          const req = https.request(
            `${protocol}://${hostname}:${serverPort}/`,
            (resp: http.IncomingMessage) => {
              let data = '';
              resp.on('data', chunk => {
                data += chunk;
              });
              resp.on('end', () => {
                reject(new Error(data));
              });
            }
          );
          return req.end();
        });

        try {
          await promiseRequest;
          assert.fail();
        } catch (error) {
          const spans = memoryExporter.getFinishedSpans();
          assert.strictEqual(spans.length, 2);
        }
      });

      it('should have 2 ended spans when provided "options" are an object without a constructor', async () => {
        // Related issue: https://github.com/open-telemetry/opentelemetry-js/issues/2008
        const options = Object.create(null);
        options.hostname = hostname;
        options.port = serverPort;
        options.path = pathname;
        options.method = 'GET';

        const promiseRequest = new Promise((resolve, _reject) => {
          const req = https.request(options, (resp: http.IncomingMessage) => {
            resp.on('data', () => {});
            resp.on('end', () => {
              resolve({});
            });
          });
          return req.end();
        });

        await promiseRequest;
        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 2);
      });

      it('should have 1 ended span when response.end throw an exception', async () => {
        const promiseRequest = new Promise((_resolve, reject) => {
          const req = https.request(
            `${protocol}://${hostname}:${serverPort}/`,
            (resp: http.IncomingMessage) => {
              let data = '';
              resp.on('data', chunk => {
                data += chunk;
              });
              resp.on('end', () => {
                reject(new Error(data));
              });
            }
          );
          return req.end();
        });

        try {
          await promiseRequest;
          assert.fail();
        } catch (error) {
          const spans = memoryExporter.getFinishedSpans();
          assert.strictEqual(spans.length, 2);
        }
      });

      it('should have ended client span when request is aborted', async () => {
        // `?delay` above delays 50ms before responding. Below we timeout and
        // destroy the client request before then (in ~10ms).
        const url = `${protocol}://${hostname}:${serverPort}/?delay`;

        const promiseRequest = new Promise((resolve, reject) => {
          const req = https.request(
            url,
            (resp: http.IncomingMessage) => {
              let data = '';
              resp.on('data', chunk => {
                data += chunk;
              });
              resp.on('end', () => {
                resolve(data);
              });
            }
          );
          req.setTimeout(10, () => {
            req.destroy();
          });
          // Instrumentation should not swallow error event.
          assert.strictEqual(req.listeners('error').length, 0);
          req.on('error', err => {
            reject(err);
          });
          return req.end();
        });

        await assert.rejects(promiseRequest, /Error: socket hang up/);
        const spans = memoryExporter.getFinishedSpans()
          .filter(span => span.kind === SpanKind.CLIENT);
        assert.strictEqual(spans.length, 1);
        assert.strictEqual(spans[0].status.code, SpanStatusCode.ERROR);
        assert.ok(Object.keys(spans[0].attributes).length >= 5);
      });

      it('should have 1 ended span when request is aborted after receiving response', async () => {
        const url = `${protocol}://${hostname}:${serverPort}/send-body?delay`;

        const promiseRequest = new Promise((resolve, reject) => {
          const req = https.request(
            url,
            (resp: http.IncomingMessage) => {
              let data = '';
              resp.on('data', chunk => {
                req.destroy(Error('request destroyed'));
                data += chunk;
              });
              resp.on('end', () => {
                resolve(data);
              });
            }
          );
          // Instrumentation should not swallow error event.
          assert.strictEqual(req.listeners('error').length, 0);
          req.on('error', err => {
            reject(err);
          });

          return req.end();
        });

        await assert.rejects(promiseRequest, /Error: request destroyed/);
        const spans = memoryExporter.getFinishedSpans();
        const [span] = spans;
        assert.strictEqual(spans.length, 1);
        assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
        assert.ok(Object.keys(span.attributes).length > 7);
      });

      it("should have 1 ended span when response is listened by using req.on('response')", done => {
        const req = https.request(
          `${protocol}://${hostname}:${serverPort}/status/404`
        );
        req.on('response', response => {
          response.on('data', () => {});
          response.on('end', () => {
            const spans = memoryExporter.getFinishedSpans();
            const [_serverSpan, span] = spans;
            assert.strictEqual(spans.length, 2);
            assert.ok(Object.keys(span.attributes).length > 6);
            assert.strictEqual(
              span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE],
              404
            );
            assert.strictEqual(span.status.code, SpanStatusCode.ERROR);
            done();
          });
        });
        req.end();
      });

      it('should keep username and password in the request', async () => {
        await httpsRequest.get(
          `${protocol}://username:password@${hostname}:${serverPort}/login`
        );
      });

      it('should keep query in the request', async () => {
        await httpsRequest.get(
          `${protocol}://${hostname}:${serverPort}/withQuery?foo=bar`
        );
      });
    });

  });
});
