/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as path from 'path';
import * as sinon from 'sinon';

import type {
  ConfigurationModel,
  ExperimentalTracerConfiguratorConfigModel,
  LogRecordExporterConfigModel,
  LogRecordProcessorConfigModel,
  MeterProviderConfigModel,
  PushMetricExporterConfigModel,
  SamplerConfigModel,
  SpanExporterConfigModel,
  TracerProviderConfigModel,
} from '@opentelemetry/sdk-config';
import { parseConfigFile } from '@opentelemetry/sdk-config';
import type { SpanExporter, SpanLimits } from '@opentelemetry/sdk-trace';
import {
  BatchSpanProcessor,
  RandomIdGenerator,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import { diag } from '@opentelemetry/api';
import type { LogRecordLimits } from '@opentelemetry/sdk-logs';
import {
  BatchLogRecordProcessor,
  ConsoleLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { OTLPLogExporter as OTLPProtoLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPLogExporter as OTLPHttpLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPLogExporter as OTLPGrpcLogExporter } from '@opentelemetry/exporter-logs-otlp-grpc';
import { OTLPMetricExporter as OTLPProtoMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPMetricExporter as OTLPHttpMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { OTLPMetricExporter as OTLPGrpcMetricExporter } from '@opentelemetry/exporter-metrics-otlp-grpc';
import { OTLPTraceExporter as OTLPProtoTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import type { Resource, ResourceDetector } from '@opentelemetry/resources';
import {
  detectResources,
  hostDetector,
  osDetector,
  processDetector,
  resourceFromAttributes,
  serviceInstanceIdDetector,
} from '@opentelemetry/resources';

import {
  createLoggerProviderFromConfig,
  createLogRecordExporterFromConfig,
  createLogRecordLimitsFromConfig,
  createLogRecordProcessorFromConfig,
  createMeterProviderFromConfig,
  createPropagatorFromConfig,
  createPushMetricExporterFromConfig,
  createResourceFromConfig,
  createSamplerFromConfig,
  createSpanLimitsFromConfig,
  createTracerProviderFromConfig,
  getBuiltinComponentProviderRegistry,
} from '../src/create-from-config';
import { CompositePropagator, SDK_INFO } from '@opentelemetry/core';
import {
  AggregationTemporality,
  AggregationType,
  ConsoleMetricExporter,
  InstrumentType,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { PrometheusExporter } from '@opentelemetry/exporter-prometheus';
import { mergeComponentProviderRegistries } from '../src/component-provider';

const reg = mergeComponentProviderRegistries(
  getBuiltinComponentProviderRegistry()
);

describe('create-from-config', () => {
  describe('headers_list exporter wiring', function () {
    const headers = [{ name: 'shared', value: 'from-headers' }];
    const headers_list = 'shared=from-list,list-only=hello%20world';
    const resource = resourceFromAttributes({});

    function createTraceExporter(
      exporter: SpanExporterConfigModel
    ): SpanExporter {
      const provider = createTracerProviderFromConfig(reg, resource, {
        processors: [{ simple: { exporter } }],
      });
      return (provider as any)._activeSpanProcessor._spanProcessors[0]
        ._exporter;
    }

    const corpus: {
      testName: string;
      protocol: 'http' | 'grpc';
      createExporter: () => unknown;
    }[] = [
      {
        testName: 'log OTLP HTTP/protobuf',
        protocol: 'http',
        createExporter: () =>
          createLogRecordExporterFromConfig(reg, {
            otlp_http: { headers, headers_list },
          }),
      },
      {
        testName: 'log OTLP HTTP/JSON',
        protocol: 'http',
        createExporter: () =>
          createLogRecordExporterFromConfig(reg, {
            otlp_http: { headers, headers_list, encoding: 'json' },
          }),
      },
      {
        testName: 'log OTLP gRPC',
        protocol: 'grpc',
        createExporter: () =>
          createLogRecordExporterFromConfig(reg, {
            otlp_grpc: { headers, headers_list },
          }),
      },
      {
        testName: 'metric OTLP HTTP/protobuf',
        protocol: 'http',
        createExporter: () =>
          createPushMetricExporterFromConfig(reg, {
            otlp_http: { headers, headers_list },
          }),
      },
      {
        testName: 'metric OTLP HTTP/JSON',
        protocol: 'http',
        createExporter: () =>
          createPushMetricExporterFromConfig(reg, {
            otlp_http: { headers, headers_list, encoding: 'json' },
          }),
      },
      {
        testName: 'metric OTLP gRPC',
        protocol: 'grpc',
        createExporter: () =>
          createPushMetricExporterFromConfig(reg, {
            otlp_grpc: { headers, headers_list },
          }),
      },
      {
        testName: 'trace OTLP HTTP/protobuf',
        protocol: 'http',
        createExporter: () =>
          createTraceExporter({
            otlp_http: { headers, headers_list },
          }),
      },
      {
        testName: 'trace OTLP HTTP/JSON',
        protocol: 'http',
        createExporter: () =>
          createTraceExporter({
            otlp_http: { headers, headers_list, encoding: 'json' },
          }),
      },
      {
        testName: 'trace OTLP gRPC',
        protocol: 'grpc',
        createExporter: () =>
          createTraceExporter({
            otlp_grpc: { headers, headers_list },
          }),
      },
    ];

    afterEach(function () {
      sinon.restore();
    });

    for (const item of corpus) {
      it(item.testName, async function () {
        const warnStub = sinon.stub(diag, 'warn');
        const exporter = item.createExporter() as any;

        if (item.protocol === 'http') {
          const resolvedHeaders =
            await exporter._delegate._transport._transport._parameters.headers();
          assert.equal(resolvedHeaders.shared, 'from-headers');
          assert.equal(resolvedHeaders['list-only'], 'hello world');
        } else {
          const metadata = exporter._delegate._transport._parameters.metadata();
          assert.deepStrictEqual(metadata.get('shared'), ['from-headers']);
          assert.deepStrictEqual(metadata.get('list-only'), ['hello world']);
        }

        sinon.assert.notCalled(warnStub);
      });
    }
  });

  describe('otlp_grpc tls.insecure vs endpoint scheme', function () {
    const resource = resourceFromAttributes({});

    const createExporters: Record<
      string,
      (otlp_grpc: {
        endpoint?: string;
        tls?: { insecure?: boolean; ca_file?: string };
      }) => any
    > = {
      log: otlp_grpc => createLogRecordExporterFromConfig(reg, { otlp_grpc }),
      metric: otlp_grpc =>
        createPushMetricExporterFromConfig(reg, { otlp_grpc }),
      trace: otlp_grpc =>
        (
          createTracerProviderFromConfig(reg, resource, {
            processors: [{ simple: { exporter: { otlp_grpc } } }],
          }) as any
        )._activeSpanProcessor._spanProcessors[0]._exporter,
    };

    // The schema says tls.insecure is "Only applicable when .endpoint is
    // provided without http or https scheme"; an https:// endpoint must
    // keep TLS.
    const schemeCorpus: {
      endpoint: string | undefined;
      expectSecure: boolean;
    }[] = [
      { endpoint: undefined, expectSecure: false },
      { endpoint: 'localhost:4317', expectSecure: false },
      { endpoint: 'http://localhost:4317', expectSecure: false },
      { endpoint: 'https://localhost:4317', expectSecure: true },
      { endpoint: ' HTTPS://localhost:4317', expectSecure: true },
    ];

    afterEach(function () {
      sinon.restore();
    });

    for (const [signal, createExporter] of Object.entries(createExporters)) {
      for (const item of schemeCorpus) {
        it(`${signal} OTLP gRPC: insecure:true with endpoint ${JSON.stringify(item.endpoint)} -> _isSecure()=${item.expectSecure}`, function () {
          const warnStub = sinon.stub(diag, 'warn');
          const exporter = createExporter({
            endpoint: item.endpoint,
            tls: { insecure: true },
          });

          const credentials =
            exporter._delegate._transport._parameters.credentials();
          assert.strictEqual(credentials._isSecure(), item.expectSecure);
          if (item.expectSecure) {
            sinon.assert.calledOnceWithMatch(
              warnStub,
              sinon.match(/tls\.insecure is ignored/)
            );
          } else {
            sinon.assert.notCalled(warnStub);
          }
        });
      }

      it(`${signal} OTLP gRPC: insecure:true with https endpoint still loads tls.ca_file`, function () {
        sinon.stub(diag, 'warn');
        assert.throws(
          () =>
            createExporter({
              endpoint: 'https://localhost:4317',
              tls: { insecure: true, ca_file: '/no-such-file.pem' },
            }),
          /could not load "tls\.ca_file" from config:.*no such file/
        );
      });

      it(`${signal} OTLP gRPC: omitted endpoint does not fall back to OTEL_EXPORTER_OTLP_ENDPOINT`, function () {
        const originalEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
        process.env.OTEL_EXPORTER_OTLP_ENDPOINT =
          'https://wrong-host.example:9999';
        try {
          const exporter = createExporter({ tls: { insecure: true } });
          const address = exporter._delegate._transport._parameters.address;
          assert.strictEqual(address, 'localhost:4317');
        } finally {
          if (originalEndpoint === undefined) {
            delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
          } else {
            process.env.OTEL_EXPORTER_OTLP_ENDPOINT = originalEndpoint;
          }
        }
      });
    }
  });

  describe('OTLP exporters do not fall back to OTEL_EXPORTER_OTLP_* env vars', function () {
    const resource = resourceFromAttributes({});

    const createTraceExporter = (exporter: SpanExporterConfigModel) =>
      (
        createTracerProviderFromConfig(reg, resource, {
          processors: [{ simple: { exporter } }],
        }) as any
      )._activeSpanProcessor._spanProcessors[0]._exporter;

    const httpExporters: {
      name: string;
      defaultEndpoint: string;
      signalEnv: string;
      createExporter: (otlp_http: Record<string, unknown> | null) => any;
    }[] = [
      {
        name: 'log OTLP HTTP/protobuf',
        defaultEndpoint: 'http://localhost:4318/v1/logs',
        signalEnv: 'LOGS',
        createExporter: otlp_http =>
          createLogRecordExporterFromConfig(reg, { otlp_http }),
      },
      {
        name: 'log OTLP HTTP/JSON',
        defaultEndpoint: 'http://localhost:4318/v1/logs',
        signalEnv: 'LOGS',
        createExporter: otlp_http =>
          createLogRecordExporterFromConfig(reg, {
            otlp_http: { encoding: 'json', ...otlp_http },
          }),
      },
      {
        name: 'metric OTLP HTTP/protobuf',
        defaultEndpoint: 'http://localhost:4318/v1/metrics',
        signalEnv: 'METRICS',
        createExporter: otlp_http =>
          createPushMetricExporterFromConfig(reg, { otlp_http }),
      },
      {
        name: 'metric OTLP HTTP/JSON',
        defaultEndpoint: 'http://localhost:4318/v1/metrics',
        signalEnv: 'METRICS',
        createExporter: otlp_http =>
          createPushMetricExporterFromConfig(reg, {
            otlp_http: { encoding: 'json', ...otlp_http },
          }),
      },
      {
        name: 'trace OTLP HTTP/protobuf',
        defaultEndpoint: 'http://localhost:4318/v1/traces',
        signalEnv: 'TRACES',
        createExporter: otlp_http => createTraceExporter({ otlp_http }),
      },
      {
        name: 'trace OTLP HTTP/JSON',
        defaultEndpoint: 'http://localhost:4318/v1/traces',
        signalEnv: 'TRACES',
        createExporter: otlp_http =>
          createTraceExporter({
            otlp_http: { encoding: 'json', ...otlp_http },
          }),
      },
    ];

    const grpcExporters: {
      name: string;
      signalEnv: string;
      createExporter: (otlp_grpc: Record<string, unknown> | null) => any;
    }[] = [
      {
        name: 'log OTLP gRPC',
        signalEnv: 'LOGS',
        createExporter: otlp_grpc =>
          createLogRecordExporterFromConfig(reg, { otlp_grpc }),
      },
      {
        name: 'metric OTLP gRPC',
        signalEnv: 'METRICS',
        createExporter: otlp_grpc =>
          createPushMetricExporterFromConfig(reg, { otlp_grpc }),
      },
      {
        name: 'trace OTLP gRPC',
        signalEnv: 'TRACES',
        createExporter: otlp_grpc => createTraceExporter({ otlp_grpc }),
      },
    ];

    function withEnv(
      vars: Record<string, string>,
      fn: () => Promise<void> | void
    ): Promise<void> | void {
      const saved: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(vars)) {
        saved[k] = process.env[k];
        process.env[k] = v;
      }
      const restore = () => {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) {
            delete process.env[k];
          } else {
            process.env[k] = v;
          }
        }
      };
      try {
        const res = fn();
        if (res && typeof (res as Promise<void>).then === 'function') {
          return (res as Promise<void>).finally(restore);
        }
        restore();
        return res;
      } catch (err) {
        restore();
        throw err;
      }
    }

    for (const item of httpExporters) {
      it(`${item.name}: omitted endpoint, timeout, and tls do not fall back to OTEL_EXPORTER_OTLP_* env vars`, async function () {
        const caPath = path.resolve(__dirname, './certs/ca.crt');
        await withEnv(
          {
            OTEL_EXPORTER_OTLP_ENDPOINT: 'https://wrong-host.example:9999',
            [`OTEL_EXPORTER_OTLP_${item.signalEnv}_ENDPOINT`]:
              'https://wrong-signal.example:9999/v1/custom',
            OTEL_EXPORTER_OTLP_TIMEOUT: '1234',
            [`OTEL_EXPORTER_OTLP_${item.signalEnv}_TIMEOUT`]: '5678',
            OTEL_EXPORTER_OTLP_CERTIFICATE: caPath,
            [`OTEL_EXPORTER_OTLP_${item.signalEnv}_CERTIFICATE`]: caPath,
          },
          async () => {
            const exporter = item.createExporter(null);
            const params = exporter._delegate._transport._transport._parameters;
            assert.strictEqual(params.url, item.defaultEndpoint);
            assert.strictEqual(exporter._delegate._timeout, 10000);
            const httpsAgent = await params.agentFactory('https:');
            assert.strictEqual(httpsAgent.options.ca, undefined);
            const httpAgent = await params.agentFactory('http:');
            assert.strictEqual(httpAgent.keepAlive, true);
          }
        );
      });
    }

    for (const item of grpcExporters) {
      it(`${item.name}: omitted timeout and tls do not fall back to OTEL_EXPORTER_OTLP_* env vars`, function () {
        const caPath = path.resolve(__dirname, './certs/ca.crt');
        withEnv(
          {
            OTEL_EXPORTER_OTLP_TIMEOUT: '1234',
            [`OTEL_EXPORTER_OTLP_${item.signalEnv}_TIMEOUT`]: '5678',
            OTEL_EXPORTER_OTLP_INSECURE: 'true',
            [`OTEL_EXPORTER_OTLP_${item.signalEnv}_INSECURE`]: 'true',
            OTEL_EXPORTER_OTLP_CERTIFICATE: caPath,
            [`OTEL_EXPORTER_OTLP_${item.signalEnv}_CERTIFICATE`]: caPath,
          },
          () => {
            // Default endpoint (http://localhost:4317) uses insecure creds and 10000ms timeout.
            const defaultExporter = item.createExporter(null);
            assert.strictEqual(defaultExporter._delegate._timeout, 10000);
            assert.strictEqual(
              defaultExporter._delegate._transport._parameters
                .credentials()
                ._isSecure(),
              false
            );

            // Schemaless endpoint without tls must use TLS despite OTEL_EXPORTER_OTLP_INSECURE=true.
            const schemalessExporter = item.createExporter({
              endpoint: 'localhost:4317',
            });
            assert.strictEqual(
              schemalessExporter._delegate._transport._parameters
                .credentials()
                ._isSecure(),
              true
            );
          }
        );
      });
    }

    it('metric OTLP HTTP & gRPC: omitted temporality_preference does not fall back to OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE', function () {
      withEnv(
        {
          OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE: 'delta',
        },
        () => {
          const httpExporter = createPushMetricExporterFromConfig(reg, {
            otlp_http: null,
          }) as OTLPProtoMetricExporter;
          assert.strictEqual(
            httpExporter.selectAggregationTemporality(InstrumentType.COUNTER),
            AggregationTemporality.CUMULATIVE
          );

          const grpcExporter = createPushMetricExporterFromConfig(reg, {
            otlp_grpc: null,
          }) as OTLPGrpcMetricExporter;
          assert.strictEqual(
            grpcExporter.selectAggregationTemporality(InstrumentType.COUNTER),
            AggregationTemporality.CUMULATIVE
          );
        }
      );
    });
  });

  describe('createPropagatorFromConfig', function () {
    it('single propagator still uses CompositePropagator', function () {
      const propagator = createPropagatorFromConfig(reg, {
        composite: [{ tracecontext: null }],
      });
      assert.ok(propagator instanceof CompositePropagator);
      assert.deepEqual(propagator.fields(), ['traceparent', 'tracestate']);
    });

    it('multiple', function () {
      const propagator = createPropagatorFromConfig(reg, {
        composite: [
          { tracecontext: null },
          { baggage: null },
          { b3: null },
          { b3multi: null },
        ],
      });
      assert.deepEqual(propagator?.fields(), [
        'traceparent',
        'tracestate',
        'baggage',
        'b3',
        'x-b3-traceid',
        'x-b3-spanid',
        'x-b3-flags',
        'x-b3-sampled',
        'x-b3-parentspanid',
      ]);
    });

    it('should throw on unknown/unsupported propagators', function () {
      assert.throws(() => {
        createPropagatorFromConfig(reg, {
          composite: [{ tracecontext: null }, { my_propagator: null }],
        });
      });
    });

    it('no propagator if "none"', function () {
      const propagator = createPropagatorFromConfig(reg, {
        composite: [{ tracecontext: null }, { none: null }],
      });
      assert.equal(propagator, undefined);
    });

    it('should throw on invalid composite entry with two keys', function () {
      assert.throws(() => {
        createPropagatorFromConfig(reg, {
          composite: [{ tracecontext: null, tracestate: null }],
        });
      });
    });

    it('composite_list usage', function () {
      const propagator = createPropagatorFromConfig(reg, {
        composite: [{ tracecontext: null }],
        composite_list: 'tracecontext, \tbaggage',
      });
      assert.deepEqual(propagator?.fields(), [
        'traceparent',
        'tracestate',
        'baggage',
      ]);
      // Cheat usage of private _propagators to confirm dedupe worked.
      assert.equal((propagator as any)._propagators.length, 2);
    });
  });

  describe('createResourceFromConfig', () => {
    // Read from SDK_INFO rather than `@opentelemetry/resources/package.json`:
    // the package's `exports` map does not expose that subpath.
    const SDK_VERSION = SDK_INFO['telemetry.sdk.version'];
    const defaultResAttrs = {
      'service.name': 'unknown_service:node',
      'telemetry.sdk.language': 'nodejs',
      'telemetry.sdk.name': 'opentelemetry',
      'telemetry.sdk.version': SDK_VERSION,
    };

    // Helper to set some envvars, and return a function to restore the env.
    function setEnv(env: Record<string, string>): () => void {
      const toRestore: Record<string, string | null> = {};
      for (const [k, v] of Object.entries(env)) {
        toRestore[k] = process.env[k] ?? null;
        process.env[k] = v;
      }
      return () => {
        for (const [k, v] of Object.entries(toRestore)) {
          if (v === null) {
            delete process.env[k];
          } else {
            process.env[k] = v;
          }
        }
      };
    }

    // Helper to make it a one-liner to get attributes from a resource detector.
    const attrsFromDetector = async (detector: ResourceDetector) => {
      const res = detectResources({ detectors: [detector] });
      await res.waitForAsyncAttributes?.();
      return res.attributes;
    };

    afterEach(function () {
      sinon.restore();
    });

    it('empty "resource" config', async function () {
      const resource = createResourceFromConfig(reg, undefined);
      await resource.waitForAsyncAttributes?.();
      assert.deepEqual(resource.attributes, defaultResAttrs);
    });

    it('resource.attributes', async function () {
      const resource = createResourceFromConfig(reg, {
        attributes: [{ name: 'foo', value: 'bar' }],
      });
      await resource.waitForAsyncAttributes?.();
      assert.deepEqual(resource.attributes, {
        ...defaultResAttrs,
        foo: 'bar',
      });
    });

    it('resource.attributes_list', async function () {
      const resource = createResourceFromConfig(reg, {
        attributes_list: 'foo=baz, spam=eggs \t',
      });
      await resource.waitForAsyncAttributes?.();
      assert.deepEqual(resource.attributes, {
        ...defaultResAttrs,
        foo: 'baz',
        spam: 'eggs',
      });
    });

    it('resource.attributes beats resource.attributes_list', async function () {
      const resource = createResourceFromConfig(reg, {
        attributes: [{ name: 'foo', value: 'bar' }],
        attributes_list: 'foo=baz, spam=eggs \t',
      });
      await resource.waitForAsyncAttributes?.();
      assert.deepEqual(resource.attributes, {
        ...defaultResAttrs,
        foo: 'bar',
        spam: 'eggs',
      });
    });

    // Detectors.
    // https://opentelemetry.io/docs/specs/otel-config/types/#type-experimentalresourcedetector

    it('resource detector: host', async function () {
      const resource = createResourceFromConfig(reg, {
        'detection/development': { detectors: [{ host: null }] },
      });
      await resource.waitForAsyncAttributes?.();
      assert.deepEqual(resource.attributes, {
        ...defaultResAttrs,
        ...(await attrsFromDetector(hostDetector)),
        ...(await attrsFromDetector(osDetector)),
      });
    });

    it('resource detector: process', async function () {
      const resource = createResourceFromConfig(reg, {
        'detection/development': { detectors: [{ process: null }] },
      });
      await resource.waitForAsyncAttributes?.();
      assert.deepEqual(resource.attributes, {
        ...defaultResAttrs,
        ...(await attrsFromDetector(processDetector)),
      });
    });

    it('resource detector: service', async function () {
      const restoreEnv = setEnv({
        OTEL_SERVICE_NAME: 'my-service-name',
        OTEL_RESOURCE_ATTRIBUTES: 'foo=bar,spam=eggs',
      });
      try {
        const resource = createResourceFromConfig(reg, {
          'detection/development': { detectors: [{ service: null }] },
        });
        await resource.waitForAsyncAttributes?.();
        assert.deepEqual(resource.attributes, {
          ...defaultResAttrs,
          ...(await attrsFromDetector(serviceInstanceIdDetector)),
          'service.name': 'my-service-name',
          // Attributes from OTEL_RESOURCE_ATTRIBUTES should explicitly NOT be set.
        });
      } finally {
        restoreEnv();
      }
    });

    it('resource detector: container (not yet supported, warns and skips)', async function () {
      const warnStub = sinon.stub(diag, 'warn');

      createResourceFromConfig(reg, {
        'detection/development': { detectors: [{ container: null }] },
      });

      warnStub.calledOnceWith(
        'unknown ExperimentalResourceDetector name in configuration: "container" (skipping)'
      );
    });

    it('resource detector: unknown name (warns and skips)', async function () {
      const warnStub = sinon.stub(diag, 'warn');

      createResourceFromConfig(reg, {
        'detection/development': {
          detectors: [{ some_unknown_detector: null }],
        },
      });

      warnStub.calledOnceWith(
        'unknown ExperimentalResourceDetector name in configuration: "some_unknown_detector" (skipping)'
      );
    });

    it('schema_url', function () {
      const schema_url = 'https://example.com/a-scheme';
      const resource = createResourceFromConfig(reg, { schema_url });
      assert.deepEqual(resource.attributes, defaultResAttrs);
      assert.deepEqual(resource.schemaUrl, schema_url);
    });

    it('all together, attributes > attributes_list > detectors > default', async function () {
      const restoreEnv = setEnv({
        OTEL_SERVICE_NAME: 'service-name-from-env',
      });
      try {
        const schema_url = 'https://example.com/a-scheme';
        const resource = createResourceFromConfig(reg, {
          attributes: [
            { name: 'service.name', value: 'service-name-from-attributes' },
            { name: 'os.type', value: 'my-os-type' }, // override from osDetector
          ],
          attributes_list:
            'spam=eggs, service.name=service-name-from-attributes-list',
          schema_url,
          'detection/development': {
            detectors: [{ host: null }, { process: null }, { service: null }],
          },
        });
        await resource.waitForAsyncAttributes?.();

        assert.deepEqual(resource.attributes, {
          ...defaultResAttrs,
          ...(await attrsFromDetector(hostDetector)),
          ...(await attrsFromDetector(osDetector)),
          ...(await attrsFromDetector(processDetector)),
          ...(await attrsFromDetector(serviceInstanceIdDetector)),
          spam: 'eggs',
          'service.name': 'service-name-from-attributes',
          'os.type': 'my-os-type',
        });
      } finally {
        restoreEnv();
      }
    });

    it('processes fixtures/resources.yaml correctly', async function () {
      const config = parseConfigFile('test/fixtures/resources.yaml');
      const resource = createResourceFromConfig(reg, config.resource);
      await resource.waitForAsyncAttributes?.();

      assert.deepStrictEqual(
        resource.schemaUrl,
        'https://opentelemetry.io/schemas/1.16.0'
      );
      assert.deepStrictEqual(resource.attributes, {
        ...defaultResAttrs,
        'service.name': 'config-name',
        'service.namespace': 'config-namespace',
        'service.version': '1.0.0',
        bool_array_key: [true, false],
        bool_key: true,
        double_array_key: [1.1, 2.2],
        double_key: 1.1,
        int_array_key: [1, 2],
        int_key: 1,
        string_array_key: ['value1', 'value2'],
        string_key: 'value',
      });
    });
  });

  describe('createLogRecordExporterFromConfig', () => {
    const corpus: {
      testName: string;
      exporterConfig: LogRecordExporterConfigModel;
      exporterInstanceOf?: any;
      throws?: boolean;
      only?: boolean;
    }[] = [
      {
        testName: 'empty exporter config throws',
        exporterConfig: {},
        throws: true,
      },
      // Test each LogRecordExporterConfigModel property
      {
        testName: 'console',
        exporterConfig: {
          console: null,
        },
        exporterInstanceOf: ConsoleLogRecordExporter,
      },
      {
        testName: 'otlp_http',
        exporterConfig: {
          otlp_http: null,
        },
        exporterInstanceOf: OTLPProtoLogExporter,
      },
      {
        testName: 'otlp_http (encoding=json)',
        exporterConfig: {
          otlp_http: { encoding: 'json' },
        },
        exporterInstanceOf: OTLPHttpLogExporter,
      },
      {
        testName: 'otlp_grpc',
        exporterConfig: {
          otlp_grpc: null,
        },
        exporterInstanceOf: OTLPGrpcLogExporter,
      },
      {
        testName: 'otlp_file/development is not supported, should throw',
        exporterConfig: {
          'otlp_file/development': null,
        },
        throws: true,
      },
      // Test various attributes on each of the exporter types.
      {
        testName: 'otlp_http (specifying every property)',
        exporterConfig: {
          otlp_http: {
            endpoint: 'https://coll.example.com/v1/logs',
            tls: {
              ca_file: path.resolve(__dirname, './certs/ca.crt'),
              key_file: path.resolve(__dirname, './certs/client.key'),
              cert_file: path.resolve(__dirname, './certs/client.crt'),
            },
            headers: [{ name: 'foo', value: 'bar' }],
            headers_list: 'foo=baz,a=b',
            compression: 'gzip',
            timeout: 1234,
            encoding: 'json',
          },
        },
        exporterInstanceOf: OTLPHttpLogExporter,
      },
      {
        testName: 'otlp_grpc (specifying every property)',
        exporterConfig: {
          otlp_grpc: {
            endpoint: 'https://coll.example.com:4317/v1/logs',
            tls: {
              ca_file: path.resolve(__dirname, './certs/ca.crt'),
              key_file: path.resolve(__dirname, './certs/client.key'),
              cert_file: path.resolve(__dirname, './certs/client.crt'),
              insecure: false,
            },
            headers: [{ name: 'foo', value: 'bar' }],
            headers_list: 'foo=baz,a=b',
            compression: 'gzip',
            timeout: 1234,
          },
        },
        exporterInstanceOf: OTLPGrpcLogExporter,
      },
    ];

    for (const item of corpus) {
      (item.only ? it.only : it)(item.testName, function () {
        if (item.throws) {
          assert.throws(() => {
            createLogRecordExporterFromConfig(reg, item.exporterConfig);
          });
        } else {
          const exporter = createLogRecordExporterFromConfig(
            reg,
            item.exporterConfig
          );
          assert.ok(
            exporter instanceof item.exporterInstanceOf,
            `exporter should be an instance of ${item.exporterInstanceOf.name} (actual ${exporter.constructor.name})`
          );
        }
      });
    }
  });

  describe('createLogRecordLimitsFromConfig', () => {
    const corpus: {
      testName: string;
      config: ConfigurationModel;
      logRecordLimits: LogRecordLimits | undefined;
      only?: boolean;
    }[] = [
      {
        testName: 'empty',
        config: {},
        logRecordLimits: undefined,
      },
      {
        testName: 'just general limits',
        config: {
          attribute_limits: {
            attribute_count_limit: 1,
            attribute_value_length_limit: 2,
          },
        },
        logRecordLimits: {
          attributeCountLimit: 1,
          attributeValueLengthLimit: 2,
        },
      },
      {
        testName: 'just log record limits limits',
        config: {
          logger_provider: {
            processors: [{ simple: { exporter: { console: null } } }],
            limits: {
              attribute_count_limit: 10,
              attribute_value_length_limit: 11,
            },
          },
        },
        logRecordLimits: {
          attributeCountLimit: 10,
          attributeValueLengthLimit: 11,
        },
      },
      {
        testName: 'log record limits beat general limits',
        config: {
          attribute_limits: {
            attribute_count_limit: 1,
            attribute_value_length_limit: 2,
          },
          logger_provider: {
            processors: [{ simple: { exporter: { console: null } } }],
            limits: {
              attribute_count_limit: 10,
            },
          },
        },
        logRecordLimits: {
          attributeCountLimit: 10,
          attributeValueLengthLimit: 2,
        },
      },
    ];

    for (const item of corpus) {
      (item.only ? it.only : it)(item.testName, function () {
        const logRecordLimits = createLogRecordLimitsFromConfig(
          item.config.logger_provider?.limits,
          item.config.attribute_limits
        );
        assert.deepStrictEqual(logRecordLimits, item.logRecordLimits);
      });
    }
  });

  describe('createLogRecordProcessorFromConfig', () => {
    const corpus: {
      testName: string;
      processorConfig: LogRecordProcessorConfigModel;
      processorInstanceOf?: any;
      throws?: boolean;
      only?: boolean;
    }[] = [
      {
        testName: 'empty config throws',
        processorConfig: {},
        throws: true,
      },
      {
        testName: 'simple',
        processorConfig: {
          simple: { exporter: { console: null } },
        },
        processorInstanceOf: SimpleLogRecordProcessor,
      },
      {
        testName: 'batch',
        processorConfig: {
          batch: { exporter: { console: null } },
        },
        processorInstanceOf: BatchLogRecordProcessor,
      },
      {
        testName: 'event_to_span_event_bridge/development is not supported',
        processorConfig: {
          'event_to_span_event_bridge/development': null,
        },
        throws: true,
      },
      {
        testName: 'batch (specify all properties)',
        processorConfig: {
          batch: {
            schedule_delay: 123,
            export_timeout: 12345,
            max_queue_size: 1234,
            max_export_batch_size: 123,
            exporter: { console: null },
          },
        },
        processorInstanceOf: BatchLogRecordProcessor,
      },
    ];

    for (const item of corpus) {
      (item.only ? it.only : it)(item.testName, function () {
        if (item.throws) {
          assert.throws(() => {
            createLogRecordProcessorFromConfig(reg, item.processorConfig);
          });
        } else {
          const processor = createLogRecordProcessorFromConfig(
            reg,
            item.processorConfig
          );
          assert.ok(
            processor instanceof item.processorInstanceOf,
            `processor should be an instance of ${item.processorInstanceOf.name} (actual ${processor.constructor.name})`
          );
        }
      });
    }
  });

  describe('createLoggerProviderFromConfig', () => {
    const resource = resourceFromAttributes({ foo: 'bar' });
    const corpus: {
      testName: string;
      resource: Resource;
      config: ConfigurationModel;
      throws?: boolean;
      only?: boolean;
    }[] = [
      {
        testName: 'basic',
        resource,
        config: {
          logger_provider: {
            processors: [{ simple: { exporter: { console: null } } }],
          },
        },
      },
      {
        testName: 'logger_configurator/development is not yet supported',
        resource,
        config: {
          logger_provider: {
            processors: [{ simple: { exporter: { console: null } } }],
            'logger_configurator/development': {},
          },
        },
      },
    ];

    for (const item of corpus) {
      (item.only ? it.only : it)(item.testName, function () {
        if (item.throws) {
          assert.throws(() => {
            createLoggerProviderFromConfig(
              reg,
              item.resource,
              item.config.logger_provider!,
              item.config.attribute_limits
            );
          });
        } else {
          const provider = createLoggerProviderFromConfig(
            reg,
            item.resource,
            item.config.logger_provider!,
            item.config.attribute_limits
          );
          assert.ok(provider instanceof LoggerProvider);
        }
      });
    }
  });

  describe('createSpanLimitsFromConfig', () => {
    const corpus: {
      testName: string;
      config: ConfigurationModel;
      spanLimits: SpanLimits | undefined;
      only?: boolean;
    }[] = [
      {
        testName: 'empty',
        config: {},
        spanLimits: undefined,
      },
      {
        testName: 'just general limits',
        config: {
          attribute_limits: {
            attribute_count_limit: 1,
            attribute_value_length_limit: 2,
          },
        },
        spanLimits: {
          attributeCountLimit: 1,
          attributeValueLengthLimit: 2,
          eventCountLimit: undefined,
          attributePerEventCountLimit: undefined,
          linkCountLimit: undefined,
          attributePerLinkCountLimit: undefined,
        },
      },
      {
        testName: 'just span limits',
        config: {
          tracer_provider: {
            processors: [{ simple: { exporter: { console: null } } }],
            limits: {
              attribute_count_limit: 10,
              attribute_value_length_limit: 11,
              event_count_limit: 12,
              event_attribute_count_limit: 13,
              link_count_limit: 14,
              link_attribute_count_limit: 15,
            },
          },
        },
        spanLimits: {
          attributeCountLimit: 10,
          attributeValueLengthLimit: 11,
          eventCountLimit: 12,
          attributePerEventCountLimit: 13,
          linkCountLimit: 14,
          attributePerLinkCountLimit: 15,
        },
      },
      {
        testName: 'span limits beat general limits',
        config: {
          attribute_limits: {
            attribute_count_limit: 1,
            attribute_value_length_limit: 2,
          },
          tracer_provider: {
            processors: [{ simple: { exporter: { console: null } } }],
            limits: {
              attribute_count_limit: 10,
              event_count_limit: 12,
              event_attribute_count_limit: 13,
              link_count_limit: 14,
              link_attribute_count_limit: 15,
            },
          },
        },
        spanLimits: {
          attributeCountLimit: 10,
          attributeValueLengthLimit: 2,
          eventCountLimit: 12,
          attributePerEventCountLimit: 13,
          linkCountLimit: 14,
          attributePerLinkCountLimit: 15,
        },
      },
    ];

    for (const item of corpus) {
      (item.only ? it.only : it)(item.testName, function () {
        const spanLimits = createSpanLimitsFromConfig(
          item.config.tracer_provider?.limits,
          item.config.attribute_limits
        );
        assert.deepStrictEqual(spanLimits, item.spanLimits);
      });
    }
  });

  describe('createMeterProviderFromConfig', () => {
    const resource = resourceFromAttributes({ foo: 'bar' });

    it('basic console exporter', function () {
      const meter_provider: MeterProviderConfigModel = {
        readers: [{ periodic: { exporter: { console: null } } }],
      };
      const provider = createMeterProviderFromConfig(
        reg,
        resource,
        meter_provider
      );
      assert.ok(provider instanceof MeterProvider);
    });

    it('more involved config with pull and periodic readers', function () {
      const meter_provider: MeterProviderConfigModel = {
        readers: [
          {
            pull: {
              exporter: {
                'prometheus/development': {
                  host: 'localhost',
                  translation_strategy: 'underscore_escaping_with_suffixes',
                },
              },
            },
          },
          {
            periodic: {
              interval: 60000,
              timeout: 30000,
              exporter: {
                otlp_http: {
                  headers: [{ name: 'api-key', value: '1234' }],
                  compression: 'gzip',
                  timeout: 10000,
                  encoding: 'protobuf',
                  temporality_preference: 'low_memory',
                  default_histogram_aggregation:
                    'base2_exponential_bucket_histogram',
                },
              },
              'max_export_batch_size/development': 1024,
            },
          },
        ],
      };
      const provider = createMeterProviderFromConfig(
        reg,
        resource,
        meter_provider
      );
      assert.ok(provider instanceof MeterProvider);
      // Cheat look at internal structure to confirm the two expected readers.
      const collectors = (provider as any)._sharedState.metricCollectors;
      assert.ok(collectors[0]._metricReader instanceof PrometheusExporter);
      assert.ok(
        collectors[1]._metricReader instanceof PeriodicExportingMetricReader
      );
      assert.ok(
        collectors[1]._metricReader._exporter instanceof OTLPProtoMetricExporter
      );
    });

    it('views', function () {
      const meter_provider: MeterProviderConfigModel = {
        readers: [{ periodic: { exporter: { otlp_http: null } } }],
        views: [
          // Some views near the top we'll spot check for internal structure.
          {
            selector: { instrument_name: 'foo' },
            stream: {
              attribute_keys: {
                included: ['key1', 'key2'],
              },
            },
          },
          {
            selector: { instrument_name: 'foo' },
            stream: {
              attribute_keys: {
                included: ['key1', 'key2', 'key3'],
                excluded: ['key3'],
              },
            },
          },

          // The remaining views here are to exercise full coverage of
          // the internal `createViewOptionsFromConfig()`.
          { selector: { instrument_name: 'foo' }, stream: {} },

          { selector: { instrument_type: 'counter' }, stream: {} },
          { selector: { instrument_type: 'gauge' }, stream: {} },
          { selector: { instrument_type: 'histogram' }, stream: {} },
          { selector: { instrument_type: 'up_down_counter' }, stream: {} },
          { selector: { instrument_type: 'observable_counter' }, stream: {} },
          { selector: { instrument_type: 'observable_gauge' }, stream: {} },
          {
            selector: { instrument_type: 'observable_up_down_counter' },
            stream: {},
          },

          {
            selector: { instrument_name: 'foo' },
            stream: { aggregation: { default: {} } },
          },
          {
            selector: { instrument_name: 'foo' },
            stream: { aggregation: { drop: {} } },
          },
          {
            selector: { instrument_name: 'foo' },
            stream: { aggregation: { explicit_bucket_histogram: {} } },
          },
          {
            selector: { instrument_name: 'foo' },
            stream: { aggregation: { base2_exponential_bucket_histogram: {} } },
          },
          {
            selector: { instrument_name: 'foo' },
            stream: { aggregation: { last_value: {} } },
          },
          {
            selector: { instrument_name: 'foo' },
            stream: { aggregation: { sum: {} } },
          },
        ],
      };
      const provider = createMeterProviderFromConfig(
        reg,
        resource,
        meter_provider
      );

      assert.ok(provider instanceof MeterProvider);

      // Spot check some internal structure and behavior of created views.
      const views = (provider as any)._sharedState.viewRegistry
        ._registeredViews;
      assert.equal(views.length, meter_provider.views!.length);
      assert.deepEqual(
        views[0].attributesProcessor.process({ key1: 1, key2: 2, key3: 3 }),
        { key1: 1, key2: 2 }
      );
      // Check that the includes+excludes on this View are working.
      assert.deepEqual(
        views[1].attributesProcessor.process({
          key1: 1,
          key2: 2,
          key3: 3,
          key4: 4,
        }),
        { key1: 1, key2: 2 }
      );
    });

    it('view_matching_mode/development composable merges matching views', async function () {
      const warnSpy = sinon.spy(diag, 'warn');
      let provider: MeterProvider | undefined;
      try {
        const meter_provider: MeterProviderConfigModel = {
          readers: [{ periodic: { exporter: { console: null } } }],
          'view_matching_mode/development': 'composable',
          views: [
            {
              selector: { instrument_name: 'my_counter' },
              stream: {
                description: 'composed description',
                attribute_keys: {
                  included: ['a', 'b'],
                },
              },
            },
            {
              selector: { instrument_name: '*' },
              stream: {
                attribute_keys: {
                  excluded: ['b'],
                },
                aggregation_cardinality_limit: 2,
              },
            },
          ],
        };
        provider = createMeterProviderFromConfig(reg, resource, meter_provider);

        assert.ok(provider instanceof MeterProvider);
        assert.strictEqual(warnSpy.callCount, 0);

        const meter = provider.getMeter('test-meter');
        const counter = meter.createCounter('my_counter');
        counter.add(4, { a: '1', b: '2', c: '3' });
        counter.add(2, { a: '2', b: '2', c: '3' });
        counter.add(3, { a: '3', b: '2', c: '3' });

        const collector = (provider as any)._sharedState.metricCollectors[0];
        const { resourceMetrics, errors } = await collector.collect();
        assert.strictEqual(errors.length, 0);
        assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);
        assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);
        const metric = resourceMetrics.scopeMetrics[0].metrics[0];
        assert.strictEqual(metric.descriptor.name, 'my_counter');
        assert.strictEqual(
          metric.descriptor.description,
          'composed description'
        );
        assert.strictEqual(metric.dataPoints.length, 2);
        assert.deepStrictEqual(metric.dataPoints[0].attributes, { a: '1' });
        assert.strictEqual(metric.dataPoints[0].value, 4);
        assert.deepStrictEqual(metric.dataPoints[1].attributes, {
          'otel.metric.overflow': true,
        });
        assert.strictEqual(metric.dataPoints[1].value, 5);
      } finally {
        await provider?.shutdown();
        warnSpy.restore();
      }
    });

    it('view_matching_mode/development composable allows explicit empty description to clear earlier description', async function () {
      let provider: MeterProvider | undefined;
      try {
        provider = createMeterProviderFromConfig(reg, resource, {
          readers: [{ periodic: { exporter: { console: null } } }],
          'view_matching_mode/development': 'composable',
          views: [
            {
              selector: { instrument_name: 'my_counter' },
              stream: { description: 'initial description' },
            },
            {
              selector: { instrument_name: '*' },
              stream: { description: '' },
            },
          ],
        });

        const meter = provider.getMeter('test-meter');
        meter.createCounter('my_counter', { description: 'original' }).add(1);

        const collector = (provider as any)._sharedState.metricCollectors[0];
        const { resourceMetrics, errors } = await collector.collect();
        assert.strictEqual(errors.length, 0);
        assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);
        assert.strictEqual(
          resourceMetrics.scopeMetrics[0].metrics[0].descriptor.description,
          ''
        );
      } finally {
        await provider?.shutdown();
      }
    });

    it('view_matching_mode/development independent and null keep matching views separate without warning', async function () {
      const warnSpy = sinon.spy(diag, 'warn');
      let independentProvider: MeterProvider | undefined;
      let nullProvider: MeterProvider | undefined;
      try {
        const views = [
          {
            selector: { instrument_name: 'my_counter' },
            stream: { name: 'renamed_counter' },
          },
          {
            selector: { instrument_name: '*' },
            stream: { description: 'wildcard view' },
          },
        ];
        independentProvider = createMeterProviderFromConfig(reg, resource, {
          readers: [{ periodic: { exporter: { console: null } } }],
          'view_matching_mode/development': 'independent',
          views,
        });
        nullProvider = createMeterProviderFromConfig(reg, resource, {
          readers: [{ periodic: { exporter: { console: null } } }],
          'view_matching_mode/development': null,
          views,
        });
        assert.ok(independentProvider instanceof MeterProvider);
        assert.ok(nullProvider instanceof MeterProvider);
        assert.strictEqual(warnSpy.callCount, 0);

        for (const provider of [independentProvider, nullProvider]) {
          provider.getMeter('test-meter').createCounter('my_counter').add(1);
          const collector = (provider as any)._sharedState.metricCollectors[0];
          const { resourceMetrics, errors } = await collector.collect();
          assert.strictEqual(errors.length, 0);
          assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 2);
        }
      } finally {
        await independentProvider?.shutdown();
        await nullProvider?.shutdown();
        warnSpy.restore();
      }
    });

    describe('throws for various unsupported or invalid meter_provider config cases', function () {
      const corpus: {
        testName: string;
        meter_provider: MeterProviderConfigModel;
        // The `error` argument to `assert.throws`.
        assertThrowsError: RegExp;
      }[] = [
        {
          testName: 'otlp_file/development exporter is not supported',
          meter_provider: {
            readers: [
              { periodic: { exporter: { 'otlp_file/development': null } } },
            ],
          },
          assertThrowsError:
            /unknown PushMetricExporter name in configuration: "otlp_file\/development"/,
        },
        {
          testName:
            'View stream.attribute_keys.included wildcards are not yet supported',
          meter_provider: {
            readers: [{ periodic: { exporter: { otlp_http: null } } }],
            views: [
              {
                selector: {},
                stream: {
                  attribute_keys: {
                    included: ['foo*'],
                  },
                },
              },
            ],
          },
          assertThrowsError: /invalid.*attribute_keys.*included.*wildcards/,
        },
        {
          testName:
            'View stream.attribute_keys.excluded wildcards are not yet supported',
          meter_provider: {
            readers: [{ periodic: { exporter: { otlp_http: null } } }],
            views: [
              {
                selector: {},
                stream: {
                  attribute_keys: {
                    excluded: ['foo*'],
                  },
                },
              },
            ],
          },
          assertThrowsError: /invalid.*attribute_keys.*excluded.*wildcards/,
        },
        {
          testName: 'opencensus MetricProducer is not supported',
          meter_provider: {
            readers: [
              {
                periodic: {
                  exporter: { otlp_http: null },
                  producers: [{ opencensus: null }],
                },
              },
            ],
          },
          assertThrowsError:
            /unknown MetricProducer name in configuration: "opencensus"/,
        },
        {
          testName: 'a 0 timeout on exporters it not currently supported',
          meter_provider: {
            readers: [
              { periodic: { exporter: { otlp_http: null }, timeout: 0 } },
            ],
          },
          assertThrowsError: /timeout of 0 \(infinite\) is not supported/,
        },
        {
          testName: 'negative PeriodicExportingMetricReader timeout is invalid',
          meter_provider: {
            readers: [
              { periodic: { exporter: { otlp_http: null }, timeout: -1000 } },
            ],
          },
          assertThrowsError:
            /PeriodicExportingMetricReader\.timeout value must be non-negative: -1000/,
        },
        {
          testName: 'negative PushMetricExporter timeout is invalid',
          meter_provider: {
            readers: [
              { periodic: { exporter: { otlp_http: { timeout: -1000 } } } },
            ],
          },
          assertThrowsError:
            /PushMetricExporter\.timeout value must be non-negative: -1000/,
        },
        {
          testName: 'non-absolute TLS file path is invalid',
          meter_provider: {
            readers: [
              {
                periodic: {
                  exporter: {
                    otlp_http: {
                      tls: {
                        ca_file: './certs/ca.pem',
                      },
                    },
                  },
                },
              },
            ],
          },
          assertThrowsError:
            /could not load "tls.ca_file" from config: TLS config file "\.\/certs\/ca\.pem" must be an absolute path/,
        },
        {
          testName: 'TLS config file path must exist',
          meter_provider: {
            readers: [
              {
                periodic: {
                  exporter: {
                    otlp_http: {
                      tls: {
                        ca_file: '/no-such-file.pem',
                      },
                    },
                  },
                },
              },
            ],
          },
          assertThrowsError:
            /could not load "tls.ca_file" from config:.*no such file/,
        },
        {
          testName: 'unknown MetricProducer',
          meter_provider: {
            readers: [
              {
                periodic: {
                  exporter: { otlp_http: null },
                  producers: [{ some_unknown_producer: null }],
                },
              },
            ],
          },
          assertThrowsError:
            /unknown MetricProducer name in configuration: "some_unknown_producer"/,
        },
        {
          testName: 'unknown view_matching_mode/development',
          meter_provider: {
            readers: [{ periodic: { exporter: { otlp_http: null } } }],
            'view_matching_mode/development': 'merge_all' as any,
          },
          assertThrowsError:
            /unknown view_matching_mode\/development in configuration: "merge_all"/,
        },
      ];

      for (const item of corpus) {
        it(item.testName, function () {
          assert.throws(() => {
            createMeterProviderFromConfig(reg, resource, item.meter_provider);
          }, item.assertThrowsError);
        });
      }

      it('fails fast on unknown view_matching_mode/development before creating readers', function () {
        const exporterFactory = sinon.spy(() => new ConsoleMetricExporter());
        const customReg = mergeComponentProviderRegistries(
          getBuiltinComponentProviderRegistry(),
          [
            {
              PushMetricExporter: {
                spy_exporter: exporterFactory,
              },
            },
          ]
        );
        assert.throws(() => {
          createMeterProviderFromConfig(customReg, resource, {
            readers: [{ periodic: { exporter: { spy_exporter: null } } }],
            'view_matching_mode/development': 'merge_all' as any,
          });
        }, /unknown view_matching_mode\/development in configuration: "merge_all"/);
        assert.strictEqual(exporterFactory.callCount, 0);
      });
    });
  });

  describe('createPushMetricExporterFromConfig', () => {
    it('http/protobuf by default', function () {
      const exporter = createPushMetricExporterFromConfig(reg, {
        otlp_http: null,
      });
      assert.ok(exporter instanceof OTLPProtoMetricExporter);
    });

    it('http/json', function () {
      const exporter = createPushMetricExporterFromConfig(reg, {
        otlp_http: { encoding: 'json' },
      });
      assert.ok(exporter instanceof OTLPHttpMetricExporter);
    });

    it('grpc', function () {
      const exporter = createPushMetricExporterFromConfig(reg, {
        otlp_grpc: null,
      });
      assert.ok(exporter instanceof OTLPGrpcMetricExporter);
    });

    it('console', function () {
      const exporter = createPushMetricExporterFromConfig(reg, {
        console: null,
      });
      assert.ok(exporter instanceof ConsoleMetricExporter);
    });

    it('throws for unsupported exporter name', function () {
      assert.throws(() => {
        createPushMetricExporterFromConfig(reg, {
          some_unknown_exporter: null,
        });
      }, /unknown PushMetricExporter name in configuration: "some_unknown_exporter"/);
    });

    it('throws for invalid otlp_http encoding', function () {
      assert.throws(() => {
        createPushMetricExporterFromConfig(reg, {
          otlp_http: { encoding: 'invalid_encoding' },
        } as unknown as PushMetricExporterConfigModel);
      }, /unknown OtlpHttpMetricExporter encoding in configuration: "invalid_encoding"/);
    });

    it('maps temporality_preference onto the OTLP http exporter', function () {
      const exporter = createPushMetricExporterFromConfig(reg, {
        otlp_http: { temporality_preference: 'delta' },
      }) as OTLPProtoMetricExporter;
      // delta uses DELTA temporality for counters
      assert.strictEqual(
        exporter.selectAggregationTemporality(InstrumentType.COUNTER),
        AggregationTemporality.DELTA
      );
      // ...but cumulative for up-down counters
      assert.strictEqual(
        exporter.selectAggregationTemporality(InstrumentType.UP_DOWN_COUNTER),
        AggregationTemporality.CUMULATIVE
      );
    });

    it('maps the cumulative temporality_preference', function () {
      const exporter = createPushMetricExporterFromConfig(reg, {
        otlp_http: { temporality_preference: 'cumulative' },
      }) as OTLPProtoMetricExporter;
      assert.strictEqual(
        exporter.selectAggregationTemporality(InstrumentType.COUNTER),
        AggregationTemporality.CUMULATIVE
      );
      assert.strictEqual(
        exporter.selectAggregationTemporality(InstrumentType.HISTOGRAM),
        AggregationTemporality.CUMULATIVE
      );
    });

    it('maps temporality_preference onto the OTLP gRPC exporter', function () {
      const exporter = createPushMetricExporterFromConfig(reg, {
        otlp_grpc: { temporality_preference: 'low_memory' },
      }) as OTLPGrpcMetricExporter;
      // low_memory uses DELTA for counters and histograms
      assert.strictEqual(
        exporter.selectAggregationTemporality(InstrumentType.COUNTER),
        AggregationTemporality.DELTA
      );
      assert.strictEqual(
        exporter.selectAggregationTemporality(InstrumentType.OBSERVABLE_GAUGE),
        AggregationTemporality.CUMULATIVE
      );
    });

    it('maps default_histogram_aggregation to exponential for histograms only', function () {
      const exporter = createPushMetricExporterFromConfig(reg, {
        otlp_http: {
          default_histogram_aggregation: 'base2_exponential_bucket_histogram',
        },
      }) as OTLPProtoMetricExporter;
      assert.deepStrictEqual(
        exporter.selectAggregation(InstrumentType.HISTOGRAM),
        { type: AggregationType.EXPONENTIAL_HISTOGRAM }
      );
      assert.deepStrictEqual(
        exporter.selectAggregation(InstrumentType.COUNTER),
        {
          type: AggregationType.DEFAULT,
        }
      );
    });

    it('maps default_histogram_aggregation explicit_bucket_histogram', function () {
      const exporter = createPushMetricExporterFromConfig(reg, {
        otlp_grpc: {
          default_histogram_aggregation: 'explicit_bucket_histogram',
        },
      }) as OTLPGrpcMetricExporter;
      assert.deepStrictEqual(
        exporter.selectAggregation(InstrumentType.HISTOGRAM),
        { type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM }
      );
    });
  });

  describe('createTracerProviderFromConfig', () => {
    const resource = resourceFromAttributes({ foo: 'bar' });

    describe('tracer_configurator/development', () => {
      const corpus: {
        name: string;
        config: ExperimentalTracerConfiguratorConfigModel | undefined;
        enabled: string[];
        disabled: string[];
      }[] = [
        {
          name: 'omitted configuration',
          config: undefined,
          enabled: ['library'],
          disabled: [],
        },
        {
          name: 'empty configuration',
          config: {},
          enabled: ['library'],
          disabled: [],
        },
        {
          name: 'disabled default',
          config: { default_config: { enabled: false } },
          enabled: [],
          disabled: ['library'],
        },
        {
          name: 'exact, case-sensitive, whole-name matching',
          config: {
            tracers: [{ name: 'library', config: { enabled: false } }],
          },
          enabled: ['Library', 'library-extra', 'prefix-library', 'library\n'],
          disabled: ['library'],
        },
        {
          name: 'exact names containing wildcard characters',
          config: {
            tracers: [
              { name: 'star-*', config: { enabled: false } },
              { name: 'question-?', config: { enabled: false } },
            ],
          },
          enabled: ['Star-*', 'Question-?', 'question-', 'question-ab'],
          disabled: [
            'star-*',
            'question-?',
            'star-',
            'star-value',
            'question-a',
          ],
        },
        {
          name: 'star and question-mark wildcards',
          config: {
            tracers: [
              { name: 'library-*', config: { enabled: false } },
              { name: 'worker-?', config: { enabled: false } },
            ],
          },
          enabled: ['worker-', 'worker-ab', 'Library-test'],
          disabled: [
            'library-',
            'library-test',
            'library-\n',
            'worker-a',
            'worker-\n',
            'worker-\u{1f680}',
          ],
        },
        {
          name: 'literal regular-expression metacharacters',
          config: {
            tracers: [
              { name: 'lib.[a](b){c}+^$|\\', config: { enabled: false } },
            ],
          },
          enabled: ['libXabc', 'libXa(b){c}+^$|\\'],
          disabled: ['lib.[a](b){c}+^$|\\'],
        },
        {
          name: 'first matching entry wins',
          config: {
            default_config: { enabled: false },
            tracers: [
              { name: 'library-*', config: { enabled: true } },
              { name: 'library-specific', config: { enabled: false } },
            ],
          },
          enabled: ['library-specific', 'library-other'],
          disabled: ['unmatched'],
        },
        {
          name: 'matched empty config uses spec defaults, not default_config',
          config: {
            default_config: { enabled: false },
            tracers: [{ name: 'library', config: {} }],
          },
          enabled: ['library'],
          disabled: ['unmatched'],
        },
        {
          name: 'empty default config enables unmatched tracers',
          config: {
            default_config: {},
            tracers: [{ name: 'disabled', config: { enabled: false } }],
          },
          enabled: ['library'],
          disabled: ['disabled'],
        },
        {
          name: 'wildcard-only pattern matches every scope',
          config: { tracers: [{ name: '*', config: { enabled: false } }] },
          enabled: [],
          disabled: ['', 'library', 'another-library', '\n'],
        },
        {
          name: 'empty pattern only matches the empty name',
          config: { tracers: [{ name: '', config: { enabled: false } }] },
          enabled: ['library', '\n'],
          disabled: [''],
        },
        {
          name: 'consecutive stars still require a character for question mark',
          config: {
            tracers: [{ name: 'lib-**?**', config: { enabled: false } }],
          },
          enabled: ['', 'lib-', 'Lib-a'],
          disabled: ['lib-a', 'lib-ab', 'lib-\n', 'lib-\u{1f680}'],
        },
        {
          name: 'matches Unicode literals and counts question marks by code point',
          config: {
            tracers: [{ name: '\u{1f680}-??', config: { enabled: false } }],
          },
          enabled: [
            '\u{1f680}-',
            '\u{1f680}-a',
            '\u{1f680}-\u{1f680}',
            '\u{1f680}-abc',
          ],
          disabled: ['\u{1f680}-ab', '\u{1f680}-\u{1f680}a', '\u{1f680}-\n\n'],
        },
      ];

      for (const item of corpus) {
        it(item.name, async () => {
          const warn = sinon.spy(diag, 'warn');
          const provider = createTracerProviderFromConfig(reg, resource, {
            processors: [],
            'tracer_configurator/development': item.config,
          });
          try {
            for (const name of item.enabled) {
              const span = provider.getTracer(name).startSpan('test');
              assert.strictEqual(span.isRecording(), true, name);
              span.end();
            }
            for (const name of item.disabled) {
              const span = provider.getTracer(name).startSpan('test');
              assert.strictEqual(span.isRecording(), false, name);
              span.end();
            }
            sinon.assert.notCalled(warn);
          } finally {
            warn.restore();
            await provider.shutdown();
          }
        });
      }

      it('warns about unhandled default and matched tracer config properties', async () => {
        const config = {
          default_config: { enabled: false, default_option: true },
          tracers: [
            {
              name: 'library',
              config: { enabled: true, matcher_option: true },
            },
          ],
        };
        const warn = sinon.spy(diag, 'warn');
        const provider = createTracerProviderFromConfig(reg, resource, {
          processors: [],
          'tracer_configurator/development': config,
        });
        try {
          assert.deepStrictEqual(warn.args, [
            [
              'Config warning: some specified ExperimentalTracerConfig configuration properties were not handled by SDK setup: ["default_option"]',
            ],
            [
              'Config warning: some specified ExperimentalTracerConfig configuration properties were not handled by SDK setup: ["matcher_option"]',
            ],
          ]);
        } finally {
          warn.restore();
          await provider.shutdown();
        }
      });
    });

    it('basic console exporter', function () {
      const tracer_provider: TracerProviderConfigModel = {
        processors: [{ simple: { exporter: { console: null } } }],
      };
      const provider = createTracerProviderFromConfig(
        reg,
        resource,
        tracer_provider
      );
      assert.ok(provider instanceof TracerProvider);
    });

    it('more involved tracer_provider config', function () {
      const tracer_provider: TracerProviderConfigModel = {
        processors: [
          {
            batch: {
              schedule_delay: 5000,
              export_timeout: 30000,
              max_queue_size: 2048,
              max_export_batch_size: 512,
              exporter: {
                otlp_http: {
                  endpoint: 'http://localhost:4318/v1/traces',
                  headers: [{ name: 'api-key', value: '1234' }],
                  compression: 'gzip',
                  timeout: 10000,
                },
              },
            },
          },
        ],
        limits: {
          attribute_value_length_limit: 4096,
          attribute_count_limit: 128,
          event_count_limit: 128,
          link_count_limit: 128,
          event_attribute_count_limit: 128,
          link_attribute_count_limit: 128,
        },
        sampler: {
          parent_based: { root: { trace_id_ratio_based: { ratio: 0.5 } } },
        },
        id_generator: { random: null },
      };
      const provider = createTracerProviderFromConfig(
        reg,
        resource,
        tracer_provider
      );

      assert.ok(provider instanceof TracerProvider);

      // Cheat look at internal structure to confirm some details.
      assert.deepEqual((provider as any)._resource.attributes, { foo: 'bar' });
      assert.ok(
        (provider as any)._tracerOptions.idGenerator instanceof
          RandomIdGenerator
      );
      const bsp = (provider as any)._activeSpanProcessor._spanProcessors[0];
      assert.ok(bsp instanceof BatchSpanProcessor);
      assert.ok((bsp as any)._exporter instanceof OTLPProtoTraceExporter);
    });

    describe('throws for various unsupported or invalid tracer_provider config cases', function () {
      const corpus: {
        testName: string;
        tracer_provider: TracerProviderConfigModel;
        // The `error` argument to `assert.throws`.
        assertThrowsError: RegExp;
      }[] = [
        {
          testName: 'a 0 timeout on exporters it not currently supported',
          tracer_provider: {
            processors: [
              { simple: { exporter: { otlp_http: { timeout: 0 } } } },
            ],
          },
          assertThrowsError: /timeout of 0 \(infinite\) is not supported/,
        },
        {
          testName: 'negative exporter timeout is invalid',
          tracer_provider: {
            processors: [
              { simple: { exporter: { otlp_http: { timeout: -1000 } } } },
            ],
          },
          assertThrowsError:
            /OtlpHttpExporter.timeout value must be non-negative: -1000/,
        },
        {
          testName: 'non-absolute TLS file path is invalid',
          tracer_provider: {
            processors: [
              {
                batch: {
                  exporter: { otlp_http: { tls: { ca_file: './ca.pem' } } },
                },
              },
            ],
          },
          assertThrowsError:
            /could not load "tls.ca_file" from config: TLS config file ".\/ca.pem" must be an absolute path/,
        },
        {
          testName: 'unknown OtlpHttpEncoding',
          tracer_provider: {
            processors: [
              {
                simple: {
                  exporter: { otlp_http: { encoding: 'unknown-encoding' } },
                },
              },
            ],
          } as unknown as TracerProviderConfigModel,
          assertThrowsError: /unknown OtlpHttpExporter encoding/,
        },
        {
          testName: 'unknown SpanExporter',
          tracer_provider: {
            processors: [{ simple: { exporter: { unknown_exporter: null } } }],
          },
          assertThrowsError:
            /unknown SpanExporter name in configuration: "unknown_exporter"/,
        },
        {
          testName: 'unknown SpanProcessor',
          tracer_provider: {
            processors: [{ some_unknown_processor: null }],
          },
          assertThrowsError:
            /unknown SpanProcessor name in configuration: "some_unknown_processor"/,
        },
        {
          testName: 'unknown Sampler',
          tracer_provider: {
            processors: [{ simple: { exporter: { console: null } } }],
            sampler: { some_unknown_sampler: null },
          },
          assertThrowsError:
            /unknown Sampler name in configuration: "some_unknown_sampler"/,
        },
        {
          testName: 'unknown IdGenerator',
          tracer_provider: {
            processors: [{ simple: { exporter: { console: null } } }],
            id_generator: { some_unknown_id_generator: null },
          },
          assertThrowsError:
            /unknown IdGenerator name in configuration: "some_unknown_id_generator"/,
        },
      ];

      for (const item of corpus) {
        it(item.testName, function () {
          assert.throws(() => {
            createTracerProviderFromConfig(reg, resource, item.tracer_provider);
          }, item.assertThrowsError);
        });
      }
    });
  });

  describe('createSamplerFromConfig', function () {
    const corpus: {
      sampler: SamplerConfigModel | undefined;
      repr: string;
    }[] = [
      {
        sampler: undefined,
        repr: 'undefined',
      },
      {
        sampler: { always_off: null },
        repr: 'AlwaysOffSampler',
      },
      {
        sampler: { always_on: null },
        repr: 'AlwaysOnSampler',
      },
      {
        sampler: { always_record: { root: { trace_id_ratio_based: null } } },
        repr: 'AlwaysRecordSampler{TraceIdRatioBased{1}}',
      },
      {
        sampler: { trace_id_ratio_based: { ratio: 0.5 } },
        repr: 'TraceIdRatioBased{0.5}',
      },
      {
        sampler: { trace_id_ratio_based: null },
        repr: 'TraceIdRatioBased{1}',
      },
      {
        sampler: { parent_based: null },
        repr: 'ParentBased{root=AlwaysOnSampler, remoteParentSampled=AlwaysOnSampler, remoteParentNotSampled=AlwaysOffSampler, localParentSampled=AlwaysOnSampler, localParentNotSampled=AlwaysOffSampler}',
      },
      {
        sampler: { parent_based: { root: { always_on: null } } },
        repr: 'ParentBased{root=AlwaysOnSampler, remoteParentSampled=AlwaysOnSampler, remoteParentNotSampled=AlwaysOffSampler, localParentSampled=AlwaysOnSampler, localParentNotSampled=AlwaysOffSampler}',
      },
      {
        sampler: { parent_based: { root: { always_off: null } } },
        repr: 'ParentBased{root=AlwaysOffSampler, remoteParentSampled=AlwaysOnSampler, remoteParentNotSampled=AlwaysOffSampler, localParentSampled=AlwaysOnSampler, localParentNotSampled=AlwaysOffSampler}',
      },
      {
        sampler: {
          parent_based: { root: { trace_id_ratio_based: { ratio: 0.25 } } },
        },
        repr: 'ParentBased{root=TraceIdRatioBased{0.25}, remoteParentSampled=AlwaysOnSampler, remoteParentNotSampled=AlwaysOffSampler, localParentSampled=AlwaysOnSampler, localParentNotSampled=AlwaysOffSampler}',
      },
      {
        sampler: {
          parent_based: {
            root: { always_on: {} },
            remote_parent_sampled: { always_off: {} },
            remote_parent_not_sampled: { always_on: {} },
            local_parent_sampled: { always_off: {} },
            local_parent_not_sampled: { always_on: {} },
          },
        },
        repr: 'ParentBased{root=AlwaysOnSampler, remoteParentSampled=AlwaysOffSampler, remoteParentNotSampled=AlwaysOnSampler, localParentSampled=AlwaysOffSampler, localParentNotSampled=AlwaysOnSampler}',
      },
    ];

    for (const item of corpus) {
      it(String(JSON.stringify(item.sampler)), function () {
        const sampler = createSamplerFromConfig(reg, item.sampler);
        assert.equal(item.repr, String(sampler));
      });
    }
  });
});
