/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/// <reference types="node" preserve="true" />

import type { Span, Attributes } from '@opentelemetry/api';
import type {
  ClientRequest,
  IncomingMessage,
  ServerResponse,
  RequestOptions,
} from 'http';
import type { InstrumentationConfig } from '@opentelemetry/instrumentation';

export interface HttpCustomAttributeFunction {
  (
    span: Span,
    request: ClientRequest | IncomingMessage,
    response: IncomingMessage | ServerResponse
  ): void;
}

/**
 * Called with each incoming request. Return `true` to skip creating a server
 * span for that request.
 */
export interface IgnoreIncomingRequestFunction {
  (request: IncomingMessage): boolean;
}

/**
 * @deprecated
 */
export interface IgnoreOutgoingRequestFunction {
  (request: RequestOptions): boolean;
}

/**
 * Called with each outgoing request.
 * Return `true` to skip creating a client span for that request.
 */
export interface IgnoreOutgoingRequestFunction2 {
  (request: ClientRequest): boolean;
}

/**
 * Called with the active span and request before the request is handled.
 */
export interface HttpRequestCustomAttributeFunction {
  (span: Span, request: ClientRequest | IncomingMessage): void;
}

/**
 * Called with the active span and response before the response is handled.
 */
export interface HttpResponseCustomAttributeFunction {
  (span: Span, response: IncomingMessage | ServerResponse): void;
}

/**
 * Called before an incoming request span is started. Returned attributes are
 * added to the new server span.
 */
export interface StartIncomingSpanCustomAttributeFunction {
  (request: IncomingMessage): Attributes;
}

/**
 * @deprecated
 */
export interface StartOutgoingSpanCustomAttributeFunction {
  (request: RequestOptions): Attributes;
}

/**
 * Called before an outgoing request span is started.
 * Returned attributes are added to the new client span.
 */
export interface StartOutgoingSpanCustomAttributeFunction2 {
  (request: ClientRequest): Attributes;
}

/**
 * Options available for the HTTP instrumentation (see [documentation](https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/opentelemetry-instrumentation-http#http-instrumentation-options))
 */
export interface HttpInstrumentationConfig extends InstrumentationConfig {
  /** Do not trace incoming requests for which this function returns `true`. */
  ignoreIncomingRequestHook?: IgnoreIncomingRequestFunction;
  /** @deprecated This option has been removed. Use `ignoreOutgoingRequestHook2. */
  ignoreOutgoingRequestHook?: IgnoreOutgoingRequestFunction;
  /** Do not trace outgoing requests for which this function returns `true`. */
  ignoreOutgoingRequestHook2?: IgnoreOutgoingRequestFunction2;
  /** If set to true, incoming requests will not be instrumented at all. */
  disableIncomingRequestInstrumentation?: boolean;
  /** If set to true, outgoing requests will not be instrumented at all. */
  disableOutgoingRequestInstrumentation?: boolean;
  /** Function for adding custom attributes after response is handled */
  applyCustomAttributesOnSpan?: HttpCustomAttributeFunction;
  /** Function for adding custom attributes before request is handled */
  requestHook?: HttpRequestCustomAttributeFunction;
  /** Function for adding custom attributes before response is handled */
  responseHook?: HttpResponseCustomAttributeFunction;
  /** Function for adding custom attributes before a span is started in incomingRequest */
  startIncomingSpanHook?: StartIncomingSpanCustomAttributeFunction;
  /** @deprecated This option has been removed. Use `startOutgoingSpanHook2. */
  startOutgoingSpanHook?: StartOutgoingSpanCustomAttributeFunction;
  /** Function for adding custom attributes before a span is started in outgoingRequest */
  startOutgoingSpanHook2?: StartOutgoingSpanCustomAttributeFunction2;
  /** Require parent to create span for outgoing requests */
  requireParentforOutgoingSpans?: boolean;
  /** Require parent to create span for incoming requests */
  requireParentforIncomingSpans?: boolean;
  /** Map the following HTTP headers to span attributes. */
  headersToSpanAttributes?: {
    client?: { requestHeaders?: string[]; responseHeaders?: string[] };
    server?: { requestHeaders?: string[]; responseHeaders?: string[] };
  };
  /**
   * Enable automatic population of synthetic source type based on the user-agent header
   * @experimental
   **/
  enableSyntheticSourceDetection?: boolean;
  /**
   * [Optional] Query parameters to redact on outgoing (client) spans.
   * Use this to specify custom query strings that contain sensitive information.
   * These will replace/overwrite the default query strings that are to be redacted.
   * When omitted, defaults to a built-in list of known sensitive parameter
   * names; see the package README for the current list.
   * Set to an empty array to disable client-side query parameter redaction entirely.
   * @experimental
   */
  redactedQueryParams?: string[];
  /**
   * [Optional] Query parameters to redact on incoming (server) spans.
   * When omitted, defaults to a built-in list of known sensitive parameter
   * names; see the package README for the current list.
   * Set to an empty array to disable server-side query parameter redaction entirely.
   * @experimental
   */
  redactedQueryParamsServer?: string[];
}
