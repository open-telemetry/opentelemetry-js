/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { globalErrorHandler } from '@opentelemetry/core';

/**
 * Calls every function and waits until all returned promises have settled, so
 * that one failure, synchronous or asynchronous, does not cut the others short.
 *
 * Rejects with the first failure in call order. Any further failures are
 * passed to the global error handler.
 */
export async function settleAll(
  fns: ReadonlyArray<() => Promise<unknown>>
): Promise<void> {
  const results = await Promise.allSettled(fns.map(callSafely));
  let failure: PromiseRejectedResult | undefined;
  for (const result of results) {
    if (result.status === 'fulfilled') {
      continue;
    }
    if (failure === undefined) {
      failure = result;
    } else {
      globalErrorHandler(result.reason);
    }
  }
  if (failure !== undefined) {
    throw failure.reason;
  }
}

function callSafely(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    return fn();
  } catch (err) {
    return Promise.reject(err);
  }
}
