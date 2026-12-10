/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Attributes, ContextManager } from '@opentelemetry/api';
import type { TextMapPropagator } from '@opentelemetry/api';
import type { Instrumentation } from '@opentelemetry/instrumentation';
import type { Resource, ResourceDetector } from '@opentelemetry/resources';
import type { ConfigurationModel } from '@opentelemetry/sdk-config';
import type {
  LogRecordLimits,
  LogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import type { IMetricReader, ViewOptions } from '@opentelemetry/sdk-metrics';
import type {
  Sampler,
  SpanExporter,
  SpanLimits,
  SpanProcessor,
  IdGenerator,
} from '@opentelemetry/sdk-trace';
import type { ComponentProviderRegistry } from './component-provider';

export interface NodeSDKConfiguration {
  /**
   * Configure the 'service.name' attribute.
   */
  serviceName?: string;
  /**
   * Custom resource to attach to telemetry.
   * If used, it is recommended to merge with the default resource via:
   *
   *     resource: defaultResource().merge(
   *       resourceFromAttributes({ foo: 'bar' })
   *     )
   */
  resource: Resource;
  /**
   * Configure resource detectors.
   * If not specified, then detectors will be determined from the
   * `OTEL_NODE_RESOURCE_DETECTORS` environment variable.
   */
  resourceDetectors: Array<ResourceDetector>;
  /**
   * Detect resource attributes using the configured resource detectors.
   * Default true.
   */
  autoDetectResources: boolean;

  /**
   * Defaults to `AsyncLocalStorageContextManager`.
   */
  contextManager: ContextManager;

  /**
   * Use a custom propagator.
   * Defaults to using `W3CTraceContextPropagator` and `W3CBaggagePropagator`
   * propagators (merged with a `CompositePropagator`).
   */
  textMapPropagator: TextMapPropagator | null;

  /**
   * Configure span processors.
   * If not provided, then `OTEL_TRACES_EXPORTER` is used.
   */
  spanProcessors?: SpanProcessor[];
  /**
   * Configure an exporter for traces.
   * This is only used if `spanProcessors` is not specified.
   * If given, this will be used with a `BatchSpanProcessor`.
   */
  traceExporter: SpanExporter;
  spanLimits: SpanLimits;
  /**
   * Configure a trace sampler.
   * If not specified the `OTEL_TRACES_SAMPLER` and `OTEL_TRACES_SAMPLER_ARG`
   * envvars will be used.
   */
  sampler: Sampler;
  idGenerator: IdGenerator;

  /**
   * Configure MetricReaders.
   * If not provided, then `OTEL_METRICS_EXPORTER` is used.
   */
  metricReaders?: IMetricReader[];
  views: ViewOptions[];

  /**
   * Configure LogRecord processors.
   * If not provided, then `OTEL_LOGS_EXPORTER` is used.
   */
  logRecordProcessors?: LogRecordProcessor[];

  /**
   * If not provided, *no* instrumentations are enabled.
   */
  instrumentations: (Instrumentation | Instrumentation[])[];
}

export interface StartSdkFromConfigOptions {
  /**
   * Note: This option is not available when calling `startNodeSdk()`.
   * A declarative config file path is provided by the `OTEL_CONFIG_FILE`
   * environment variable.
   */
  configFile: string;

  /**
   * One or more component provider registries.
   *
   * These are a mapping of `componentType -> name -> provider function`
   * where the `name` is a name used in a declarative config file. For example:
   *    { LogRecordProcessor: { my_custom_processor: () => new MyProcessor() } }
   *
   * It is an error if multiple registries provide for the same componentType
   * and name. Built-in providers cannot be overridden -- attempting to do so
   * will throw.
   */
  componentProviderRegistries?: ComponentProviderRegistry[];

  /**
   * A function invoked after declarative config is parsed, to allow
   * customization of the config.
   *
   * The Declarative Config philosophy is WYSIWYG. This customization function
   * should not be used to defeat that. Explicit config is preferred.
   * https://github.com/open-telemetry/opentelemetry-configuration/blob/main/CONTRIBUTING.md#what-you-see-is-what-you-get
   *
   * An example use case is for an OpenTelemetry Distribution to automatically
   * add [telemetry.distro](https://opentelemetry.io/docs/specs/semconv/registry/entities/telemetry/#telemetry-distro)
   * attributes via a resource detector.
   *
   * It is the responsibility of the caller that the `config` remain valid.
   */
  customizeConfig?: (config: ConfigurationModel) => void;

  /**
   * Custom ContextManager to use instead of the default
   * `AsyncLocalStorageContextManager`. Pass `null` to skip registering a
   * global ContextManager (e.g., to preserve an already registered one).
   */
  contextManager?: ContextManager | null;

  /**
   * If not provided, *no* instrumentations are enabled.
   */
  instrumentations?: (Instrumentation | Instrumentation[])[];
}

export interface StartSdkFromEnvOptions {
  /**
   * The SDK diagnostic log level.
   * If not provided, OTEL_LOG_LEVEL will be used, else default to "info".
   * Accepted values (case-insensitive) are: "all", "verbose", "debug",
   * "info", "warn", "error", "none".
   */
  logLevel?: string;

  // Propagation
  /**
   * Configure propagators.
   * https://opentelemetry.io/docs/concepts/context-propagation/#propagation
   *
   * If an array is provided, it must contain at least one entry.
   * Pass an empty array to have no propagators.
   * If not provided, then `OTEL_PROPAGATORS` is used.
   */
  propagators?: TextMapPropagator[];

  // Resource
  /**
   * A set of attributes to include in the Resource. These are a higher
   * priority than attributes from other sources (detectors,
   * `OTEL_RESOURCE_ATTRIBUTES`).
   */
  resourceAttributes?: Attributes;
  /**
   * An array of resource detectors to use.
   * Pass an empty array to have no detectors.
   * If not specified `OTEL_NODE_RESOURCE_DETECTORS` will be used.
   * Default set: 'service'
   * Available detectors:
   * - 'service': sets `service.name` from `OTEL_SERVICE_NAME`, sets `service.instance.id`
   * - 'host': provides `host.*` and `os.*` attributes
   * - 'process': provides `process.*` attributes
   *
   * Differences with `new NodeSDK()`:
   * - The default set of detectors is different and detector names have changed.
   * - The `OTEL_RESOURCE_ATTRIBUTES` envvar is now *always* read. This is no
   *   longer tied to the set of detectors.
   */
  resourceDetectors?: ResourceDetector[] | null;
  /**
   * Set the base resource (i.e., the lowest priority attributes) to use for
   * Resource gathering. For example, to disable all default attributes
   * use `emptyResource()` from the `@opentelemetry/resources` package.
   *
   * WARNING: This option should rarely be used.  Most users want to use
   * `resourceAttributes` instead.  Overriding the base resource can result in
   * telemetry not including the default attributes defined by the spec. These
   * can be important for telemetry analysis.
   * https://opentelemetry.io/docs/specs/semconv/resource/#semantic-attributes-with-sdk-provided-default-value
   */
  baseResource?: Resource;

  // Traces
  /**
   * Configure span processors.
   * Pass an empty array to disable tracing (no TracerProvider).
   * If not provided, then `OTEL_TRACES_EXPORTER` is used.
   */
  spanProcessors?: SpanProcessor[];
  /**
   * Provide a tracing Sampler.
   * See the following for some available samplers:
   * - https://github.com/open-telemetry/opentelemetry-js/tree/main/packages/sdk-trace#built-in-samplers
   * - https://github.com/open-telemetry/opentelemetry-js/tree/main/experimental/packages/sampler-composite
   * If not provided `OTEL_TRACES_SAMPLER*` envvars are used.
   */
  sampler?: Sampler;
  /**
   * Provide a custom IdGenerator for generating trace and span IDs.
   * Defaults to `RandomIdGenerator` if not provided.
   */
  idGenerator?: IdGenerator;
  /**
   * Provide all or a subset of available span limits. The given object is
   * merged with limit values read from the environment:
   * https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#attribute-limits
   */
  spanLimits?: SpanLimits;

  // Metrics
  /**
   * Configure MetricReaders.
   * Pass an empty array to disable metrics (no MeterProvider).
   * If not provided, then `OTEL_METRICS_EXPORTER` is used.
   */
  metricReaders?: IMetricReader[];
  views?: ViewOptions[];

  // Logs
  /**
   * Configure LogRecord processors.
   * Pass an empty array to disable logging (no LoggerProvider).
   * If not provided, then `OTEL_LOGS_EXPORTER` is used.
   */
  logRecordProcessors?: LogRecordProcessor[];
  /**
   * Provide all or a subset of available LogRecord limits. The given object is
   * merged with limit values read from the environment:
   * https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#attribute-limits
   */
  logRecordLimits?: LogRecordLimits;

  /**
   * Custom ContextManager to use instead of the default
   * `AsyncLocalStorageContextManager`. Pass `null` to skip registering a
   * global ContextManager (e.g., to preserve an already registered one).
   */
  contextManager?: ContextManager | null;

  /**
   * If not provided, *no* instrumentations are enabled.
   */
  instrumentations?: (Instrumentation | Instrumentation[])[];
}

/**
 * Options for starting a Node SDK with `startNodeSdk()`.
 *
 * 1. If starting from a declarative config file, then most params are *not*
 *    supported. For example, you may not pass in a custom SpanProcessor
 *    or metric View -- those must be defined in the YAML config file.
 *    See `StartSdkFromConfigOptions`.
 * 2. Otherwise, we say the SDK is being started "from env" (environment
 *    variables). All params are optional. Reasonable defaults will be
 *    used, using `OTEL_*` envvars per the spec:
 *      https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/
 *    plus some Node.js-specific `OTEL_NODE_*` envvars.
 *    See `StartSdkFromEnvOptions`.
 */
export type StartSdkOptions =
  StartSdkFromEnvOptions | Omit<StartSdkFromConfigOptions, 'configFile'>;
