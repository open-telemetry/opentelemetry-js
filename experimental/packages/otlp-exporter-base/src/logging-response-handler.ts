/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import { diag } from '@opentelemetry/api';
import type { IOtlpResponseHandler } from './response-handler';

function isPartialSuccessResponse(
  response: unknown
): response is { partialSuccess: Record<string, unknown> } {
  if (response == null || typeof response !== 'object') {
    return false;
  }
  const partialSuccess = (response as { partialSuccess?: unknown })
    .partialSuccess;
  return (
    partialSuccess != null &&
    typeof partialSuccess === 'object' &&
    !Array.isArray(partialSuccess)
  );
}

/**
 * Default response handler that logs a partial success to the console.
 */
export function createLoggingPartialSuccessResponseHandler<
  T,
>(): IOtlpResponseHandler<T> {
  return {
    handleResponse(response: T) {
      // Partial success MUST never be an empty object according the specification
      // see https://opentelemetry.io/docs/specs/otlp/#partial-success
      if (
        !isPartialSuccessResponse(response) ||
        Object.keys(response.partialSuccess).length === 0
      ) {
        return;
      }
      diag.warn(
        'Received Partial Success response:',
        JSON.stringify(response.partialSuccess)
      );
    },
  };
}
