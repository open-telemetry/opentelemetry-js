/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Context } from '@opentelemetry/api';
import { globalErrorHandler } from '@opentelemetry/core';
import type { ReadableSpan } from './export/ReadableSpan';
import type { Span } from './Span';
import type { SpanProcessor } from './SpanProcessor';
import { settleAll } from './settleAll';

/**
 * Implementation of the {@link SpanProcessor} that simply forwards all
 * received events to a list of {@link SpanProcessor}s.
 */
export class MultiSpanProcessor implements SpanProcessor {
  private readonly _spanProcessors: SpanProcessor[];
  constructor(spanProcessors: SpanProcessor[]) {
    this._spanProcessors = spanProcessors;
  }

  forceFlush(): Promise<void> {
    return settleAll(
      this._spanProcessors.map(
        spanProcessor => () => spanProcessor.forceFlush()
      )
    ).catch(error => {
      globalErrorHandler(
        error || new Error('MultiSpanProcessor: forceFlush failed')
      );
    });
  }

  onStart(span: Span, context: Context): void {
    for (const spanProcessor of this._spanProcessors) {
      try {
        spanProcessor.onStart(span, context);
      } catch (error) {
        globalErrorHandler(error);
      }
    }
  }

  onEnding(span: Span): void {
    for (const spanProcessor of this._spanProcessors) {
      try {
        spanProcessor.onEnding?.(span);
      } catch (error) {
        globalErrorHandler(error);
      }
    }
  }

  onEnd(span: ReadableSpan): void {
    for (const spanProcessor of this._spanProcessors) {
      try {
        spanProcessor.onEnd(span);
      } catch (error) {
        globalErrorHandler(error);
      }
    }
  }

  shutdown(): Promise<void> {
    return settleAll(
      this._spanProcessors.map(spanProcessor => () => spanProcessor.shutdown())
    );
  }
}
