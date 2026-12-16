/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

// XXX
// export { XXXHttpInstrumentation as HttpInstrumentation } from './http';
export { HttpInstrumentation } from './http-diagch';
export type {
  HttpCustomAttributeFunction,
  HttpInstrumentationConfig,
  HttpRequestCustomAttributeFunction,
  HttpResponseCustomAttributeFunction,
  IgnoreIncomingRequestFunction,
  IgnoreOutgoingRequestFunction,
  StartIncomingSpanCustomAttributeFunction,
  StartOutgoingSpanCustomAttributeFunction,
} from './types';
