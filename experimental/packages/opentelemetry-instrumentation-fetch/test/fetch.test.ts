/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as api from '@opentelemetry/api';
import {
  isWrapped,
  registerInstrumentations,
} from '@opentelemetry/instrumentation';

import {
  B3Propagator,
  B3InjectEncoding,
  X_B3_TRACE_ID,
  X_B3_SPAN_ID,
  X_B3_SAMPLED,
} from '@opentelemetry/propagator-b3';
import { ZoneContextManager } from '@opentelemetry/context-zone';
import * as tracing from '@opentelemetry/sdk-trace';
import { PerformanceTimingNames as PTN } from '@opentelemetry/web-common';
import { TracerProvider } from '@opentelemetry/sdk-trace';
import * as assert from 'assert';
import * as sinon from 'sinon';
import type {
  FetchCustomAttributeFunction,
  FetchInstrumentationConfig,
} from '../src';
import { FetchInstrumentation } from '../src';
import { ATTR_HTTP_REQUEST_BODY_SIZE } from '../src/semconv';
import {
  ATTR_ERROR_TYPE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_RESPONSE_STATUS_CODE,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_URL_FULL,
} from '@opentelemetry/semantic-conventions';

import * as msw from 'msw';
import { setupWorker } from 'msw/browser';

// This should match the unexported constant with the same name in fetch.ts
const OBSERVER_WAIT_TIME_MS = 300;

class DummySpanExporter implements tracing.SpanExporter {
  readonly exported: tracing.ReadableSpan[][] = [];

  export(spans: tracing.ReadableSpan[]) {
    this.exported.push(spans);
  }

  shutdown() {
    return Promise.resolve();
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }
}

const worker = setupWorker();

function testForCorrectEvents(
  events: tracing.TimedEvent[],
  eventNames: string[]
) {
  for (let i = 0; i < events.length; i++) {
    assert.strictEqual(
      events[i].name,
      eventNames[i],
      `event ${eventNames[i]} is not defined`
    );
  }
}

const ORIGIN = location.origin; // "http://localhost:9876"
const ORIGIN_URL = new URL(ORIGIN);

interface Resolvers<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: any) => void;
}

// Use Promise.withResolvers when we can
function withResolvers<T>(): Resolvers<T> {
  let resolve: (value: T) => void;
  let reject: (reason: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return {
    promise,
    resolve: resolve!,
    reject: reject!,
  };
}

function waitFor(timeout: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, timeout);
  });
}

describe('fetch', () => {
  const originalFetch = globalThis.fetch;
  let workerStarted = false;

  before(async () => {
    await worker.start({
      onUnhandledRequest: 'error',
      quiet: true,
    });

    // `worker.start()` only waits for the service worker to reply with
    // `MOCKING_ENABLED`; it does not guarantee that request interception is
    // actually live. In Chrome the freshly activated worker controls the page
    // (`navigator.serviceWorker.controller` is set), but its `fetch` handler
    // is not yet wired into the request path, so the very first request
    // bypasses the worker and hits the real (karma) server. Prime the worker
    // with throwaway requests against a dedicated handler until one is
    // actually intercepted, so the real tests reliably hit their mocks.
    const primeUrl = `${ORIGIN}/__otel_msw_prime__`;
    worker.use(msw.http.get(primeUrl, () => new msw.HttpResponse('primed')));
    for (let i = 0; i < 20; i++) {
      const response = await fetch(primeUrl, { cache: 'no-store' });
      if (response.ok && (await response.text()) === 'primed') {
        break;
      }
      await waitFor(10);
    }
    worker.resetHandlers();
  });

  after(() => {
    worker.stop();
  });

  const startWorker = async (
    ...handlers: msw.RequestHandler[]
  ): Promise<void> => {
    worker.use(...handlers);
    workerStarted = true;
  };

  let pendingObservers = 0;
  let waitForPerformanceObservers = async () => {};

  beforeEach(() => {
    if (PerformanceObserver) {
      assert.strictEqual(
        pendingObservers,
        0,
        'Did a previous test leak a PerformanceObserver?'
      );

      let resolvers: Resolvers<void> | undefined;

      const _observe = PerformanceObserver.prototype.observe;
      const _disconnect = PerformanceObserver.prototype.disconnect;

      sinon.stub(PerformanceObserver.prototype, 'observe').callsFake(function (
        this: PerformanceObserver,
        ...args
      ) {
        _observe.call(this, ...args);
        pendingObservers++;

        if (!resolvers) {
          resolvers = withResolvers();
        }
      });

      sinon
        .stub(PerformanceObserver.prototype, 'disconnect')
        .callsFake(function (this: PerformanceObserver, ...args) {
          _disconnect.call(this, ...args);
          pendingObservers--;

          if (pendingObservers === 0) {
            resolvers?.resolve();
            resolvers = undefined;
          }
        });

      waitForPerformanceObservers = async (): Promise<void> => {
        while (resolvers) {
          await resolvers.promise;
        }
      };
    }
  });

  afterEach(() => {
    try {
      if (workerStarted) {
        worker.resetHandlers();
        workerStarted = false;
      }

      const _pendingObservers = pendingObservers;

      pendingObservers = 0;
      waitForPerformanceObservers = async () => {};

      assert.strictEqual(
        _pendingObservers,
        0,
        `Test leaked ${_pendingObservers} \`PerformanceObserver\`(s)!`
      );
    } finally {
      sinon.restore();
      globalThis.fetch = originalFetch;
    }
  });

  describe('enabling/disabling', () => {
    // const originalFetch = globalThis.fetch;
    let fetchInstrumentation: FetchInstrumentation | undefined;

    afterEach(() => {
      fetchInstrumentation?.disable();
      fetchInstrumentation = undefined;
      // globalThis.fetch = originalFetch;
    });

    it('should wrap global fetch when instantiated', () => {
      assert.ok(!isWrapped(window.fetch));
      fetchInstrumentation = new FetchInstrumentation();
      assert.ok(isWrapped(window.fetch));
    });

    it('should not wrap global fetch when instantiated with `enabled: false`', () => {
      assert.ok(!isWrapped(window.fetch));
      fetchInstrumentation = new FetchInstrumentation({ enabled: false });
      assert.ok(!isWrapped(window.fetch));
      assert.strictEqual(fetchInstrumentation.isEnabled(), false);
      fetchInstrumentation.enable();
      assert.ok(isWrapped(window.fetch));
      assert.strictEqual(fetchInstrumentation.isEnabled(), true);
    });

    it('should not unwrap global fetch when disabled', () => {
      fetchInstrumentation = new FetchInstrumentation();
      assert.ok(isWrapped(window.fetch));
      fetchInstrumentation.disable();
      assert.ok(isWrapped(window.fetch));
      assert.strictEqual(fetchInstrumentation.isEnabled(), false);

      // Avoids ERROR in the logs when calling `disable()` again during cleanup
      fetchInstrumentation = undefined;
    });

    it('should re-enable without wrapping fetch twice', () => {
      fetchInstrumentation = new FetchInstrumentation();
      fetchInstrumentation.disable();
      fetchInstrumentation.enable();
      assert.strictEqual(fetchInstrumentation.isEnabled(), true);
      assert.ok(isWrapped(window.fetch));
      assert.ok(
        !isWrapped(window.fetch.__original),
        'fetch must not be double-wrapped'
      );
    });

    describe('when the fetch property cannot be wrapped', () => {
      // Simulate the production failure mode (third-party scripts locking
      // `globalThis.fetch` via `Object.defineProperty` with `writable: false,
      // configurable: false`) by stubbing `_wrap` to throw the same TypeError
      // the browser would throw. We stub the method rather than actually
      // locking the property because a non-configurable slot is irreversible
      // within a realm, and the outer `afterEach` restores `globalThis.fetch`
      // via assignment, which would itself throw.
      const wrapError = new TypeError(
        "Cannot assign to read only property 'fetch' of object '[object Window]'"
      );

      beforeEach(() => {
        // Construct with `enabled: false` so the stub is in place before
        // `enable()` runs — `_wrap` is an instance-level field inherited
        // from `InstrumentationBase`, not a prototype method.
        fetchInstrumentation = new FetchInstrumentation({ enabled: false });
        // @ts-expect-error access internal property for testing
        sinon.stub(fetchInstrumentation, '_wrap').throws(wrapError);
      });

      it('should not throw when _wrap fails', () => {
        assert.doesNotThrow(() => fetchInstrumentation!.enable());
      });

      it('should leave fetch unwrapped when _wrap fails', () => {
        fetchInstrumentation!.enable();
        assert.ok(!isWrapped(globalThis.fetch));
      });

      it('should allow enable() to be retried after _wrap fails', () => {
        fetchInstrumentation!.enable();
        assert.doesNotThrow(() => fetchInstrumentation!.enable());
      });

      it('should report isEnabled() false when _wrap fails', () => {
        fetchInstrumentation!.enable();
        assert.strictEqual(fetchInstrumentation!.isEnabled(), false);
      });
    });

    describe('when the fetch property is missing', () => {
      // `shimmer.wrap` returns undefined instead of throwing when the target
      // is absent or not a function, so this is a distinct failure path.
      let fetchStub: sinon.SinonStub;

      beforeEach(() => {
        fetchInstrumentation = new FetchInstrumentation({ enabled: false });
        fetchStub = sinon.stub(globalThis, 'fetch').value(undefined);
      });

      it('should report isEnabled() false and assign nothing to fetch', () => {
        fetchInstrumentation!.enable();
        assert.strictEqual(fetchInstrumentation!.isEnabled(), false);
        assert.strictEqual(globalThis.fetch, undefined);
      });

      it('should wrap fetch when enable() is retried after fetch appears', () => {
        fetchInstrumentation!.enable();
        fetchStub.restore();
        fetchInstrumentation!.enable();
        assert.strictEqual(fetchInstrumentation!.isEnabled(), true);
        assert.ok(isWrapped(globalThis.fetch));
      });

      it('should warn that the instrumentation will not be enabled', () => {
        const diagLogger = new api.DiagConsoleLogger();
        const spyWarn = sinon.stub(diagLogger, 'warn');
        api.diag.setLogger(diagLogger, api.DiagLogLevel.ALL);
        try {
          fetchInstrumentation!.enable();
          sinon.assert.calledOnceWithMatch(
            spyWarn,
            sinon.match.string,
            sinon.match(/missing or not a function/)
          );
        } finally {
          api.diag.disable();
        }
      });
    });

    it('should return a Promise<Response> compatible with WebAssembly.compileStreaming', async () => {
      // Some web APIs do brand checks to ensure they are working with native objects.
      // compileStreaming checks that the argument is a native Response, and will throw if it isn't.

      // Minimal valid WASM binary: magic number + version only.
      const wasmBytes = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      ]);

      await startWorker(
        msw.http.get('/test.wasm', () => {
          return new msw.HttpResponse(wasmBytes, {
            headers: { 'Content-Type': 'application/wasm' },
          });
        })
      );

      fetchInstrumentation = new FetchInstrumentation();
      assert.ok(isWrapped(window.fetch));

      // WebAssembly.compileStreaming requires a native Response from fetch.
      const module = await WebAssembly.compileStreaming(
        fetch(`${ORIGIN}/test.wasm`)
      );
      assert.ok(module instanceof WebAssembly.Module);

      await waitFor(OBSERVER_WAIT_TIME_MS + 50);
    });
  });

  describe('instrumentation', () => {
    let exportedSpans: tracing.ReadableSpan[] = [];

    const trace = async (
      callback: () => Promise<void>,
      config: FetchInstrumentationConfig = {},
      expectExport = true
    ): Promise<api.Span> => {
      try {
        const contextManager = new ZoneContextManager().enable();
        api.context.setGlobalContextManager(contextManager);

        const fetchInstrumentation: FetchInstrumentation =
          new FetchInstrumentation(config);
        const dummySpanExporter = new DummySpanExporter();
        const webTracerProviderWithZone = new TracerProvider({
          spanProcessors: [
            new tracing.SimpleSpanProcessor({ exporter: dummySpanExporter }),
          ],
        });
        registerInstrumentations({
          tracerProvider: webTracerProviderWithZone,
          instrumentations: [fetchInstrumentation],
        });
        const webTracerWithZone =
          webTracerProviderWithZone.getTracer('fetch-test');

        const rootSpan = webTracerWithZone.startSpan('root');
        await api.context.with(
          api.trace.setSpan(api.context.active(), rootSpan),
          callback
        );

        await waitForPerformanceObservers();

        if (expectExport) {
          // This isn't intended to be an invariant, but in the current setup we
          // don't expect multiple exports, it's easier to assert and unwrap the
          // array of arrays here, than have every single test deal with that
          // downstream.
          assert.strictEqual(dummySpanExporter.exported.length, 1);
          exportedSpans = dummySpanExporter.exported[0];
        } else {
          assert.strictEqual(dummySpanExporter.exported.length, 0);
        }

        return rootSpan;
      } finally {
        api.context.disable();
      }
    };

    afterEach(() => {
      exportedSpans = [];
    });

    const assertPropagationHeaders = async (
      response: Response
    ): Promise<Record<string, string>> => {
      const { request } = await response.json();

      const span: tracing.ReadableSpan = exportedSpans[0];

      assert.strictEqual(
        request.headers[X_B3_TRACE_ID],
        span.spanContext().traceId,
        `trace header '${X_B3_TRACE_ID}' not set`
      );
      assert.strictEqual(
        request.headers[X_B3_SPAN_ID],
        span.spanContext().spanId,
        `trace header '${X_B3_SPAN_ID}' not set`
      );
      assert.strictEqual(
        request.headers[X_B3_SAMPLED],
        String(span.spanContext().traceFlags),
        `trace header '${X_B3_SAMPLED}' not set`
      );

      return request.headers;
    };

    const assertNoPropagationHeaders = async (
      response: Response
    ): Promise<Record<string, string>> => {
      const { request } = await response.json();

      assert.ok(
        !(X_B3_TRACE_ID in request.headers),
        `trace header '${X_B3_TRACE_ID}' should not be set`
      );
      assert.ok(
        !(X_B3_SPAN_ID in request.headers),
        `trace header '${X_B3_SPAN_ID}' should not be set`
      );
      assert.ok(
        !(X_B3_SAMPLED in request.headers),
        `trace header '${X_B3_SAMPLED}' should not be set`
      );

      return request.headers;
    };

    describe('same origin requests', () => {
      const tracedFetch = async ({
        handlers = [
          msw.http.get('/api/status.json', () => {
            return msw.HttpResponse.json({ ok: true });
          }),
          msw.http.get('/api/echo-headers.json', ({ request }) => {
            return msw.HttpResponse.json({
              request: {
                headers: Object.fromEntries(request.headers),
              },
            });
          }),
          msw.http.get('/no-such-path', () => {
            return new msw.HttpResponse(null, { status: 404 });
          }),
          msw.http.get('/boom', () => {
            return new msw.HttpResponse(null, { status: 500 });
          }),
          msw.http.get('/null-body-204', () => {
            return new msw.HttpResponse(null, { status: 204 });
          }),
          msw.http.get('/null-body-205', () => {
            return new msw.HttpResponse(null, { status: 205 });
          }),
          msw.http.get('/null-body-304', () => {
            return new msw.HttpResponse(null, { status: 304 });
          }),
        ],
        callback = () => fetch('/api/status.json'),
        config = {},
      }: {
        handlers?: msw.RequestHandler[];
        callback?: () => Promise<Response>;
        config?: FetchInstrumentationConfig;
      } = {}): Promise<{ rootSpan: api.Span; response: Response }> => {
        let response: Response | undefined;

        await startWorker(...handlers);

        const rootSpan = await trace(async () => {
          response = await callback();
        }, config);

        assert.ok(response instanceof Response);
        assert.strictEqual(exportedSpans.length, 1);

        return { rootSpan, response };
      };

      describe('null-bodied response', () => {
        // https://chromium.googlesource.com/chromium/src/+/ac85ca2a9cb8c76a37f9d7a6c611c24114f1f05d/third_party/WebKit/Source/core/fetch/Response.cpp#106
        it('204 (No Content) will correctly end the span', async () => {
          await tracedFetch({
            callback: () => fetch('/null-body-204'),
          });
          assert.strictEqual(exportedSpans.length, 1);
          assert.strictEqual(
            exportedSpans[0].attributes[ATTR_HTTP_RESPONSE_STATUS_CODE],
            204
          );
        });
        it('205 (Reset Content) will correctly end the span', async () => {
          await tracedFetch({
            callback: () => fetch('/null-body-205'),
          });
          assert.strictEqual(exportedSpans.length, 1);
          assert.strictEqual(
            exportedSpans[0].attributes[ATTR_HTTP_RESPONSE_STATUS_CODE],
            205
          );
        });
        it('304 (Not Modified) will correctly end the span', async () => {
          await tracedFetch({
            callback: () => fetch('/null-body-304'),
          });
          assert.strictEqual(exportedSpans.length, 1);
          assert.strictEqual(
            exportedSpans[0].attributes[ATTR_HTTP_RESPONSE_STATUS_CODE],
            304
          );
        });
      });

      describe('simple request', () => {
        let rootSpan: api.Span | undefined;

        beforeEach(async () => {
          const result = await tracedFetch();
          rootSpan = result.rootSpan;
        });

        afterEach(() => {
          rootSpan = undefined;
        });

        it('should create a span with correct root span', () => {
          assert.strictEqual(
            exportedSpans.length,
            1,
            'creates a single span for the fetch() request'
          );

          const span: tracing.ReadableSpan = exportedSpans[0];

          assert.strictEqual(
            span.parentSpanContext?.spanId,
            rootSpan!.spanContext().spanId,
            'parent span is not root span'
          );
        });

        it('span should have correct name', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(span.name, 'GET', 'span has wrong name');
        });

        it('span should have correct kind', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(
            span.kind,
            api.SpanKind.CLIENT,
            'span has wrong kind'
          );
        });

        it('span should have correct attributes', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          const attributes = span.attributes;
          const keys = Object.keys(attributes);

          assert.strictEqual(attributes[ATTR_HTTP_REQUEST_METHOD], 'GET');
          assert.strictEqual(
            attributes[ATTR_URL_FULL],
            `${ORIGIN}/api/status.json`
          );
          assert.strictEqual(attributes[ATTR_HTTP_RESPONSE_STATUS_CODE], 200);
          assert.strictEqual(
            attributes[ATTR_SERVER_ADDRESS],
            ORIGIN_URL.hostname
          );
          assert.strictEqual(
            attributes[ATTR_SERVER_PORT],
            Number(ORIGIN_URL.port)
          );

          assert.strictEqual(keys.length, 5, 'number of attributes is wrong');
        });

        it('span should have correct events', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          const events = span.events;
          assert.strictEqual(events.length, 8, 'number of events is wrong');
          testForCorrectEvents(events, [
            PTN.FETCH_START,
            PTN.DOMAIN_LOOKUP_START,
            PTN.DOMAIN_LOOKUP_END,
            PTN.CONNECT_START,
            PTN.CONNECT_END,
            PTN.REQUEST_START,
            PTN.RESPONSE_START,
            PTN.RESPONSE_END,
          ]);
        });
      });

      describe('request to a signed URL', () => {
        const SIGNED_QUERY =
          'X-Amz-Credential=AKIAEXAMPLE&X-Amz-Security-Token=aws-token-value' +
          '&X-Amz-Signature=aws-v4-signature-value&AWSAccessKeyId=AKIAOLDEXAMPLE' +
          '&Signature=aws-v2-signature-value&sig=azure-sas-signature-value' +
          '&X-Goog-Signature=gcs-signature-value&keep=1';

        const signedFetch = (config: FetchInstrumentationConfig = {}) =>
          tracedFetch({
            handlers: [
              msw.http.get('/api/signed-file.json', () => {
                return msw.HttpResponse.json({ ok: true });
              }),
            ],
            callback: () => fetch(`/api/signed-file.json?${SIGNED_QUERY}`),
            config,
          });

        it('should redact the default sensitive query values in url.full', async () => {
          await signedFetch();

          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(
            span.attributes[ATTR_URL_FULL],
            `${ORIGIN}/api/signed-file.json?X-Amz-Credential=REDACTED` +
              '&X-Amz-Security-Token=REDACTED&X-Amz-Signature=REDACTED' +
              '&AWSAccessKeyId=REDACTED&Signature=REDACTED&sig=REDACTED' +
              '&X-Goog-Signature=REDACTED&keep=1'
          );
        });
      });

      describe('request to a URL with credentials', () => {
        it('should redact the credentials in url.full', async () => {
          // fetch() rejects a URL that includes credentials, but the span is
          // created before that and still gets exported.
          await trace(async () => {
            await fetch(
              `${ORIGIN_URL.protocol}//user:pass@${ORIGIN_URL.host}/api/status.json`
            ).catch(() => {});
          });

          assert.strictEqual(exportedSpans.length, 1);
          assert.strictEqual(
            exportedSpans[0].attributes[ATTR_URL_FULL],
            `${ORIGIN_URL.protocol}//REDACTED:REDACTED@${ORIGIN_URL.host}/api/status.json`
          );
        });
      });

      describe('request to a signed URL', () => {
        const SIGNED_QUERY =
          'X-Amz-Credential=AKIAEXAMPLE&X-Amz-Security-Token=aws-token-value' +
          '&X-Amz-Signature=aws-v4-signature-value&AWSAccessKeyId=AKIAOLDEXAMPLE' +
          '&Signature=aws-v2-signature-value&sig=azure-sas-signature-value' +
          '&X-Goog-Signature=gcs-signature-value&keep=1';

        const signedFetch = (config: FetchInstrumentationConfig = {}) =>
          tracedFetch({
            handlers: [
              msw.http.get('/api/signed-file.json', () => {
                return msw.HttpResponse.json({ ok: true });
              }),
            ],
            callback: () => fetch(`/api/signed-file.json?${SIGNED_QUERY}`),
            config,
          });

        it('should redact the default sensitive query values in url.full', async () => {
          await signedFetch();

          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(
            span.attributes[ATTR_URL_FULL],
            `${ORIGIN}/api/signed-file.json?X-Amz-Credential=REDACTED` +
              '&X-Amz-Security-Token=REDACTED&X-Amz-Signature=REDACTED' +
              '&AWSAccessKeyId=REDACTED&Signature=REDACTED&sig=REDACTED' +
              '&X-Goog-Signature=REDACTED&keep=1'
          );
        });
      });

      describe('request to a URL with credentials', () => {
        it('should redact the credentials in url.full', async () => {
          // fetch() rejects a URL that includes credentials, but the span is
          // created before that and still gets exported.
          await trace(async () => {
            await fetch(
              `${ORIGIN_URL.protocol}//user:pass@${ORIGIN_URL.host}/api/status.json`
            ).catch(() => {});
          });

          assert.strictEqual(exportedSpans.length, 1);
          assert.strictEqual(
            exportedSpans[0].attributes[ATTR_URL_FULL],
            `${ORIGIN_URL.protocol}//REDACTED:REDACTED@${ORIGIN_URL.host}/api/status.json`
          );
        });
      });

      describe('404 request', () => {
        beforeEach(async () => {
          await tracedFetch({
            callback: () => fetch('/no-such-path'),
            config: {},
          });
        });

        it('span should have correct attributes (stable semconv)', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          const attributes = span.attributes;

          assert.strictEqual(
            attributes[ATTR_URL_FULL],
            `${ORIGIN}/no-such-path`
          );
          assert.strictEqual(attributes[ATTR_HTTP_RESPONSE_STATUS_CODE], 404);
          assert.strictEqual(attributes[ATTR_ERROR_TYPE], '404');

          const keys = Object.keys(attributes);
          assert.strictEqual(keys.length, 6);
        });
      });

      describe('500 request', () => {
        beforeEach(async () => {
          await tracedFetch({
            callback: () => fetch('/boom'),
            config: {},
          });
        });

        it('span should have correct attributes (stable semconv)', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          const attributes = span.attributes;

          assert.strictEqual(attributes[ATTR_URL_FULL], `${ORIGIN}/boom`);
          assert.strictEqual(attributes[ATTR_HTTP_RESPONSE_STATUS_CODE], 500);
          assert.strictEqual(attributes[ATTR_ERROR_TYPE], '500');

          const keys = Object.keys(attributes);
          assert.strictEqual(keys.length, 6);
        });
      });

      describe('QUERY method', () => {
        beforeEach(async () => {
          await tracedFetch({
            callback: () => fetch('/api/status.json', { method: 'QUERY' }),
            config: {},
          });
        });

        it('http.request.method attr should use QUERY', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(
            span.attributes[ATTR_HTTP_REQUEST_METHOD],
            'QUERY'
          );
        });
      });

      describe('trace propagation headers', () => {
        describe('with global propagator', () => {
          before(() => {
            api.propagation.setGlobalPropagator(
              new B3Propagator({
                injectEncoding: B3InjectEncoding.MULTI_HEADER,
              })
            );
          });

          after(() => {
            api.propagation.disable();
          });

          it('should set trace propagation headers', async () => {
            const { response } = await tracedFetch({
              callback: () => fetch('/api/echo-headers.json'),
            });

            await assertPropagationHeaders(response);
          });

          it('should set trace propagation headers with a request object', async () => {
            const { response } = await tracedFetch({
              callback: () => fetch(new Request('/api/echo-headers.json')),
            });

            await assertPropagationHeaders(response);
          });

          it('should keep custom headers with a request object and a headers object', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch(
                  new Request('/api/echo-headers.json', {
                    headers: new Headers({ foo: 'bar' }),
                  })
                ),
            });

            const headers = await assertPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
          });

          it('should keep custom headers from init overrides when first arg is a Request object', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch(new Request('/api/echo-headers.json'), {
                  headers: { foo: 'bar' },
                }),
            });

            const headers = await assertPropagationHeaders(response);

            assert.strictEqual(
              headers['foo'],
              'bar',
              'headers from init overrides should be preserved when first arg is a Request'
            );
          });

          it('should keep custom headers from init overrides with typed Headers when first arg is a Request object', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch(new Request('/api/echo-headers.json'), {
                  headers: new Headers({ foo: 'bar' }),
                }),
            });

            const headers = await assertPropagationHeaders(response);

            assert.strictEqual(
              headers['foo'],
              'bar',
              'typed headers from init overrides should be preserved when first arg is a Request'
            );
          });

          it('should merge headers from Request and init overrides with init taking precedence', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch(
                  new Request('/api/echo-headers.json', {
                    headers: {
                      'x-from-request': 'request-value',
                      shared: 'from-request',
                    },
                  }),
                  {
                    headers: {
                      'x-from-init': 'init-value',
                      shared: 'from-init',
                    },
                  }
                ),
            });

            const headers = await assertPropagationHeaders(response);

            assert.strictEqual(
              headers['x-from-init'],
              'init-value',
              'headers from init overrides should be present'
            );
            assert.strictEqual(
              headers['shared'],
              'from-init',
              'init overrides should take precedence over Request headers'
            );
          });

          it('should keep custom headers with url, untyped request object and typed (Headers) headers object', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch('/api/echo-headers.json', {
                  headers: new Headers({ foo: 'bar' }),
                }),
            });

            const headers = await assertPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
          });

          it('should keep custom headers with url, untyped request object and untyped headers object', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch('/api/echo-headers.json', {
                  headers: { foo: 'bar' },
                }),
            });

            const headers = await assertPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
          });

          it('should keep custom headers with url, untyped request object and typed (Map) headers object', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch('/api/echo-headers.json', {
                  // @ts-expect-error relies on implicit coercion
                  headers: new Map().set('foo', 'bar'),
                }),
            });

            const headers = await assertPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
          });

          it('should keep custom headers with url, untyped request object and tuple array headers', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch('/api/echo-headers.json', {
                  headers: [
                    ['foo', 'bar'],
                    ['content-type', 'application/json'],
                  ],
                }),
            });

            const headers = await assertPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
            assert.strictEqual(headers['content-type'], 'application/json');
          });

          it('should not change an init object that the caller reuses', async () => {
            const init: RequestInit = { headers: { foo: 'bar' } };

            const { response } = await tracedFetch({
              callback: () => fetch('/api/echo-headers.json', init),
            });

            const headers = await assertPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
            assert.deepStrictEqual(init, { headers: { foo: 'bar' } });
          });

          const echoPostHeaders = msw.http.post(
            '/api/echo-headers.json',
            async ({ request }) =>
              msw.HttpResponse.json({
                request: {
                  headers: Object.fromEntries(request.headers),
                  body: await request.text(),
                },
              })
          );

          it('should send non-enumerable properties of a frozen init object', async () => {
            const init: RequestInit = Object.freeze(
              Object.defineProperty({ headers: {} }, 'method', {
                value: 'POST',
              })
            );

            const { response } = await tracedFetch({
              handlers: [echoPostHeaders],
              callback: () => fetch('/api/echo-headers.json', init),
            });

            await assertPropagationHeaders(response);
          });

          it('should inject headers when the init object has a getter-only headers property', async () => {
            const init: RequestInit = {
              get headers() {
                return { foo: 'bar' };
              },
            };

            const { response } = await tracedFetch({
              callback: () => fetch('/api/echo-headers.json', init),
            });

            const headers = await assertPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
          });

          it('should not call getters that fetch ignores', async () => {
            const init: RequestInit & { metadata: unknown } = {
              get metadata() {
                throw new Error('unused');
              },
            };

            const { response } = await tracedFetch({
              callback: () => fetch('/api/echo-headers.json', init),
            });

            await assertPropagationHeaders(response);
          });

          it('should call getters with the init object of the caller as `this`', async () => {
            const inits = new WeakMap<object, RequestInit>();
            const init: RequestInit = {
              method: 'POST',
              get headers() {
                return inits.get(this)?.headers;
              },
              get body() {
                return inits.get(this)?.body;
              },
            };
            inits.set(init, { headers: { foo: 'bar' }, body: 'hello' });

            const { response } = await tracedFetch({
              handlers: [echoPostHeaders],
              callback: () => fetch('/api/echo-headers.json', init),
            });

            const { request } = await response.clone().json();
            const headers = await assertPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
            assert.strictEqual(request.body, 'hello');
          });

          it('should send a property that another fetch wrapper changes through a setter', async () => {
            const methods = new WeakMap<object, string | undefined>();
            const init: RequestInit = {
              get method() {
                return methods.get(this);
              },
              set method(value) {
                methods.set(this, value);
              },
            };
            globalThis.fetch = (input, wrappedInit) => {
              wrappedInit!.method = 'POST';
              return originalFetch(input, wrappedInit);
            };

            const { response } = await tracedFetch({
              handlers: [echoPostHeaders],
              callback: () => fetch('/api/echo-headers.json', init),
            });

            await assertPropagationHeaders(response);
          });

          it('should send properties that a class instance init object inherits', async () => {
            class Init {
              #method = 'POST';
              get method() {
                return this.#method;
              }
            }

            const { response } = await tracedFetch({
              handlers: [echoPostHeaders],
              callback: () => fetch('/api/echo-headers.json', new Init()),
            });

            await assertPropagationHeaders(response);
          });
        });

        describe('without global propagator', () => {
          it('should not set trace propagation headers', async () => {
            const { response } = await tracedFetch({
              callback: () => fetch('/api/echo-headers.json'),
            });

            await assertNoPropagationHeaders(response);
          });

          it('should not set trace propagation headers with a request object', async () => {
            const { response } = await tracedFetch({
              callback: () => fetch(new Request('/api/echo-headers.json')),
            });

            await assertNoPropagationHeaders(response);
          });

          it('should keep custom headers with a request object and a headers object', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch(
                  new Request('/api/echo-headers.json', {
                    headers: new Headers({ foo: 'bar' }),
                  })
                ),
            });

            const headers = await assertNoPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
          });

          it('should keep custom headers with url, untyped request object and typed (Headers) headers object', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch('/api/echo-headers.json', {
                  headers: new Headers({ foo: 'bar' }),
                }),
            });

            const headers = await assertNoPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
          });

          it('should keep custom headers with url, untyped request object and untyped headers object', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch('/api/echo-headers.json', {
                  headers: { foo: 'bar' },
                }),
            });

            const headers = await assertNoPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
          });

          it('should keep custom headers with url, untyped request object and typed (Map) headers object', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch('/api/echo-headers.json', {
                  // @ts-expect-error relies on implicit coercion
                  headers: new Map().set('foo', 'bar'),
                }),
            });

            const headers = await assertNoPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
          });

          it('should keep custom headers with url, untyped request object and tuple array headers', async () => {
            const { response } = await tracedFetch({
              callback: () =>
                fetch('/api/echo-headers.json', {
                  headers: [
                    ['foo', 'bar'],
                    ['content-type', 'application/json'],
                  ],
                }),
            });

            const headers = await assertNoPropagationHeaders(response);

            assert.strictEqual(headers['foo'], 'bar');
            assert.strictEqual(headers['content-type'], 'application/json');
          });
        });
      });

      describe('clearTimingResources', () => {
        let clearResourceTimingsStub: sinon.SinonStub | undefined;

        beforeEach(async () => {
          clearResourceTimingsStub = sinon.stub(
            performance,
            'clearResourceTimings'
          );
        });

        afterEach(() => {
          clearResourceTimingsStub = undefined;
        });

        describe('when `clearResourceTimings` is not set', () => {
          it('should not clear resource timing entries', async () => {
            await tracedFetch();
            assert.strictEqual(clearResourceTimingsStub!.notCalled, true);
          });
        });

        describe('when `clearResourceTimings` is `false`', () => {
          it('should not clear resource timing entries', async () => {
            await tracedFetch({ config: { clearTimingResources: false } });
            assert.strictEqual(clearResourceTimingsStub!.notCalled, true);
          });
        });

        describe('when `clearResourceTimings` is `true`', () => {
          it('should clear resource timing entries', async () => {
            await tracedFetch({ config: { clearTimingResources: true } });
            assert.strictEqual(clearResourceTimingsStub!.calledOnce, true);
          });
        });
      });
    });

    // ServiceWorker request interception occurs before CORS preflight requests
    // are made. If a request is handled by the SW, it won't cause a preflight
    // (at least not on the page – if the SW makes its own "real" request while
    // responding to the fetch event, that request may very well require CORS &
    // preflight, but that would be happening within the SW, not the page.)
    //
    // However, as far as the instrumentation behavior, there aren't much that
    // we need to specifically unit test in relation to CORS and preflights,
    // since preflight requests are completely transparent, the instrumentation
    // code could not detect that it happened, let alone report on its timing:
    // https://github.com/open-telemetry/opentelemetry-js/issues/5122
    //
    // So the purpose of this test module is mostly just to test the configs
    // related to CORS requests.
    describe('cross origin requests', () => {
      const tracedFetch = async ({
        handlers = [
          msw.http.get('http://example.com/api/status.json', () => {
            return msw.HttpResponse.json({ ok: true });
          }),
          msw.http.get(
            'http://example.com/api/echo-headers.json',
            ({ request }) => {
              return msw.HttpResponse.json({
                request: {
                  headers: Object.fromEntries(request.headers),
                },
              });
            }
          ),
        ],
        callback = () =>
          fetch('http://example.com/api/status.json', {
            mode: 'cors',
            headers: { 'x-custom': 'custom value' },
          }),
        config = {},
      }: {
        handlers?: msw.RequestHandler[];
        callback?: () => Promise<Response>;
        config?: FetchInstrumentationConfig;
      } = {}): Promise<{ rootSpan: api.Span; response: Response }> => {
        let response: Response | undefined;

        await startWorker(...handlers);

        const rootSpan = await trace(async () => {
          response = await callback();
        }, config);

        assert.ok(response instanceof Response);
        assert.strictEqual(exportedSpans.length, 1);

        return { rootSpan, response };
      };

      // Smoke test to ensure nothing breaks when the request is CORS
      describe('simple request', () => {
        let rootSpan: api.Span | undefined;

        beforeEach(async () => {
          const result = await tracedFetch();
          rootSpan = result.rootSpan;
        });

        afterEach(() => {
          rootSpan = undefined;
        });

        it('should create a span with correct root span', () => {
          assert.strictEqual(
            exportedSpans.length,
            1,
            'creates a single span for the fetch() request'
          );

          const span: tracing.ReadableSpan = exportedSpans[0];

          assert.strictEqual(
            span.parentSpanContext?.spanId,
            rootSpan!.spanContext().spanId,
            'parent span is not root span'
          );
        });

        it('span should have correct name', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(span.name, 'GET', 'span has wrong name');
        });

        it('span should have correct kind', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(
            span.kind,
            api.SpanKind.CLIENT,
            'span has wrong kind'
          );
        });

        it('span should have correct attributes', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          const attributes = span.attributes;
          const keys = Object.keys(attributes);

          assert.strictEqual(attributes[ATTR_HTTP_REQUEST_METHOD], 'GET');
          assert.strictEqual(
            attributes[ATTR_URL_FULL],
            'http://example.com/api/status.json'
          );
          assert.strictEqual(attributes[ATTR_HTTP_RESPONSE_STATUS_CODE], 200);
          assert.strictEqual(attributes[ATTR_SERVER_ADDRESS], 'example.com');
          assert.strictEqual(attributes[ATTR_SERVER_PORT], 80);

          assert.strictEqual(keys.length, 5, 'number of attributes is wrong');
        });

        it('span should have correct events', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          const events = span.events;
          assert.strictEqual(events.length, 8, 'number of events is wrong');
          testForCorrectEvents(events, [
            PTN.FETCH_START,
            PTN.DOMAIN_LOOKUP_START,
            PTN.DOMAIN_LOOKUP_END,
            PTN.CONNECT_START,
            PTN.CONNECT_END,
            PTN.REQUEST_START,
            PTN.RESPONSE_START,
            PTN.RESPONSE_END,
          ]);
        });
      });

      describe('trace propagation headers', () => {
        let spyDebug: sinon.SinonSpy | undefined;

        before(() => {
          api.propagation.setGlobalPropagator(
            new B3Propagator({
              injectEncoding: B3InjectEncoding.MULTI_HEADER,
            })
          );
        });

        beforeEach(async () => {
          const logger = new api.DiagConsoleLogger();
          spyDebug = sinon.stub(logger, 'debug');
          api.diag.setLogger(logger, api.DiagLogLevel.ALL);
        });

        afterEach(() => {
          api.diag.disable();
          spyDebug = undefined;
        });

        after(() => {
          api.propagation.disable();
        });

        const assertNoDebugMessages = () => {
          assert.ok(spyDebug);
          sinon.assert.neverCalledWith(
            spyDebug,
            '@opentelemetry/instrumentation-fetch',
            'headers inject skipped due to CORS policy'
          );
        };

        const assertDebugMessage = () => {
          assert.ok(spyDebug);
          sinon.assert.calledWith(
            spyDebug,
            '@opentelemetry/instrumentation-fetch',
            'headers inject skipped due to CORS policy'
          );
        };

        it('should not set propagation headers with no `propagateTraceHeaderCorsUrls`', async () => {
          const { response } = await tracedFetch({
            callback: () =>
              fetch('http://example.com/api/echo-headers.json', {
                mode: 'cors',
                headers: { 'x-custom': 'custom value' },
              }),
          });

          await assertNoPropagationHeaders(response);

          assertDebugMessage();
        });

        it('should not set propagation headers when not matching `propagateTraceHeaderCorsUrls`', async () => {
          const { response } = await tracedFetch({
            callback: () =>
              fetch('http://example.com/api/echo-headers.json', {
                mode: 'cors',
                headers: { 'x-custom': 'custom value' },
              }),
            config: {
              propagateTraceHeaderCorsUrls: ['nope'],
            },
          });

          await assertNoPropagationHeaders(response);

          assertDebugMessage();
        });

        it('should set propagation headers when matching `propagateTraceHeaderCorsUrls`', async () => {
          const { response } = await tracedFetch({
            callback: () =>
              fetch('http://example.com/api/echo-headers.json', {
                mode: 'cors',
                headers: { 'x-custom': 'custom value' },
              }),
            config: {
              propagateTraceHeaderCorsUrls: [/example\.com/],
            },
          });

          await assertPropagationHeaders(response);

          assertNoDebugMessages();
        });
      });
    });

    describe('POST requests', () => {
      const DEFAULT_BODY = Object.freeze({ hello: 'world' });

      async function tracedFetch({
        handlers = [
          msw.http.post('/api/echo-body.json', async ({ request }) => {
            if (request.headers.get('Content-Type') === 'application/json') {
              return msw.HttpResponse.json({
                request: {
                  headers: Object.fromEntries(request.headers),
                  body: await request.json(),
                },
              });
            } else {
              return msw.HttpResponse.json({
                request: {
                  headers: Object.fromEntries(request.headers),
                  body: await request.text(),
                },
              });
            }
          }),
        ],
        body = DEFAULT_BODY,
        callback = () =>
          fetch('/api/echo-body.json', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
          }),
        config = {},
      }: {
        handlers?: msw.RequestHandler[];
        body?: unknown;
        callback?: () => Promise<Response>;
        config?: FetchInstrumentationConfig;
      } = {}): Promise<{ rootSpan: api.Span; response: Response }> {
        let response: Response | undefined;

        await startWorker(...handlers);

        const rootSpan = await trace(async () => {
          response = await callback();
        }, config);

        assert.ok(response instanceof Response);
        assert.strictEqual(exportedSpans.length, 1);

        return { rootSpan, response };
      }

      const assertJSONBody = async (
        response: Response,
        body: unknown = DEFAULT_BODY
      ) => {
        const { request } = await response.json();
        assert.strictEqual(request.headers['content-type'], 'application/json');
        assert.deepStrictEqual(request.body, body);
      };

      describe('measureRequestSize', () => {
        const assertNoRequestContentLength = () => {
          const span: tracing.ReadableSpan = exportedSpans[0];

          assert.strictEqual(
            span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE],
            undefined
          );
        };

        const assertHasRequestContentLength = (
          config: FetchInstrumentationConfig,
          body = JSON.stringify(DEFAULT_BODY)
        ) => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(
            span.attributes[ATTR_HTTP_REQUEST_BODY_SIZE],
            body.length
          );
        };

        describe('when `measureRequestSize` is not set', () => {
          it('should not measure request body size', async () => {
            const { response } = await tracedFetch();
            await assertJSONBody(response);
            assertNoRequestContentLength();
          });
        });

        describe('when `measureRequestSize` is `false`', () => {
          it('should not measure request body size', async () => {
            const { response } = await tracedFetch({
              config: { measureRequestSize: false },
            });
            await assertJSONBody(response);
            assertNoRequestContentLength();
          });
        });

        describe('with `measureRequestSize: `true`', () => {
          describe('with url and init object', () => {
            it('should measure request body size', async () => {
              const config = { measureRequestSize: true };
              const { response } = await tracedFetch({ config });
              await assertJSONBody(response);
              assertHasRequestContentLength(config);
            });
          });

          describe('with url and init object', () => {
            it('should measure request body size', async () => {
              const config = {
                measureRequestSize: true,
              };
              const { response } = await tracedFetch({ config });
              await assertJSONBody(response);
              assertHasRequestContentLength(config);
            });
          });

          describe('with url and init object', () => {
            it('should measure request body size', async () => {
              const config = {
                measureRequestSize: true,
              };
              const { response } = await tracedFetch({ config });
              await assertJSONBody(response);
              assertHasRequestContentLength(config);
            });
          });

          describe('with url and init object with a body stream', () => {
            it('should measure request body size', async () => {
              const body = JSON.stringify(DEFAULT_BODY);
              const encoder = new TextEncoder();
              const stream = new ReadableStream({
                start: controller => {
                  controller.enqueue(encoder.encode(body));
                  controller.close();
                },
                cancel: controller => {
                  controller.close();
                },
              });
              const config = { measureRequestSize: true };
              const { response } = await tracedFetch({
                callback: () =>
                  fetch('/api/echo-body.json', {
                    method: 'POST',
                    headers: {
                      'Content-Type': 'application/json',
                    },
                    body: stream,
                    // @ts-expect-error this is required IRL but missing on the current TS definition
                    // https://developer.chrome.com/docs/capabilities/web-apis/fetch-streaming-requests#half_duplex
                    duplex: 'half',
                  }),
                config,
              });
              await assertJSONBody(response);
              assertHasRequestContentLength(config);
            });
          });

          describe('with a Request object', () => {
            it('should measure request body size', async () => {
              const config = { measureRequestSize: true };
              const { response } = await tracedFetch({
                callback: () =>
                  fetch(
                    new Request('/api/echo-body.json', {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/json',
                      },
                      body: JSON.stringify(DEFAULT_BODY),
                    })
                  ),
                config,
              });
              await assertJSONBody(response);
              assertHasRequestContentLength(config);
            });
          });

          describe('with a Request object and a URLSearchParams body', () => {
            it('should measure request body size', async () => {
              const config = { measureRequestSize: true };
              const { response } = await tracedFetch({
                callback: () =>
                  fetch(
                    new Request('/api/echo-body.json', {
                      method: 'POST',
                      headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                      },
                      body: new URLSearchParams(DEFAULT_BODY),
                    })
                  ),
                config,
              });
              const { request } = await response.json();
              assert.strictEqual(
                request.headers['content-type'],
                'application/x-www-form-urlencoded'
              );
              assert.strictEqual(request.body, 'hello=world');
              assertHasRequestContentLength(config, 'hello=world');
            });
          });
        });
      });
    });

    describe('secure origin requests', () => {
      const tracedFetch = async ({
        handlers = [
          msw.http.get('https://example.com/api/status.json', () => {
            return msw.HttpResponse.json({ ok: true });
          }),
        ],
        callback = () =>
          fetch('https://example.com/api/status.json', {
            mode: 'cors',
          }),
        config = {},
      }: {
        handlers?: msw.RequestHandler[];
        callback?: () => Promise<Response>;
        config?: FetchInstrumentationConfig;
      } = {}): Promise<{ rootSpan: api.Span; response: Response }> => {
        let response: Response | undefined;

        await startWorker(...handlers);

        const rootSpan = await trace(async () => {
          response = await callback();
        }, config);

        assert.ok(response instanceof Response);
        assert.strictEqual(exportedSpans.length, 1);

        return { rootSpan, response };
      };

      it('span should have correct events (includes SECURE_CONNECTION_START)', async () => {
        await tracedFetch();

        const span: tracing.ReadableSpan = exportedSpans[0];
        const events = span.events;
        assert.strictEqual(events.length, 9, 'number of events is wrong');
        testForCorrectEvents(events, [
          PTN.FETCH_START,
          PTN.DOMAIN_LOOKUP_START,
          PTN.DOMAIN_LOOKUP_END,
          PTN.CONNECT_START,
          PTN.SECURE_CONNECTION_START,
          PTN.CONNECT_END,
          PTN.REQUEST_START,
          PTN.RESPONSE_START,
          PTN.RESPONSE_END,
        ]);
      });
    });

    describe('`applyCustomAttributesOnSpan` hook', () => {
      const tracedFetch = async ({
        handlers = [
          msw.http.get('/api/project-headers.json', ({ request }) => {
            const headers = new Headers();

            for (const [key, value] of request.headers) {
              headers.set(`x-request-${key}`, value);
            }

            return msw.HttpResponse.json({ ok: true }, { headers });
          }),
          msw.http.get('/api/fail.json', () => {
            return msw.HttpResponse.json({ fail: true }, { status: 500 });
          }),
        ],
        callback = () => fetch('/api/project-headers.json'),
        config,
      }: {
        handlers?: msw.RequestHandler[];
        callback?: () => Promise<Response>;
        config: FetchInstrumentationConfig &
          Required<
            Pick<FetchInstrumentationConfig, 'applyCustomAttributesOnSpan'>
          >;
      }): Promise<{ rootSpan: api.Span; response: Response }> => {
        let response: Response | undefined;

        await startWorker(...handlers);

        // The current implementation doesn't call this hook until the body has
        // been fully read, this ensures that timing is met before returning to
        // the test so we don't have to deal with it in every test. Plus it
        // checks that the hook is definitely called which is important here.
        const appliedCustomAttributes = new Promise<void>(resolve => {
          const originalHook = config.applyCustomAttributesOnSpan;

          const applyCustomAttributesOnSpan = (
            ...args: Parameters<FetchCustomAttributeFunction>
          ) => {
            resolve();
            originalHook(...args);
          };

          config = { ...config, applyCustomAttributesOnSpan };
        });

        const rootSpan = await trace(async () => {
          response = await callback();
        }, config);

        await appliedCustomAttributes;

        assert.ok(response instanceof Response);
        assert.strictEqual(exportedSpans.length, 1);

        return { rootSpan, response };
      };

      it('can apply arbitrary attributes to the span indiscriminantly', async () => {
        await tracedFetch({
          config: {
            applyCustomAttributesOnSpan: span => {
              span.setAttribute('custom.foo', 'bar');
            },
          },
        });

        const span: tracing.ReadableSpan = exportedSpans[0];
        assert.strictEqual(span.attributes['custom.foo'], 'bar');
      });

      describe('successful request', () => {
        it('has access to the request and response objects', async () => {
          await tracedFetch({
            callback: () =>
              fetch(
                new Request('/api/project-headers.json', {
                  headers: new Headers({
                    foo: 'bar',
                  }),
                })
              ),
            config: {
              applyCustomAttributesOnSpan: (span, request, response) => {
                assert.ok(request.headers instanceof Headers);
                assert.ok(response instanceof Response);
                assert.ok(response.headers instanceof Headers);

                assert.strictEqual(
                  request.headers.get('foo'),
                  response.headers.get('x-request-foo')
                );

                span.setAttribute(
                  'custom.foo',
                  response.headers.get('x-request-foo')!
                );

                /*
                  Note: this confirms that nothing *in the instrumentation code*
                  consumed the response body; it doesn't guarantee that the response
                  object passed to the `applyCustomAttributes` hook will always have
                  a consumable body – in fact, this is typically *not* the case:

                  ```js
                  // user code:
                  let response = await fetch("foo");
                  let json = await response.json(); // <- user code consumes the body on `response`
                  // ...

                  {
                    // ...this is called sometime later...
                    applyCustomAttributes(span, request, response) {
                      // too late!
                      response.bodyUsed // => true
                    }
                  }
                  ```

                  See https://github.com/open-telemetry/opentelemetry-js/pull/5281
                */
                assert.strictEqual(response.bodyUsed, false);
              },
            },
          });

          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(span.attributes['custom.foo'], 'bar');
        });

        // https://github.com/open-telemetry/opentelemetry-js/pull/5281
        it('will not be able to access the response body if already consumed by the application', async () => {
          await tracedFetch({
            callback: async () => {
              const response = await fetch(
                new Request('/api/project-headers.json')
              );

              // body consumed here by the application
              await response.json();

              return response;
            },
            config: {
              applyCustomAttributesOnSpan: (span, _request, response) => {
                assert.ok(response instanceof Response);

                span.setAttribute('custom.body-used', response.bodyUsed);
              },
            },
          });

          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(span.attributes['custom.body-used'], true);
        });
      });
    });

    describe('`requestHook` option', () => {
      const tracedFetch = async ({
        handlers = [
          msw.http.get('/api/echo-headers.json', ({ request }) => {
            return msw.HttpResponse.json({
              request: {
                headers: Object.fromEntries(request.headers),
              },
            });
          }),
        ],
        callback = () => fetch('/api/echo-headers.json'),
        config,
      }: {
        handlers?: msw.RequestHandler[];
        callback?: () => Promise<Response>;
        config: FetchInstrumentationConfig &
          Required<Pick<FetchInstrumentationConfig, 'requestHook'>>;
      }): Promise<{ rootSpan: api.Span; response: Response }> => {
        let response: Response | undefined;

        await startWorker(...handlers);

        const rootSpan = await trace(async () => {
          response = await callback();
        }, config);

        assert.ok(response instanceof Response);
        assert.strictEqual(exportedSpans.length, 1);

        return { rootSpan, response };
      };

      it('can apply attributes to the span', async () => {
        await tracedFetch({
          config: {
            requestHook: span => {
              span.setAttribute('custom.foo', 'bar');
            },
          },
        });

        const span: tracing.ReadableSpan = exportedSpans[0];
        assert.strictEqual(span.attributes['custom.foo'], 'bar');
      });

      it('can modify headers when called with a string URL', async () => {
        const { response } = await tracedFetch({
          config: {
            requestHook: (span, request) => {
              assert.ok(
                request !== null &&
                  typeof request === 'object' &&
                  !(request instanceof Request),
                '`requestHook` should get a `RequestInit` object when no options are passed to `fetch()`'
              );
              request.headers = { 'custom-foo': 'foo' };
            },
          },
        });

        const { request } = await response.json();

        assert.strictEqual(
          request.headers['custom-foo'],
          'foo',
          'header set from requestHook should be sent'
        );
      });

      it('can modify headers when called with a `Request` object', async () => {
        const { response } = await tracedFetch({
          config: {
            requestHook: (span, request) => {
              assert.ok(
                request instanceof Request,
                '`requestHook` should get the `Request` object passed to `fetch()`'
              );

              request.headers.set('custom-foo', 'foo');
            },
          },
          callback: () =>
            fetch(
              new Request('/api/echo-headers.json', {
                headers: new Headers({ 'custom-bar': 'bar' }),
              })
            ),
        });

        const { request } = await response.json();

        assert.strictEqual(
          request.headers['custom-foo'],
          'foo',
          'header set from requestHook should be sent'
        );
        assert.strictEqual(
          request.headers['custom-bar'],
          'bar',
          'header set from fetch() should be sent'
        );
      });

      it('can modify headers when called with a `RequestInit` object', async () => {
        const { response } = await tracedFetch({
          config: {
            requestHook: (span, request) => {
              assert.ok(
                request !== null &&
                  typeof request === 'object' &&
                  !(request instanceof Request),
                '`requestHook` should get the `RequestInit` object passed to `fetch()`'
              );

              assert.ok(
                request.headers !== null && typeof request.headers === 'object',
                '`requestHook` should get the `headers` object passed to `fetch()`'
              );

              (request.headers as Record<string, string>)['custom-foo'] = 'foo';
            },
          },
          callback: () =>
            fetch('/api/echo-headers.json', {
              headers: { 'custom-bar': 'bar' },
            }),
        });

        const { request } = await response.json();

        assert.strictEqual(
          request.headers['custom-foo'],
          'foo',
          'header set from requestHook should be sent'
        );
        assert.strictEqual(
          request.headers['custom-bar'],
          'bar',
          'header set from fetch() should be sent'
        );
      });
    });

    describe('`ignoreUrls` config', () => {
      const tracedFetch = async ({
        handlers = [
          msw.http.get('/api/ignored.json', () => {
            return msw.HttpResponse.json({ ok: true });
          }),
          msw.http.get('/api/not-ignored.json', () => {
            return msw.HttpResponse.json({ ok: true });
          }),
        ],
        callback,
        expectExport = true,
      }: {
        handlers?: msw.RequestHandler[];
        callback: () => Promise<Response>;
        expectExport?: boolean;
      }): Promise<{ rootSpan: api.Span; response: Response }> => {
        let response: Response | undefined;

        await startWorker(...handlers);

        const rootSpan = await trace(
          async () => {
            response = await callback();
          },
          { ignoreUrls: [/\/ignored\.json/] },
          expectExport
        );

        assert.ok(response instanceof Response);

        return { rootSpan, response };
      };

      let spyDebug: sinon.SinonSpy | undefined;

      beforeEach(async () => {
        const logger = new api.DiagConsoleLogger();
        spyDebug = sinon.stub(logger, 'debug');
        api.diag.setLogger(logger, api.DiagLogLevel.ALL);
      });

      afterEach(() => {
        api.diag.disable();
        spyDebug = undefined;
      });

      const assertNoDebugMessages = () => {
        assert.ok(spyDebug);
        sinon.assert.neverCalledWith(
          spyDebug,
          '@opentelemetry/instrumentation-fetch',
          'ignoring span as url matches ignored url'
        );
      };

      const assertDebugMessage = () => {
        assert.ok(spyDebug);
        sinon.assert.calledWith(
          spyDebug,
          '@opentelemetry/instrumentation-fetch',
          'ignoring span as url matches ignored url'
        );
      };

      it('should create spans for normal request', async () => {
        await tracedFetch({
          callback: () => fetch('/api/not-ignored.json'),
        });

        assert.strictEqual(exportedSpans.length, 1);
        assertNoDebugMessages();
      });

      it('should not create any spans for ignored request', async () => {
        await tracedFetch({
          callback: () => fetch('/api/ignored.json'),
          expectExport: false,
        });

        assertDebugMessage();
      });
    });

    describe('unsuccessful request', () => {
      describe('wrong URL (404)', () => {
        const tracedFetch = async ({
          handlers = [
            msw.http.get('/not-found.json', () => {
              return msw.HttpResponse.json({ ok: false }, { status: 404 });
            }),
          ],
          callback = () => fetch('/not-found.json'),
          config = {},
        }: {
          handlers?: msw.RequestHandler[];
          callback?: () => Promise<Response>;
          config?: FetchInstrumentationConfig;
        } = {}): Promise<{ rootSpan: api.Span; response: Response }> => {
          let response: Response | undefined;

          await startWorker(...handlers);

          const rootSpan = await trace(async () => {
            response = await callback();
          }, config);

          assert.ok(response instanceof Response);
          assert.strictEqual(exportedSpans.length, 1);

          return { rootSpan, response };
        };

        it('should create a span with correct root span', async () => {
          const { rootSpan } = await tracedFetch();

          assert.strictEqual(
            exportedSpans.length,
            1,
            'creates a single span for the fetch() request'
          );

          const span: tracing.ReadableSpan = exportedSpans[0];

          assert.strictEqual(
            span.parentSpanContext?.spanId,
            rootSpan!.spanContext().spanId,
            'parent span is not root span'
          );
        });
      });

      describe('wrong HTTP method (405)', () => {
        const tracedFetch = async ({
          handlers = [
            msw.http.get('/post-only.json', () => {
              return msw.HttpResponse.json({ ok: false }, { status: 405 });
            }),
            msw.http.post('/post-only.json', () => {
              return msw.HttpResponse.json({ ok: true });
            }),
          ],
          callback = () => fetch('/post-only.json'),
          config = {},
        }: {
          handlers?: msw.RequestHandler[];
          callback?: () => Promise<Response>;
          config?: FetchInstrumentationConfig;
        } = {}): Promise<{ rootSpan: api.Span; response: Response }> => {
          let response: Response | undefined;

          await startWorker(...handlers);

          const rootSpan = await trace(async () => {
            response = await callback();
          }, config);

          assert.ok(response instanceof Response);
          assert.strictEqual(exportedSpans.length, 1);

          return { rootSpan, response };
        };

        it('should create a span with correct root span', async () => {
          const { rootSpan } = await tracedFetch();

          assert.strictEqual(
            exportedSpans.length,
            1,
            'creates a single span for the fetch() request'
          );

          const span: tracing.ReadableSpan = exportedSpans[0];

          assert.strictEqual(
            span.parentSpanContext?.spanId,
            rootSpan!.spanContext().spanId,
            'parent span is not root span'
          );
        });
      });
    });

    describe('PerformanceObserver', () => {
      const tracedFetch = async ({
        handlers = [
          msw.http.get('/api/status.json', () => {
            return msw.HttpResponse.json({ ok: true });
          }),
        ],
        callback = () => fetch('/api/status.json'),
        config = {},
      }: {
        handlers?: msw.RequestHandler[];
        callback?: () => Promise<Response>;
        config?: FetchInstrumentationConfig;
      } = {}): Promise<{ rootSpan: api.Span; response: Response }> => {
        let response: Response | undefined;

        await startWorker(...handlers);

        const rootSpan = await trace(async () => {
          response = await callback();
        }, config);

        assert.ok(response instanceof Response);
        assert.strictEqual(exportedSpans.length, 1);

        return { rootSpan, response };
      };

      // This is essentially the same as the basic tests from above, but
      // asserting that the data indeed came from PerformanceObserver, as
      // opposed to performance.getEntriesByType.
      describe('when `PerformanceObserver` is available', () => {
        if (!PerformanceObserver?.supportedEntryTypes?.includes('resource')) {
          // eslint-disable-next-line no-console
          console.warn(
            'Testing in an environment without `PerformanceObserver`!'
          );

          return;
        }

        let getEntriesByTypeStub: sinon.SinonStub | undefined;
        let rootSpan: api.Span | undefined;

        beforeEach(async () => {
          getEntriesByTypeStub = sinon
            .stub(performance, 'getEntriesByType')
            .throws();

          const result = await tracedFetch({
            config: {},
          });
          rootSpan = result.rootSpan;
        });

        afterEach(() => {
          assert.strictEqual(
            getEntriesByTypeStub?.notCalled,
            true,
            'should not call performance.getEntriesByType'
          );

          getEntriesByTypeStub = undefined;
          rootSpan = undefined;
        });

        it('should create a span with correct root span', () => {
          assert.strictEqual(
            exportedSpans.length,
            1,
            'creates a single span for the fetch() request'
          );

          const span: tracing.ReadableSpan = exportedSpans[0];

          assert.strictEqual(
            span.parentSpanContext?.spanId,
            rootSpan!.spanContext().spanId,
            'parent span is not root span'
          );
        });

        it('span should have correct events', async () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          const events = span.events;
          assert.strictEqual(events.length, 8, 'number of events is wrong');
          testForCorrectEvents(events, [
            PTN.FETCH_START,
            PTN.DOMAIN_LOOKUP_START,
            PTN.DOMAIN_LOOKUP_END,
            PTN.CONNECT_START,
            PTN.CONNECT_END,
            PTN.REQUEST_START,
            PTN.RESPONSE_START,
            PTN.RESPONSE_END,
          ]);
        });

        it('span should have correct (absolute) url attribute(s)', () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(
            span.attributes[ATTR_URL_FULL],
            `${ORIGIN}/api/status.json`,
            `attributes ${ATTR_URL_FULL} is wrong`
          );
        });
      });

      describe('when `PerformanceObserver` is NOT available', () => {
        beforeEach(async () => {
          sinon.stub(window, 'PerformanceObserver').value(undefined);

          // This seemingly random timeout is testing real behavior!
          //
          // Currently, the implementation works by waiting a hardcoded
          // OBSERVER_WAIT_TIME_MS before trying to get the resource
          // timing entries, and hoping that they are there by then.
          //
          // We will match that here plus an additional 50ms. If the
          // tests still fail despite this timeout, then we may have
          // found a bug that could occur in the real world, and it's
          // probably time to revisit the naïve implementation.
          //
          // This should be updated as the implementation changes.
          waitForPerformanceObservers = () =>
            waitFor(OBSERVER_WAIT_TIME_MS + 50);
        });

        // The assertions are essentially the same as the tests from above, but
        // here we are asserting that when the data is still correct even when
        // it comes from the fallback performance.getEntriesByType.
        describe('when `getEntriesByType` is available', () => {
          if (typeof performance.getEntriesByType !== 'function') {
            // eslint-disable-next-line no-console
            console.warn(
              'Testing in an environment without `performance.getEntriesByType`!'
            );

            return;
          }

          let getEntriesByTypeSpy: sinon.SinonSpy | undefined;
          let rootSpan: api.Span | undefined;

          beforeEach(async () => {
            // Free up the buffer to ensure our events can be collected
            performance.clearResourceTimings();

            getEntriesByTypeSpy = sinon.spy(performance, 'getEntriesByType');

            const result = await tracedFetch({
              config: {},
            });
            rootSpan = result.rootSpan;
          });

          afterEach(() => {
            assert.strictEqual(
              getEntriesByTypeSpy?.called,
              true,
              'should call performance.getEntriesByType'
            );

            getEntriesByTypeSpy = undefined;
            rootSpan = undefined;
          });

          it('should create a span with correct root span', () => {
            assert.strictEqual(
              exportedSpans.length,
              1,
              'creates a single span for the fetch() request'
            );

            const span: tracing.ReadableSpan = exportedSpans[0];

            assert.strictEqual(
              span.parentSpanContext?.spanId,
              rootSpan!.spanContext().spanId,
              'parent span is not root span'
            );
          });

          it('span should have correct events', async () => {
            const span: tracing.ReadableSpan = exportedSpans[0];
            const events = span.events;
            assert.strictEqual(events.length, 8, 'number of events is wrong');
            testForCorrectEvents(events, [
              PTN.FETCH_START,
              PTN.DOMAIN_LOOKUP_START,
              PTN.DOMAIN_LOOKUP_END,
              PTN.CONNECT_START,
              PTN.CONNECT_END,
              PTN.REQUEST_START,
              PTN.RESPONSE_START,
              PTN.RESPONSE_END,
            ]);
          });

          it('span should have correct (absolute) url.full attribute', () => {
            const span: tracing.ReadableSpan = exportedSpans[0];
            assert.strictEqual(
              span.attributes[ATTR_URL_FULL],
              `${ORIGIN}/api/status.json`
            );
          });
        });

        // This is the worst case scenario, all resource-timing dependent data
        // will be missing
        describe('when `getEntriesByType` is NOT available', () => {
          let rootSpan: api.Span | undefined;

          beforeEach(async () => {
            sinon.stub(performance, 'getEntriesByType').value(undefined);

            const result = await tracedFetch({
              config: {},
            });
            rootSpan = result.rootSpan;
          });

          afterEach(() => {
            rootSpan = undefined;
          });

          it('should create a span with correct root span', () => {
            assert.strictEqual(
              exportedSpans.length,
              1,
              'creates a single span for the fetch() request'
            );

            const span: tracing.ReadableSpan = exportedSpans[0];

            assert.strictEqual(
              span.parentSpanContext?.spanId,
              rootSpan!.spanContext().spanId,
              'parent span is not root span'
            );
          });

          it('span should have no events', async () => {
            const span: tracing.ReadableSpan = exportedSpans[0];
            assert.strictEqual(
              span.events.length,
              0,
              'should not have any events'
            );
          });

          it('span should have correct basic attributes', () => {
            const span: tracing.ReadableSpan = exportedSpans[0];

            assert.strictEqual(span.name, 'GET', 'wrong span name');

            assert.strictEqual(
              span.attributes[ATTR_HTTP_RESPONSE_STATUS_CODE],
              200
            );
          });

          it('span should have correct (absolute) url.full attribute', () => {
            const span: tracing.ReadableSpan = exportedSpans[0];
            assert.strictEqual(
              span.attributes[ATTR_URL_FULL],
              `${ORIGIN}/api/status.json`
            );
          });
        });
      });
    });

    describe('`ignoreNetworkEvents` config', () => {
      const tracedFetch = async ({
        handlers = [
          msw.http.get('/api/status.json', () => {
            return msw.HttpResponse.json({ ok: true });
          }),
        ],
        callback = () => fetch('/api/status.json'),
        config = {},
      }: {
        handlers?: msw.RequestHandler[];
        callback?: () => Promise<Response>;
        config?: FetchInstrumentationConfig;
      } = {}): Promise<{ rootSpan: api.Span; response: Response }> => {
        let response: Response | undefined;

        await startWorker(...handlers);

        const rootSpan = await trace(async () => {
          response = await callback();
        }, config);

        assert.ok(response instanceof Response);
        assert.strictEqual(exportedSpans.length, 1);

        return { rootSpan, response };
      };

      describe('when `ignoreNetworkEvents` is not set', function () {
        beforeEach(async () => {
          await tracedFetch();
        });

        it('span should have correct events', async () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          const events = span.events;
          assert.strictEqual(events.length, 8, 'number of events is wrong');
          testForCorrectEvents(events, [
            PTN.FETCH_START,
            PTN.DOMAIN_LOOKUP_START,
            PTN.DOMAIN_LOOKUP_END,
            PTN.CONNECT_START,
            PTN.CONNECT_END,
            PTN.REQUEST_START,
            PTN.RESPONSE_START,
            PTN.RESPONSE_END,
          ]);
        });
      });

      describe('when `ignoreNetworkEvents` is `false`', function () {
        beforeEach(async () => {
          await tracedFetch({
            config: { ignoreNetworkEvents: false },
          });
        });

        it('span should have correct events', async () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          const events = span.events;
          assert.strictEqual(events.length, 8, 'number of events is wrong');
          testForCorrectEvents(events, [
            PTN.FETCH_START,
            PTN.DOMAIN_LOOKUP_START,
            PTN.DOMAIN_LOOKUP_END,
            PTN.CONNECT_START,
            PTN.CONNECT_END,
            PTN.REQUEST_START,
            PTN.RESPONSE_START,
            PTN.RESPONSE_END,
          ]);
        });
      });

      describe('when `ignoreNetworkEvents` is `true`', function () {
        beforeEach(async () => {
          await tracedFetch({
            config: {
              ignoreNetworkEvents: true,
            },
          });
        });

        it('span should have no events', async () => {
          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.strictEqual(
            span.events.length,
            0,
            'should not have any events'
          );
        });
      });
    });

    describe('Response properties preservation', () => {
      beforeEach(async () => {
        await startWorker(
          msw.http.get('/api/status.json', () => {
            return msw.HttpResponse.json({ ok: true });
          })
        );
      });

      it('should preserve response.url property', async () => {
        const testUrl = `${ORIGIN}/api/status.json`;
        let response: Response | undefined;

        await trace(async () => {
          response = await fetch('/api/status.json');
        });

        assert.ok(response);
        assert.strictEqual(
          response.url,
          testUrl,
          'response.url should match the original request URL'
        );
      });

      it('should preserve response.type property for same-origin requests', async () => {
        let response: Response | undefined;

        await trace(async () => {
          response = await fetch('/api/status.json');
        });

        assert.ok(response);
        assert.strictEqual(
          response.type,
          'basic',
          'response.type should be "basic" for same-origin requests'
        );
      });

      it('should preserve response.type property for CORS requests', async () => {
        await startWorker(
          msw.http.get('http://example.com/api/status.json', () => {
            return msw.HttpResponse.json({ ok: true });
          })
        );

        let response: Response | undefined;

        await trace(async () => {
          response = await fetch('http://example.com/api/status.json', {
            mode: 'cors',
          });
        });

        assert.ok(response);
        // response.type is preserved from the original; in real CORS it is "cors", but
        // when MSW intercepts the request the browser may report "basic" or "cors"
        assert.ok(
          ['basic', 'cors', 'opaque'].includes(response.type),
          'response.type should be a valid ResponseType'
        );
        assert.strictEqual(
          response.clone().type,
          response.type,
          'cloned response.type should match original (preservation)'
        );
      });

      it('should preserve response.redirected property', async () => {
        let response: Response | undefined;

        await trace(async () => {
          response = await fetch('/api/status.json');
        });

        assert.ok(response);
        assert.strictEqual(
          typeof response.redirected,
          'boolean',
          'response.redirected should be a boolean'
        );
        // redirected will be false for this test, but we're verifying it's preserved
        assert.strictEqual(
          response.redirected,
          false,
          'response.redirected should be preserved from original response'
        );
      });

      it('should preserve response.redirected and response.url when response followed a redirect', async () => {
        const finalUrl = `${ORIGIN}/api/status.json`;
        await startWorker(
          msw.http.get('/redirect-to-status', () => {
            return new msw.HttpResponse(null, {
              status: 302,
              headers: { Location: '/api/status.json' },
            });
          }),
          msw.http.get('/api/status.json', () => {
            return msw.HttpResponse.json({ ok: true });
          })
        );

        let response: Response | undefined;

        await trace(async () => {
          response = await fetch('/redirect-to-status');
        });

        assert.ok(response);
        assert.strictEqual(
          response.redirected,
          true,
          'response.redirected should be true when request followed a redirect'
        );
        assert.strictEqual(
          response.url,
          finalUrl,
          'response.url should be the final URL after redirect'
        );
      });

      it('should preserve response properties when clone() is called', async () => {
        const testUrl = `${ORIGIN}/api/status.json`;
        let response: Response | undefined;

        await trace(async () => {
          response = await fetch('/api/status.json');
        });

        assert.ok(response);
        const cloned = response.clone();

        assert.strictEqual(
          cloned.url,
          testUrl,
          'cloned response.url should match the original request URL'
        );
        assert.strictEqual(
          cloned.type,
          'basic',
          'cloned response.type should match the original response type'
        );
        assert.strictEqual(
          typeof cloned.redirected,
          'boolean',
          'cloned response.redirected should be a boolean'
        );
        assert.strictEqual(
          cloned.redirected,
          false,
          'cloned response.redirected should match the original'
        );
      });

      it('should not cause "Illegal invocation" when accessing response.headers getter', async () => {
        let response: Response | undefined;

        await trace(async () => {
          response = await fetch('/api/status.json');
        });

        assert.ok(response);
        // Proxy uses target as receiver so Response getters (e.g. headers) run with correct this
        assert.doesNotThrow(() => {
          const contentType = response!.headers.get('content-type');
          assert.ok(
            contentType !== null && contentType.includes('application/json'),
            'response.headers getter should work without Illegal invocation'
          );
        });
      });

      it('should allow response.json() to work on the wrapped response', async () => {
        const payload = { ok: true, message: 'hello' };
        await startWorker(
          msw.http.get('/api/payload.json', () => {
            return msw.HttpResponse.json(payload);
          })
        );

        let response: Response | undefined;

        await trace(async () => {
          response = await fetch('/api/payload.json');
        });

        assert.ok(response);
        const data = await response.json();
        assert.deepStrictEqual(
          data,
          payload,
          'response.json() should return the response body'
        );
      });
    });

    describe('long-lived streaming requests', () => {
      let tracePromise: Promise<api.Span> | undefined;
      let pushes = 0;
      let timer: any;

      const streamHandler = () => {
        const encoder = new TextEncoder();

        return msw.http.get('/api/stream', () => {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              // Continuously push data to simulate a long connection
              timer = setInterval(() => {
                if (pushes >= 50) {
                  clearInterval(timer);
                  controller.close();
                  return;
                }
                pushes += 1;
                controller.enqueue(encoder.encode(`data: ${pushes}\n`));
              }, 50);
            },
          });

          const response = new msw.HttpResponse(stream, {
            status: 200,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-cache',
              Connection: 'keep-alive',
            },
          });

          return response;
        });
      };

      async function tracedFetch({
        handlers = [streamHandler()],
        callback = () => fetch('/api/stream', { method: 'GET' }),
        config = {},
      }: {
        handlers?: msw.RequestHandler[];
        callback?: () => Promise<Response>;
        config?: FetchInstrumentationConfig;
      } = {}): Promise<{ response: Response }> {
        await startWorker(...handlers);

        const response = await new Promise<Response>(resolve => {
          tracePromise = trace(async () => {
            resolve(await callback());
          }, config);
        });

        return { response: response };
      }

      const assertFirstChunk = async (response: Response) => {
        assert.ok(
          response.body instanceof ReadableStream,
          'response.body should be a ReadableStream'
        );
        const reader = response.body.getReader();
        const first = await reader.read();
        assert.strictEqual(first.done, false, 'first chunk should not be done');
        const text = new TextDecoder().decode(first.value);
        assert.match(
          text,
          /^data: \d+\n$/,
          'first chunk should match "data: <n>\\n"'
        );
        return reader;
      };

      beforeEach(() => {
        if (timer) {
          clearInterval(timer);
          timer = undefined;
        }

        pushes = 0;
        tracePromise = undefined;
      });

      afterEach(() => {
        if (timer) {
          clearInterval(timer);
          timer = undefined;
        }
      });

      describe('when client cancels the reader', () => {
        it('should end the span when the stream completes', async () => {
          // Use a short stream (3 chunks) so the clone finishes quickly
          // after the consumer cancels.  The instrumentation tracks
          // completion via an eagerly-consumed clone; consumer-side
          // cancellation does not propagate to the clone.
          const shortStreamHandler = () => {
            const encoder = new TextEncoder();
            return msw.http.get('/api/stream', () => {
              let count = 0;
              const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                  timer = setInterval(() => {
                    if (count >= 3) {
                      clearInterval(timer);
                      controller.close();
                      return;
                    }
                    count += 1;
                    controller.enqueue(encoder.encode(`data: ${count}\n`));
                  }, 20);
                },
              });
              return new msw.HttpResponse(stream, {
                status: 200,
                headers: {
                  'Content-Type': 'text/plain; charset=utf-8',
                  'Cache-Control': 'no-cache',
                  Connection: 'keep-alive',
                },
              });
            });
          };

          const { response } = await tracedFetch({
            handlers: [shortStreamHandler()],
          });

          const timeoutPromise = new Promise((_, reject) => {
            setTimeout(() => {
              reject(new Error('trace should finish before timeout'));
            }, 2000);
          });

          // Read the first chunk to confirm the stream is live
          const reader = await assertFirstChunk(response);

          reader.cancel('test-cancel');

          await Promise.race([tracePromise, timeoutPromise]);

          assert.strictEqual(
            exportedSpans.length,
            1,
            'should create a single span'
          );

          const span: tracing.ReadableSpan = exportedSpans[0];
          assert.ok(span.ended, 'span should be ended');
        });
      });
    });
  });
});
