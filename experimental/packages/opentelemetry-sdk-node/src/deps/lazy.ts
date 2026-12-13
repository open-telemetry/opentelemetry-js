/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/consistent-type-imports */

/**
 * CommonJS variant of `#deps`, selected by the `require` condition in
 * package.json#imports.
 *
 * Each optional dependency is loaded with `require()` the first time it is
 * needed, so exporters, propagators and declarative-config machinery that the
 * application never selects are never loaded.
 *
 * The ESM build uses ./eager.ts instead: from ESM a synchronous lazy load would
 * need `createRequire`, which loads a second (CommonJS) copy of each package
 * and hides the dependency from bundlers.
 *
 * Each loader's type lists only the members sdk-node uses, so the ESM variant
 * can import those members by name and bundlers can tree-shake the rest.
 */

export type SdkConfigDeps = Pick<
  typeof import('@opentelemetry/sdk-config'),
  | 'createConfigProvider'
  | 'mergeHeadersConfig'
  | 'mergePropagatorCompositeConfig'
  | 'mergeResourceAttributesConfig'
  | 'parseConfigFile'
>;
export function loadSdkConfig(): SdkConfigDeps {
  return require('@opentelemetry/sdk-config');
}

export type OtlpExporterBaseDeps = Pick<
  typeof import('@opentelemetry/otlp-exporter-base'),
  'CompressionAlgorithm'
>;
export function loadOtlpExporterBase(): OtlpExporterBaseDeps {
  return require('@opentelemetry/otlp-exporter-base');
}

export type OtlpGrpcExporterBaseDeps = Pick<
  typeof import('@opentelemetry/otlp-grpc-exporter-base'),
  'createEmptyMetadata' | 'createInsecureCredentials' | 'createSslCredentials'
>;
export function loadOtlpGrpcExporterBase(): OtlpGrpcExporterBaseDeps {
  return require('@opentelemetry/otlp-grpc-exporter-base');
}

export type OtlpHttpLogExporterDeps = Pick<
  typeof import('@opentelemetry/exporter-logs-otlp-http'),
  'OTLPLogExporter'
>;
export function loadOtlpHttpLogExporter(): OtlpHttpLogExporterDeps {
  return require('@opentelemetry/exporter-logs-otlp-http');
}

export type OtlpGrpcLogExporterDeps = Pick<
  typeof import('@opentelemetry/exporter-logs-otlp-grpc'),
  'OTLPLogExporter'
>;
export function loadOtlpGrpcLogExporter(): OtlpGrpcLogExporterDeps {
  return require('@opentelemetry/exporter-logs-otlp-grpc');
}

export type OtlpProtoLogExporterDeps = Pick<
  typeof import('@opentelemetry/exporter-logs-otlp-proto'),
  'OTLPLogExporter'
>;
export function loadOtlpProtoLogExporter(): OtlpProtoLogExporterDeps {
  return require('@opentelemetry/exporter-logs-otlp-proto');
}

export type OtlpHttpMetricExporterDeps = Pick<
  typeof import('@opentelemetry/exporter-metrics-otlp-http'),
  'AggregationTemporalityPreference' | 'OTLPMetricExporter'
>;
export function loadOtlpHttpMetricExporter(): OtlpHttpMetricExporterDeps {
  return require('@opentelemetry/exporter-metrics-otlp-http');
}

export type OtlpGrpcMetricExporterDeps = Pick<
  typeof import('@opentelemetry/exporter-metrics-otlp-grpc'),
  'OTLPMetricExporter'
>;
export function loadOtlpGrpcMetricExporter(): OtlpGrpcMetricExporterDeps {
  return require('@opentelemetry/exporter-metrics-otlp-grpc');
}

export type OtlpProtoMetricExporterDeps = Pick<
  typeof import('@opentelemetry/exporter-metrics-otlp-proto'),
  'OTLPMetricExporter'
>;
export function loadOtlpProtoMetricExporter(): OtlpProtoMetricExporterDeps {
  return require('@opentelemetry/exporter-metrics-otlp-proto');
}

export type OtlpHttpTraceExporterDeps = Pick<
  typeof import('@opentelemetry/exporter-trace-otlp-http'),
  'OTLPTraceExporter'
>;
export function loadOtlpHttpTraceExporter(): OtlpHttpTraceExporterDeps {
  return require('@opentelemetry/exporter-trace-otlp-http');
}

export type OtlpGrpcTraceExporterDeps = Pick<
  typeof import('@opentelemetry/exporter-trace-otlp-grpc'),
  'OTLPTraceExporter'
>;
export function loadOtlpGrpcTraceExporter(): OtlpGrpcTraceExporterDeps {
  return require('@opentelemetry/exporter-trace-otlp-grpc');
}

export type OtlpProtoTraceExporterDeps = Pick<
  typeof import('@opentelemetry/exporter-trace-otlp-proto'),
  'OTLPTraceExporter'
>;
export function loadOtlpProtoTraceExporter(): OtlpProtoTraceExporterDeps {
  return require('@opentelemetry/exporter-trace-otlp-proto');
}

export type ZipkinExporterDeps = Pick<
  typeof import('@opentelemetry/exporter-zipkin'),
  'ZipkinExporter'
>;
export function loadZipkinExporter(): ZipkinExporterDeps {
  return require('@opentelemetry/exporter-zipkin');
}

export type PrometheusExporterDeps = Pick<
  typeof import('@opentelemetry/exporter-prometheus'),
  'PrometheusExporter'
>;
export function loadPrometheusExporter(): PrometheusExporterDeps {
  return require('@opentelemetry/exporter-prometheus');
}

export type B3PropagatorDeps = Pick<
  typeof import('@opentelemetry/propagator-b3'),
  'B3InjectEncoding' | 'B3Propagator'
>;
export function loadB3Propagator(): B3PropagatorDeps {
  return require('@opentelemetry/propagator-b3');
}
