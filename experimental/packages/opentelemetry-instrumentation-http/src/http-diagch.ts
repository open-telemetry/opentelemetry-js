/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
// XXX mention comparison to and adaptations from microtel/.../instrumentations.js

import * as dc from 'node:diagnostics_channel';
import type * as http from 'http';
import type * as net from 'net';
import { errorMonitor } from 'events';

import type { Attributes, Span, SpanOptions, Histogram } from '@opentelemetry/api';
import {
  context,
  INVALID_SPAN_CONTEXT,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api';
import type { ConfigProvider } from '@opentelemetry/api-config';
// import type { RPCMetadata } from '@opentelemetry/core';
// import {
//   hrTime,
//   hrTimeDuration,
//   hrTimeToMilliseconds,
//   suppressTracing,
//   RPCType,
//   setRPCMetadata,
// } from '@opentelemetry/core';
import type { HttpInstrumentationConfig } from './types';
import { VERSION } from './version';
import {
  InstrumentationBase,
  readDeclarativeConfig,
} from '@opentelemetry/instrumentation';
import {
  ATTR_CLIENT_ADDRESS,
  ATTR_ERROR_TYPE,
  ATTR_HTTP_REQUEST_METHOD,
  ATTR_HTTP_REQUEST_METHOD_ORIGINAL,
  ATTR_HTTP_ROUTE,
  ATTR_NETWORK_PEER_ADDRESS,
  ATTR_NETWORK_PEER_PORT,
  ATTR_NETWORK_PROTOCOL_VERSION,
  ATTR_SERVER_ADDRESS,
  ATTR_SERVER_PORT,
  ATTR_URL_FULL,
  ATTR_URL_PATH,
  ATTR_URL_QUERY,
  ATTR_URL_SCHEME,
  ATTR_USER_AGENT_ORIGINAL,
} from '@opentelemetry/semantic-conventions';
import type { RPCMetadata } from '@opentelemetry/core';
import { RPCType, getRPCMetadata, setRPCMetadata, suppressTracing } from '@opentelemetry/core';

import {
  getRemoteClientAddress,
  getServerAddress,
  getSyntheticType,
  headerCapture,
  normalizeMethod,
  redactQueryString,
} from './utils';
import { DEFAULT_QUERY_STRINGS_TO_REDACT } from './internal-types';
import { ATTR_USER_AGENT_SYNTHETIC_TYPE } from './semconv';

const kSpan = Symbol('OTelSpan');
type WithSpan = { [kSpan]?: Span };
type TracedServerResponse = http.ServerResponse & WithSpan;
type TracedClientRequest = http.ClientRequest & WithSpan;

type Subscription = [string, dc.ChannelListener];

/**
 * `node:http` and `node:https` instrumentation for OpenTelemetry
 */
export class HttpInstrumentation extends InstrumentationBase<HttpInstrumentationConfig> {
  declare private _subscriptions: Subscription[];
  declare private _headerCapture;
  declare private _httpServerDurationHistogram: Histogram;
  declare private _httpClientDurationHistogram: Histogram;

  constructor(config: HttpInstrumentationConfig = {}) {
    super('@opentelemetry/instrumentation-http', VERSION, config);

    this._headerCapture = this._createHeaderCapture();
  }

  protected override init() {
    // No need to patch files/modules, because using diagnostics_channel.
    return undefined;
  }

  override setConfig(config: HttpInstrumentationConfig = {}): void {
    super.setConfig(config);
    this._headerCapture = this._createHeaderCapture();
  }

  /**
   * Update the current config (rather than fully *replace* it), with any
   * settings from declarative config. See the "Declarative Configuration"
   * section of the README for the properties this instrumentation supports.
   */
  setConfigProvider(configProvider: ConfigProvider): void {
    const config = readDeclarativeConfig({
      configProvider,
      instrumentationName: this.instrumentationName,
      // instrumentation-http owns the `general.http` domain.
      generalDomains: ['http'],
      currentConfig: this.getConfig() as Record<string, unknown>,
      diag: this._diag,
      reader: (own, general): Partial<HttpInstrumentationConfig> => ({
        disableIncomingRequestInstrumentation: own.getBoolean(
          'disable_incoming_request_instrumentation'
        ),
        disableOutgoingRequestInstrumentation: own.getBoolean(
          'disable_outgoing_request_instrumentation'
        ),
        requireParentforIncomingSpans: own.getBoolean(
          'require_parent_for_incoming_spans'
        ),
        requireParentforOutgoingSpans: own.getBoolean(
          'require_parent_for_outgoing_spans'
        ),
        redactedQueryParams: own.getStringArray('redacted_query_params'),
        enableSyntheticSourceDetection: own.getBoolean(
          'enable_synthetic_source_detection'
        ),
        headersToSpanAttributes: {
          client: {
            requestHeaders: general.getStringArray(
              'http.client.request_captured_headers'
            ),
            responseHeaders: general.getStringArray(
              'http.client.response_captured_headers'
            ),
          },
          server: {
            requestHeaders: general.getStringArray(
              'http.server.request_captured_headers'
            ),
            responseHeaders: general.getStringArray(
              'http.server.response_captured_headers'
            ),
          },
        },
      }),
    });

    if (Object.keys(config).length > 0) {
      this.setConfig({ ...this.getConfig(), ...config });
    }
  }

  private _subscribe(name: string, onMessage: dc.ChannelListener) {
    dc.subscribe(name, onMessage);
    this._subscriptions.push([name, onMessage]);
  }

  override disable(): void {
    console.log('XXX disable', )
    if (!this._enabled) {
      return;
    }
    super.disable();

    console.log('XXX unsub', )
    this._subscriptions.forEach(sub => dc.unsubscribe(...sub));
    this._subscriptions.length = 0;
  }

  override enable(): void {
    console.log('XXX enable', );
    if (this._enabled) {
      return;
    }

    // "enabled" handling is currently a bit messy with InstrumentationBase.
    // If constructed with `{enabled: false}`, this `.enable()` is still called,
    // and `this.getConfig().enabled !== this.isEnabled()`, creating confusion.
    //
    // For now, this class will setup for instrumenting if `.enable()` is
    // called, but use `this.getConfig().enabled` to determine if
    // instrumentation should be generated. This covers the more likely common
    // case of config being given at construction time, rather than later via
    // `instance.enable()`, `.disable()`, or `.setConfig()` calls.
    super.enable();

    console.log('XXX sub', );
    const {
      disableOutgoingRequestInstrumentation,
      disableIncomingRequestInstrumentation,
    } = this.getConfig();

    // `enable()` is called by super-class before our ctor. Ensure
    // _subscriptions is initialized.
    this._subscriptions = [];

    if (!disableIncomingRequestInstrumentation) {
      this._subscribe(
        'http.server.request.start',
        this._onHttpServerRequestStart.bind(this) as dc.ChannelListener
      );
      this._subscribe(
        'http.server.response.finish',
        this._onHttpServerResponseFinish.bind(this) as dc.ChannelListener
      );
    }

    if (!disableOutgoingRequestInstrumentation) {
      this._subscribe(
        'http.client.request.created',
        this._onHttpClientRequestCreated.bind(this) as dc.ChannelListener
      );
      this._subscribe(
        'http.client.response.finish',
        this._onHttpClientResponseFinish.bind(this) as dc.ChannelListener
      );
      this._subscribe(
        'http.client.request.error',
        this._onHttpClientRequestError.bind(this) as dc.ChannelListener
      );
    }
  }

  // ---- Server, i.e. incoming request, handling

// XXX
// `ignoreOutgoingRequestHook2`             | `IgnoreOutgoingRequestFunction`            | Function for filtering outgoing requests. HTTP instrumentation will not trace outgoing requests for which the function returns `true`.

  private _onHttpServerRequestStart({
    request,
    response,
    socket,
  }: {
    request: http.IncomingMessage;
    response: TracedServerResponse;
    socket: net.Socket;
    server: http.Server;
  }) {
    console.log('XXX _onHttpServerRequestStart: ', request.url, request.headers.host, (socket as any)?.encrypted);

    const {
      enableSyntheticSourceDetection,
      ignoreIncomingRequestHook,
      redactedQueryParamsServer,
      startIncomingSpanHook,
      requestHook,
      responseHook,
    } = this.getConfig();

    if (typeof ignoreIncomingRequestHook === 'function') {
      try {
        const ignore = ignoreIncomingRequestHook(request);
        if (ignore) {
          // XXX is there a memleak issue if not disposing the returned token?
          //    https://nodejs.org/api/diagnostics_channel.html#boundedchannelwithscopecontext is not clear.
          //    Or does this quickly dispose if not keeping a ref to the token? TOTEST
          context.attach(suppressTracing(context.active()));
          return;
        }
      } catch (hookErr) {
        this._diag.error('caught ignoreIncomingRequestHook error:', hookErr);
      }
    }

    // XXX microtel does earlier parent handling here.
    //    If we are going to end up with a NoopSpan, it could help to avoid some
    //    of the attribute work below.

    const { method, headers } = request;
    const normalizedMethod = normalizeMethod(method);
    // XXX wassup with socket.encrypted: microtel using, but not on Node.js types or docs
    const proto = (socket as any)?.encrypted ? 'https' : 'http';
    const serverAddress = getServerAddress(request, proto);
    const remoteClientAddress = getRemoteClientAddress(request);
    const userAgent = headers['user-agent'];

    const spanAttributes: Attributes = {
      [ATTR_HTTP_REQUEST_METHOD]: normalizedMethod,
      [ATTR_URL_SCHEME]: proto,
      [ATTR_SERVER_ADDRESS]: serverAddress?.host,
      [ATTR_NETWORK_PEER_ADDRESS]: request.socket.remoteAddress,
      [ATTR_NETWORK_PEER_PORT]: request.socket.remotePort,
      [ATTR_NETWORK_PROTOCOL_VERSION]: request.httpVersion,
      [ATTR_USER_AGENT_ORIGINAL]: userAgent,
    };

    // Dev note: Bias towards microtel parsing of `request.url` to attempt to
    // avoid `new URL` for perf.
    const rawUrl = request.url || '/';
    const qIdx = rawUrl.indexOf('?');
    const path = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
    spanAttributes[ATTR_URL_PATH] = path;
    if (qIdx !== -1) {
      spanAttributes[ATTR_URL_QUERY] = redactQueryString(
        new URLSearchParams(rawUrl.slice(qIdx + 1)),
        redactedQueryParamsServer ?? DEFAULT_QUERY_STRINGS_TO_REDACT
      );
    }

    if (remoteClientAddress != null) {
      spanAttributes[ATTR_CLIENT_ADDRESS] = remoteClientAddress;
    }

    if (serverAddress?.port != null) {
      spanAttributes[ATTR_SERVER_PORT] = Number(serverAddress.port);
    }

    // Conditionally required if request method required case normalization.
    if (method !== normalizedMethod) {
      spanAttributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL] = method;
    }

    if (enableSyntheticSourceDetection && userAgent) {
      spanAttributes[ATTR_USER_AGENT_SYNTHETIC_TYPE] =
        getSyntheticType(userAgent);
    }

    if (typeof startIncomingSpanHook === 'function') {
      try {
        const hookAttrs = startIncomingSpanHook(request);
        console.log('XXX hookAttrs from startIncomingSpanHook: ', hookAttrs);
        Object.assign(spanAttributes, hookAttrs);
      } catch {
        // suppress error
      }
    }

    Object.assign(
      spanAttributes,
      this._headerCapture.server.captureRequestHeaders(
        header => request.headers[header]
      )
    );

    // XXX gather metrics attributes to use, see _incomingRequestFunction

    const parentCtx = propagation.extract(ROOT_CONTEXT, request.headers);
    const span = this._startHttpSpan(
      normalizedMethod,
      {
        kind: SpanKind.SERVER,
        attributes: spanAttributes,
      },
      parentCtx
    );

    const rcpMetadata: RPCMetadata = { type: RPCType.HTTP, span };
    const spanCtx = setRPCMetadata(trace.setSpan(parentCtx, span), rcpMetadata);
    context.attach(spanCtx); // XXX need to use this token? not sure
    // XXX bind context to 'request' and 'response'? instr-http does. microtel no,
    //    but not sure if enterWith handles this. TOTEST.

    if (typeof requestHook === 'function') {
      try {
        requestHook(span, request);
      } catch {
        // suppress error
      }
    }
    if (typeof responseHook === 'function') {
      try {
        responseHook(span, response);
      } catch {
        // suppress error
      }
    }

    response[kSpan] = span; // Span-ending handlers remove kSpan to end once.

    // XXX Q: do we need much more for `_onServerResponseError` cases? both a throw in handler, and response.on(errorMonitor)
    // XXX A: yes, we need at least a response.on('close'), see microtel handler
    // XXX HERE
    // Response 'close' without `http.server.response.finish` means the
    // connection was terminated before the response completed.
    // (We expect `response.writableEnded === false`).
    // XXX perf: avoid closure here if possible
    response.on('close', function (this: TracedServerResponse) {
      const span = this[kSpan];
      console.log('XXX server-side response close', !!span);
      if (span == null) return;
      delete this[kSpan];

      // XXX compare microtel onServerResponseClose and instr-http _onServerResponseError
      // microtel:
      // const span = this[kSpan];
      // if (span.endTime === undefined && !this.writableEnded) {
      //   span.setStatus(STATUS_ERROR, 'request closed before response');
      //   span.end();
      // }
      //
      // instr-http:
      // setSpanWithError(span, error);
      // metricAttributes[ATTR_ERROR_TYPE] = error.name;
      // this._closeHttpSpan(span, SpanKind.SERVER, startTime, metricAttributes);
      console.log('XXX server "close": ending span, response.writableEnded=%s (expect false)', response.writableEnded);
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: 'request closed before response',
      });
      span.end();
      // XXX metrics attributes and record metrics
    })
    response.on('end', function (this: TracedServerResponse) {
      console.log('XXX server-side response end: do anything?', !!this[kSpan]);
    })
    response.on(errorMonitor, function (this: TracedServerResponse) {
      console.log('XXX server-side response errorMonitor: do anything?', !!this[kSpan]);
    })
  }

  private _onHttpServerResponseFinish({
    request,
    response,
  }: {
    request: http.IncomingMessage;
    response: TracedServerResponse;
  }) {
    const span = response[kSpan];
    console.log('XXX _onHttpServerResponseFinish:', !!span);
    if (span == null) return;
    delete response[kSpan];

    span.setAttributes(
      this._headerCapture.server.captureResponseHeaders(header =>
        response.getHeader(header)
      )
    );

    const statusCode = response.statusCode;
    span.setAttribute('http.response.status_code', statusCode);

    if (statusCode >= 500) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: `HTTP ${statusCode}`,
      });
      span.setAttribute('error.type', `${statusCode}`);
    }

    const rpcMetadata = getRPCMetadata(context.active());
    if (rpcMetadata?.type === RPCType.HTTP && rpcMetadata.route !== undefined) {
      span.setAttribute(ATTR_HTTP_ROUTE, rpcMetadata.route);
      span.updateName(`${request.method || 'GET'} ${rpcMetadata.route}`);
    }

    const { applyCustomAttributesOnSpan } = this.getConfig();
    if (applyCustomAttributesOnSpan) {
      try {
        applyCustomAttributesOnSpan(span, request, response);
      } catch {
        // suppress error
      }
    }

    span.end();

    // Note: We are *not* disposing the token from the earlier `context.attach()`
    // call. AFAIK, no user code can run in this context after the HTTP server
    // response, so disposing is not needed.
    // XXX Is there a mem leak if this isn't disposed? FWIW, microtel doesn't
    //     use withScope, and doesn't finish with an `enterWith` to restore
    //     starting scope.
  }

  // ---- Client, i.e. outgoing request, handling

  private _onHttpClientRequestCreated({
    request,
  }: {
    request: TracedClientRequest;
  }) {
    console.log('XXX _onHttpClientRequestCreated:', request.method, request.path);
    const {
      enableSyntheticSourceDetection,
      ignoreOutgoingRequestHook2,
      redactedQueryParams,
      requestHook,
      startOutgoingSpanHook2,
    } = this.getConfig();

    // XXX outline microtel
    // - get parent
    // - sampled quick out?
    // - gather attrs, create span, stash on request
    // - limitation if request.headersSet (for Expect), guard
    // - set propagation headers
    // (assumption is no child spans possible, limitation net/dns??, so don't set as current span context)

    // XXX outline instr-http
    // - config.ignoreOutgoingRequestHook
    // - gather attrs
    // - gather metric attrs
    // - create span
    // - inject propagation headers
    // - `context.bind(parentContext, request);`
    //    - Q: do we want this? What is lost if we don't? What is a case where surprise happens for user without this?
    // - setup listener on 'response' for error/span.end handling -> use http.client.response.finish and .error for this
    //    - curious if there are edge case diffs

    if (typeof ignoreOutgoingRequestHook2 === 'function') {
      try {
        const ignore = ignoreOutgoingRequestHook2(request);
        if (ignore) {
          return;
        }
      } catch (hookErr) {
        this._diag.error('caught ignoreIncomingRequestHook error:', hookErr);
      }
    }

    // Perf note: `isTracingSuppressed()` is checked in tracer.startSpan(),
    // after attributes are gathered. Consider a fast path, e.g. for exporter
    // requests that are all suppressed.

    // Note: host/authority/path parsing is adapted from microtel equiv.
    const rawHost = request.getHeader('host');
    const authority =
      typeof rawHost === 'string' ? rawHost : request.host || '';
    const { protocol, host, path } = request;
    const [hostPart, portPart] = splitAuthority(authority);
    const port =
      portPart == null
        ? protocol === 'https:'
          ? 443
          : 80
        : parsePort(portPart);
    let redactedPath = path;
    const qIdx = path.indexOf('?');
    if (qIdx !== -1) {
      redactedPath =
        path.slice(0, qIdx + 1) +
        redactQueryString(
          new URLSearchParams(path.slice(qIdx + 1)),
          redactedQueryParams ?? DEFAULT_QUERY_STRINGS_TO_REDACT,
        );
    }
    const method = request.method;
    const normalizedMethod = normalizeMethod(request.method);
    const userAgent = request.getHeader('user-agent');
    const attributes: Attributes = {
      [ATTR_HTTP_REQUEST_METHOD]: normalizedMethod,
      [ATTR_SERVER_ADDRESS]: host || hostPart,
      [ATTR_SERVER_PORT]: port,
      [ATTR_URL_FULL]: `${protocol}//${authority}${redactedPath}`,
      [ATTR_USER_AGENT_ORIGINAL]: userAgent,
    };
    if (method !== normalizedMethod) {
      attributes[ATTR_HTTP_REQUEST_METHOD_ORIGINAL] = method;
    }
    if (enableSyntheticSourceDetection && userAgent) {
      attributes[ATTR_USER_AGENT_SYNTHETIC_TYPE] = getSyntheticType(userAgent);
    }
    Object.assign(
      attributes,
      this._headerCapture.client.captureRequestHeaders(header =>
        request.getHeader(header)
      )
    );
    if (typeof startOutgoingSpanHook2 === 'function') {
      try {
        const hookAttrs = startOutgoingSpanHook2(request);
        console.log('XXX hookAttrs from startOutgoingSpanHook2: ', hookAttrs);
        Object.assign(attributes, hookAttrs);
      } catch {
        // suppress error
      }
    }

    const parentCtx = context.active();
    const span = this._startHttpSpan(
      normalizedMethod,
      {
        kind: SpanKind.CLIENT,
        attributes,
      },
      parentCtx
    );
    const spanCtx = trace.setSpan(parentCtx, span);

    // Limitation: The channel fires before the headers are flushed, except for
    // `Expect: 100-continue` requests, which flush them while the request is
    // created; those still get a span, but nothing can be injected.
    if (!request.headersSent) {
      propagation.inject(spanCtx, request, {
        set: (req, key, value) => {
          req.setHeader(key, value);
        },
      });
    }

    if (typeof requestHook === 'function') {
      try {
        requestHook(span, request);
      } catch {
        // suppress error
      }
    }

    request[kSpan] = span; // Span-ending handlers remove kSpan to end once.
  }

  private _onHttpClientResponseFinish({
    request,
    response,
  }: {
    request: TracedClientRequest;
    response: http.IncomingMessage;
  }) {
    console.log('XXX _onHttpClientResponseFinish', )
    const span = request[kSpan];
    if (span == null) return;

    const { applyCustomAttributesOnSpan, responseHook } = this.getConfig();

    const { statusCode, socket } = response;
    if (statusCode != null) {
      span.setAttribute('http.response.status_code', statusCode);
      if (statusCode >= 400) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        span.setAttribute(ATTR_ERROR_TYPE, `${statusCode}`);
      }
    }
    span.setAttribute(ATTR_NETWORK_PROTOCOL_VERSION, response.httpVersion);
    if (socket) {
      const { remoteAddress, remotePort } = socket;
      span.setAttribute(ATTR_NETWORK_PEER_ADDRESS, remoteAddress);
      span.setAttribute(ATTR_NETWORK_PEER_PORT, remotePort);
    }
    span.setAttributes(
      this._headerCapture.client.captureResponseHeaders(
        header => response.headers[header]
      )
    );

    if (typeof responseHook === 'function') {
      try {
        responseHook(span, response);
      } catch {
        // suppress error
      }
    }

    // XXX see node docs at https://nodejs.org/api/http.html#httprequesturl-options-callback on events for diff cases.
    // XXX Q is microtel watching 'close' *on the req*? Or just the res?
    // XXX drop 'Traced...' on this? HERE
    response.on('end', () => {
      const span = request[kSpan];
      console.log('XXX client response end', !!span);
      if (!span) return;
      delete request[kSpan];

      // XXX from endHandler instr-http
      // - Do we have test cases for this? response.aborted is deprecated for a long while
      // - Can we detect intention AbortSignal abort?
      //   see https://opentelemetry.io/docs/specs/semconv/http/http-spans/#status to avoid error on intentional abort
      //
      // if (response.aborted && !response.complete) {
      //   status = { code: SpanStatusCode.ERROR };
      //   span.setStatus(status);
      // }

      if (applyCustomAttributesOnSpan) {
        try {
          applyCustomAttributesOnSpan(span, request, response);
        } catch {
          // suppress error
        }
      }

      // XXX _closeHttpSpan: record metrics
      console.log('XXX client response end: span.end()', );
      span.end();
    });

    response.on('close', () => {
      const span = request[kSpan];
      console.log('XXX client response close', !!span);
      if (!span) return;
      delete request[kSpan];

      console.log('XXX is handling client "close" always an abort? if so, error status?');
      // XXX set error status, likely
      span.end();
    });
    // XXX want/need on(errorMonitor)? See _traceClientRequest
    //      Or does _onHttpClientRequestError diagch handler get these?
  }

  private _onHttpClientRequestError({
    request,
    error,
  }: {
    request: TracedClientRequest;
    error: Error;
  }) {
    const span = request[kSpan];
    console.log('XXX _onHttpClientRequestError', !!span)
    if (span == null) return;
    delete request[kSpan];

    // XXX default to `|| 'Error'` here matches microtel, diff from instr-http
    span.setAttribute('error.type', error?.name || 'Error');
    span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
    span.recordException(error);
    span.end();
  }

  // XXX ----------



  private _startHttpSpan(
    name: string,
    options: SpanOptions,
    ctx = context.active()
  ) {
    // XXX PERF split this, or pass in requireParent, getConfig() once, etc. Drop default ctx.

    // If a parent is required but not present, we use a `NonRecordingSpan` to
    // still propagate context without recording it.
    const requireParent =
      options.kind === SpanKind.CLIENT
        ? this.getConfig().requireParentforOutgoingSpans
        : this.getConfig().requireParentforIncomingSpans;

    let span: Span;
    const currentSpan = trace.getSpan(ctx);

    if (
      requireParent === true &&
      (!currentSpan || !trace.isSpanContextValid(currentSpan.spanContext()))
    ) {
      span = trace.wrapSpanContext(INVALID_SPAN_CONTEXT);
    } else if (requireParent === true && currentSpan?.spanContext().isRemote) {
      span = currentSpan;
    } else {
      span = this.tracer.startSpan(name, options, ctx);
    }
    return span;
  }

  private _createHeaderCapture() {
    const config = this.getConfig();

    return {
      client: {
        captureRequestHeaders: headerCapture(
          'request',
          config.headersToSpanAttributes?.client?.requestHeaders ?? []
        ),
        captureResponseHeaders: headerCapture(
          'response',
          config.headersToSpanAttributes?.client?.responseHeaders ?? []
        ),
      },
      server: {
        captureRequestHeaders: headerCapture(
          'request',
          config.headersToSpanAttributes?.server?.requestHeaders ?? []
        ),
        captureResponseHeaders: headerCapture(
          'response',
          config.headersToSpanAttributes?.server?.responseHeaders ?? []
        ),
      },
    };
  }
}

/**
 * Utilities adapted from microtel.
 * XXX copyright, license
 */

// Splits an authority (a Host or :authority value) into host and port.
// The port is null when the authority omits it, meaning the scheme
// default. Consecutive requests usually carry the same authority, so the
// last one and its parts are kept.
let lastAuthority: string;
let lastAuthorityParts: [string, string | null];

function splitAuthority(authority: string): [string, string | null] {
  if (authority === lastAuthority) return lastAuthorityParts;
  lastAuthority = authority;
  return (lastAuthorityParts = splitAuthorityUncached(authority));
}

function splitAuthorityUncached(authority: string): [string, string | null] {
  if (authority.startsWith('[')) {
    // IPv6 literal: the port, if any, follows the closing bracket.
    const hostEnd = authority.indexOf(']');
    if (hostEnd !== -1) {
      const rest = authority.slice(hostEnd + 1);
      return [
        authority.slice(0, hostEnd + 1),
        rest.startsWith(':') ? rest.slice(1) : null,
      ];
    }
  }
  const colon = authority.lastIndexOf(':');
  if (colon === -1) return [authority, null];
  return [authority.slice(0, colon), authority.slice(colon + 1)];
}

// A port is recorded only when it is a decimal number in the TCP range.
// Anything else came from a malformed header, and as a number it could
// export as NaN, Infinity, or a rounded value.
function parsePort(port: string) {
  if (!/^\d+$/.test(port)) return undefined;
  const number = Number(port);
  return number <= 65535 ? number : undefined;
}
