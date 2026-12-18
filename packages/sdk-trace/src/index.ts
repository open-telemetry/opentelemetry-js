/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

export { StackContextManager } from './StackContextManager';
export { TracerProvider } from './TracerProvider';
export { BatchSpanProcessor, RandomIdGenerator } from '#platform';
export { ConsoleSpanExporter } from './export/ConsoleSpanExporter';
export { InMemorySpanExporter } from './export/InMemorySpanExporter';
export type { ReadableSpan } from './export/ReadableSpan';
export { SimpleSpanProcessor } from './export/SimpleSpanProcessor';
export type { SpanExporter } from './export/SpanExporter';
export { NoopSpanProcessor } from './export/NoopSpanProcessor';
export {
  AlwaysOffSampler,
  createAlwaysOffSampler,
} from './sampler/AlwaysOffSampler';
export {
  AlwaysOnSampler,
  createAlwaysOnSampler,
} from './sampler/AlwaysOnSampler';
export { createAlwaysRecordSampler } from './sampler/AlwaysRecordSampler';
export {
  ParentBasedSampler,
  createParentBasedSampler,
  type ParentBasedSamplerOptions,
} from './sampler/ParentBasedSampler';
export {
  TraceIdRatioBasedSampler,
  createTraceIdRatioBasedSampler,
} from './sampler/TraceIdRatioBasedSampler';
export { SamplingDecision } from './Sampler';
export type { Sampler, SamplingResult } from './Sampler';
export type { Span } from './Span';
export type { SpanProcessor } from './SpanProcessor';
export type { TimedEvent } from './TimedEvent';
export type {
  BatchSpanProcessorOptions,
  BatchSpanProcessorBrowserOptions,
  ForceFlushOptions,
  SimpleSpanProcessorOptions,
  SpanLimits,
  SpanProcessorOptions,
  TracerConfig,
  TracerConfigurator,
  TracerProviderOptions,
} from './types';
export type { IdGenerator } from './IdGenerator';
