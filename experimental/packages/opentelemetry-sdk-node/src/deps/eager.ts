/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * ESM variant of `#deps`, selected by the `default` condition in
 * package.json#imports.
 *
 * ESM has no synchronous lazy import, so every optional dependency is imported
 * statically here. That keeps a single (ESM) copy of each package in memory
 * and keeps the dependencies visible to bundlers. The CommonJS build uses
 * ./lazy.ts, which defers loading until a dependency is selected.
 *
 * Each loader is a separate function that imports members by name, so a
 * bundler can drop the loaders, and the packages behind them, that the
 * application never reaches. Return types come from ./lazy.ts, and
 * test/deps.test.ts checks that both files export the same loaders.
 */

import {
  createConfigProvider,
  mergeHeadersConfig,
  mergePropagatorCompositeConfig,
  mergeResourceAttributesConfig,
  parseConfigFile,
} from '@opentelemetry/sdk-config';
import { CompressionAlgorithm } from '@opentelemetry/otlp-exporter-base';
import {
  createEmptyMetadata,
  createInsecureCredentials,
  createSslCredentials,
} from '@opentelemetry/otlp-grpc-exporter-base';
import { OTLPLogExporter as OtlpHttpLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPLogExporter as OtlpGrpcLogExporter } from '@opentelemetry/exporter-logs-otlp-grpc';
import { OTLPLogExporter as OtlpProtoLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import {
  AggregationTemporalityPreference,
  OTLPMetricExporter as OtlpHttpMetricExporter,
} from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPMetricExporter as OtlpGrpcMetricExporter } from '@opentelemetry/exporter-metrics-otlp-grpc';
import { OTLPMetricExporter as OtlpProtoMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter as OtlpHttpTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { OTLPTraceExporter as OtlpGrpcTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { OTLPTraceExporter as OtlpProtoTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { ZipkinExporter } from '@opentelemetry/exporter-zipkin';
import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { B3InjectEncoding, B3Propagator } from '@opentelemetry/propagator-b3';
import type * as LazyDeps from './lazy';

export function loadSdkConfig(): LazyDeps.SdkConfigDeps {
  return {
    createConfigProvider,
    mergeHeadersConfig,
    mergePropagatorCompositeConfig,
    mergeResourceAttributesConfig,
    parseConfigFile,
  };
}

export function loadOtlpExporterBase(): LazyDeps.OtlpExporterBaseDeps {
  return { CompressionAlgorithm };
}

export function loadOtlpGrpcExporterBase(): LazyDeps.OtlpGrpcExporterBaseDeps {
  return {
    createEmptyMetadata,
    createInsecureCredentials,
    createSslCredentials,
  };
}

export function loadOtlpHttpLogExporter(): LazyDeps.OtlpHttpLogExporterDeps {
  return { OTLPLogExporter: OtlpHttpLogExporter };
}

export function loadOtlpGrpcLogExporter(): LazyDeps.OtlpGrpcLogExporterDeps {
  return { OTLPLogExporter: OtlpGrpcLogExporter };
}

export function loadOtlpProtoLogExporter(): LazyDeps.OtlpProtoLogExporterDeps {
  return { OTLPLogExporter: OtlpProtoLogExporter };
}

export function loadOtlpHttpMetricExporter(): LazyDeps.OtlpHttpMetricExporterDeps {
  return {
    AggregationTemporalityPreference,
    OTLPMetricExporter: OtlpHttpMetricExporter,
  };
}

export function loadOtlpGrpcMetricExporter(): LazyDeps.OtlpGrpcMetricExporterDeps {
  return { OTLPMetricExporter: OtlpGrpcMetricExporter };
}

export function loadOtlpProtoMetricExporter(): LazyDeps.OtlpProtoMetricExporterDeps {
  return { OTLPMetricExporter: OtlpProtoMetricExporter };
}

export function loadOtlpHttpTraceExporter(): LazyDeps.OtlpHttpTraceExporterDeps {
  return { OTLPTraceExporter: OtlpHttpTraceExporter };
}

export function loadOtlpGrpcTraceExporter(): LazyDeps.OtlpGrpcTraceExporterDeps {
  return { OTLPTraceExporter: OtlpGrpcTraceExporter };
}

export function loadOtlpProtoTraceExporter(): LazyDeps.OtlpProtoTraceExporterDeps {
  return { OTLPTraceExporter: OtlpProtoTraceExporter };
}

export function loadZipkinExporter(): LazyDeps.ZipkinExporterDeps {
  return { ZipkinExporter };
}

export function loadPrometheusExporter(): LazyDeps.PrometheusExporterDeps {
  return { PrometheusExporter };
}

export function loadB3Propagator(): LazyDeps.B3PropagatorDeps {
  return { B3InjectEncoding, B3Propagator };
}
