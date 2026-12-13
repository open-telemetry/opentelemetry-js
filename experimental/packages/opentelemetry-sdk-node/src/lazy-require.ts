/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/consistent-type-imports */

/**
 * Lazy module loaders to avoid eagerly loading unused exporters, propagators,
 * and declarative configuration dependencies at startup.
 */

export function loadSdkConfig(): typeof import('@opentelemetry/sdk-config') {
  return require('@opentelemetry/sdk-config');
}

export function loadOtlpExporterBase(): typeof import('@opentelemetry/otlp-exporter-base') {
  return require('@opentelemetry/otlp-exporter-base');
}

export function loadOtlpGrpcExporterBase(): typeof import('@opentelemetry/otlp-grpc-exporter-base') {
  return require('@opentelemetry/otlp-grpc-exporter-base');
}

export function loadOtlpHttpLogExporter(): typeof import('@opentelemetry/exporter-logs-otlp-http') {
  return require('@opentelemetry/exporter-logs-otlp-http');
}

export function loadOtlpGrpcLogExporter(): typeof import('@opentelemetry/exporter-logs-otlp-grpc') {
  return require('@opentelemetry/exporter-logs-otlp-grpc');
}

export function loadOtlpProtoLogExporter(): typeof import('@opentelemetry/exporter-logs-otlp-proto') {
  return require('@opentelemetry/exporter-logs-otlp-proto');
}

export function loadOtlpHttpMetricExporter(): typeof import('@opentelemetry/exporter-metrics-otlp-http') {
  return require('@opentelemetry/exporter-metrics-otlp-http');
}

export function loadOtlpGrpcMetricExporter(): typeof import('@opentelemetry/exporter-metrics-otlp-grpc') {
  return require('@opentelemetry/exporter-metrics-otlp-grpc');
}

export function loadOtlpProtoMetricExporter(): typeof import('@opentelemetry/exporter-metrics-otlp-proto') {
  return require('@opentelemetry/exporter-metrics-otlp-proto');
}

export function loadOtlpHttpTraceExporter(): typeof import('@opentelemetry/exporter-trace-otlp-http') {
  return require('@opentelemetry/exporter-trace-otlp-http');
}

export function loadOtlpGrpcTraceExporter(): typeof import('@opentelemetry/exporter-trace-otlp-grpc') {
  return require('@opentelemetry/exporter-trace-otlp-grpc');
}

export function loadOtlpProtoTraceExporter(): typeof import('@opentelemetry/exporter-trace-otlp-proto') {
  return require('@opentelemetry/exporter-trace-otlp-proto');
}

export function loadZipkinExporter(): typeof import('@opentelemetry/exporter-zipkin') {
  return require('@opentelemetry/exporter-zipkin');
}

export function loadPrometheusExporter(): typeof import('@opentelemetry/exporter-prometheus') {
  return require('@opentelemetry/exporter-prometheus');
}

export function loadB3Propagator(): typeof import('@opentelemetry/propagator-b3') {
  return require('@opentelemetry/propagator-b3');
}
