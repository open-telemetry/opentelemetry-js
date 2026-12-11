/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  context,
  propagation,
  trace,
  diag,
  DiagLogLevel,
  logs,
  metrics,
  DiagConsoleLogger,
  createNoopMeter,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  AggregationTemporality,
  ConsoleMetricExporter,
  InMemoryMetricExporter,
  InstrumentType,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { OTLPMetricExporter as OTLPGrpcMetricExporter } from '@opentelemetry/exporter-metrics-otlp-grpc';
import { OTLPMetricExporter as OTLPProtoMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPMetricExporter as OTLPHttpMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { PrometheusExporter as PrometheusMetricExporter } from '@opentelemetry/exporter-prometheus';
import { AlwaysOnSampler, TracerProvider } from '@opentelemetry/sdk-trace';
import {
  assertServiceInstanceIdIsUUID,
  assertServiceResource,
} from './util/resource-assertions';
import type { IdGenerator, SpanProcessor } from '@opentelemetry/sdk-trace';
import {
  ConsoleSpanExporter,
  SimpleSpanProcessor,
  BatchSpanProcessor,
  NoopSpanProcessor,
  AlwaysOffSampler,
} from '@opentelemetry/sdk-trace';
import * as assert from 'assert';
import * as Sinon from 'sinon';
import { NodeSDK } from '../src';
import type { DetectedResource } from '@opentelemetry/resources';
import {
  envDetector,
  processDetector,
  hostDetector,
  serviceInstanceIdDetector,
  defaultResource,
} from '@opentelemetry/resources';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import {
  SimpleLogRecordProcessor,
  InMemoryLogRecordExporter,
  ConsoleLogRecordExporter,
  BatchLogRecordProcessor,
} from '@opentelemetry/sdk-logs';
import { OTLPLogExporter as OTLPProtoLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPLogExporter as OTLPHttpLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPLogExporter as OTLPGrpcLogExporter } from '@opentelemetry/exporter-logs-otlp-grpc';
import { OTLPTraceExporter as OTLPProtoTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { OTLPTraceExporter as OTLPGrpcTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { ZipkinExporter } from '@opentelemetry/exporter-zipkin';
import { InstrumentationBase } from '@opentelemetry/instrumentation';

import { ATTR_HOST_NAME, ATTR_PROCESS_PID } from '../src/semconv';

// The noop meter hands out shared singleton instruments, so these can be used
// to check whether a self-observability metric is a noop without reaching into
// the API's internals.
const noopMeter = createNoopMeter();
const NOOP_COUNTER_METRIC = noopMeter.createCounter('noop');
const NOOP_HISTOGRAM_METRIC = noopMeter.createHistogram('noop');

class TestInstrumentation extends InstrumentationBase {
  init() {
    return [];
  }
}

function assertDefaultContextManagerRegistered() {
  assert.ok(
    context['_getContextManager']().constructor.name ===
      AsyncLocalStorageContextManager.name
  );
}

function assertDefaultPropagatorRegistered() {
  assert.deepStrictEqual(propagation.fields(), [
    'traceparent',
    'tracestate',
    'baggage',
  ]);
}

function assertTraceContextAndBaggagePropagation() {
  assertDefaultPropagatorRegistered();

  const extracted = propagation.extract(context.active(), {
    traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    baggage: 'test=value',
  });

  assert.strictEqual(
    trace.getSpanContext(extracted)?.traceId,
    '4bf92f3577b34da6a3ce929d0e0e4736'
  );
  assert.strictEqual(
    propagation.getBaggage(extracted)?.getEntry('test')?.value,
    'value'
  );
}

function clearOTelEnv() {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('OTEL_')) {
      delete process.env[key];
    }
  }
}

describe('NodeSDK', () => {
  let setGlobalTracerProviderSpy: Sinon.SinonSpy;
  let setGlobalLoggerProviderSpy: Sinon.SinonSpy;
  let setGlobalMeterProviderSpy: Sinon.SinonSpy;

  beforeEach(() => {
    diag.disable();
    context.disable();
    trace.disable();
    propagation.disable();
    metrics.disable();
    logs.disable();

    setGlobalTracerProviderSpy = Sinon.spy(trace, 'setGlobalTracerProvider');
    setGlobalLoggerProviderSpy = Sinon.spy(logs, 'setGlobalLoggerProvider');
    setGlobalMeterProviderSpy = Sinon.spy(metrics, 'setGlobalMeterProvider');

    // need to set these to none, since the default value is 'otlp'. Tests either
    // provide exporters programmatically or reset to an appropriate value.
    process.env.OTEL_TRACES_EXPORTER = 'none';
    process.env.OTEL_LOGS_EXPORTER = 'none';
    process.env.OTEL_METRICS_EXPORTER = 'none';
  });

  afterEach(() => {
    Sinon.restore();
    delete process.env.OTEL_EXPORTER_PROMETHEUS_HOST;
    delete process.env.OTEL_EXPORTER_PROMETHEUS_PORT;
  });

  describe('Basic Registration', () => {
    afterEach(function () {
      delete process.env.OTEL_LOGS_EXPORTER;
      delete process.env.OTEL_LOG_LEVEL;
      delete process.env.OTEL_METRICS_EXPORTER;
      delete process.env.OTEL_PROPAGATORS;
      delete process.env.OTEL_TRACES_EXPORTER;
      delete process.env.OTEL_NODE_EXPERIMENTAL_SDK_METRICS;
    });

    it('should not register more than the minimal SDK components', async () => {
      const sdk = new NodeSDK({
        autoDetectResources: false,
      });

      sdk.start();

      // These are minimal OTel functionality and always registered.
      assertDefaultContextManagerRegistered();
      assertDefaultPropagatorRegistered();

      assert.ok(
        setGlobalTracerProviderSpy.called === false,
        'tracer provider should not have changed'
      );
      assert.ok(!(metrics.getMeterProvider() instanceof MeterProvider));
      assert.ok(
        setGlobalLoggerProviderSpy.called === false,
        'logger provider should not have changed'
      );

      await sdk.shutdown();
    });

    it('should enable instrumentations before registering context and propagation', async () => {
      const instrumentation = new TestInstrumentation('test', '1.0.0', {
        enabled: false,
      });
      const enable = Sinon.spy(instrumentation, 'enable');
      const setContext = Sinon.spy(context, 'setGlobalContextManager');
      const setPropagator = Sinon.spy(propagation, 'setGlobalPropagator');
      const sdk = new NodeSDK({ instrumentations: [instrumentation] });

      sdk.start();

      Sinon.assert.callOrder(enable, setContext, setPropagator);
      await sdk.shutdown();
    });

    it('should register a diag logger with OTEL_LOG_LEVEL', () => {
      process.env.OTEL_LOG_LEVEL = 'ERROR';

      const spy = Sinon.spy(diag, 'setLogger');
      const sdk = new NodeSDK({
        autoDetectResources: false,
      });

      sdk.start();

      assert.strictEqual(spy.callCount, 1);
      assert.ok(spy.args[0][0] instanceof DiagConsoleLogger);
      assert.deepStrictEqual(spy.args[0][1], {
        logLevel: DiagLogLevel.ERROR,
      });

      sdk.shutdown();
    });

    it('should not register a diag logger with OTEL_LOG_LEVEL unset', () => {
      delete process.env.OTEL_LOG_LEVEL;

      const spy = Sinon.spy(diag, 'setLogger');
      const sdk = new NodeSDK({
        autoDetectResources: false,
      });

      sdk.start();

      assert.strictEqual(spy.callCount, 0);
      sdk.shutdown();
    });

    it('should register a tracer provider if an exporter is provided', async () => {
      const sdk = new NodeSDK({
        traceExporter: new ConsoleSpanExporter(),
        autoDetectResources: false,
      });

      sdk.start();

      assertDefaultContextManagerRegistered();
      assertDefaultPropagatorRegistered();

      assert.strictEqual(setGlobalTracerProviderSpy.callCount, 1);
      assert.ok(
        setGlobalTracerProviderSpy.lastCall.args[0] instanceof TracerProvider
      );
      await sdk.shutdown();
    });

    it('should register a tracer provider if an exporter is provided via env', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'console';
      const sdk = new NodeSDK({
        autoDetectResources: false,
      });

      sdk.start();

      assertDefaultContextManagerRegistered();
      assertDefaultPropagatorRegistered();

      assert.strictEqual(
        setGlobalTracerProviderSpy.callCount,
        1,
        'tracer provider should have changed once'
      );
      assert.ok(
        setGlobalTracerProviderSpy.lastCall.args[0] instanceof TracerProvider
      );
      await sdk.shutdown();
    });

    it('should register a tracer provider if span processors are provided', async () => {
      const exporter = new ConsoleSpanExporter();

      const sdk = new NodeSDK({
        spanProcessors: [
          new NoopSpanProcessor(),
          new SimpleSpanProcessor({ exporter }),
          new BatchSpanProcessor({ exporter }),
        ],
        autoDetectResources: false,
      });

      sdk.start();

      assertDefaultContextManagerRegistered();
      assertDefaultPropagatorRegistered();

      const tracerProvider = setGlobalTracerProviderSpy.lastCall.args[0];
      assert.strictEqual(setGlobalTracerProviderSpy.callCount, 1);
      assert.ok(tracerProvider instanceof TracerProvider);

      const spanProcessor = tracerProvider['_activeSpanProcessor'] as any;

      assert.ok(
        spanProcessor.constructor.name === 'MultiSpanProcessor',
        'is MultiSpanProcessor'
      );

      const listOfProcessors = spanProcessor[
        '_spanProcessors'
      ] as SpanProcessor[];

      assert.ok(
        listOfProcessors.length === 3,
        'it has the right amount of processors'
      );
      assert.ok(listOfProcessors[0] instanceof NoopSpanProcessor);
      assert.ok(listOfProcessors[1] instanceof SimpleSpanProcessor);
      assert.ok(listOfProcessors[2] instanceof BatchSpanProcessor);
      await sdk.shutdown();
    });

    it('should register a meter provider if a reader is provided', async () => {
      const exporter = new ConsoleMetricExporter();
      const metricReader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: 100,
        exportTimeoutMillis: 100,
      });

      const sdk = new NodeSDK({
        metricReaders: [metricReader],
        autoDetectResources: false,
      });

      sdk.start();

      assertDefaultContextManagerRegistered();
      assertDefaultPropagatorRegistered();

      assert.ok(
        setGlobalTracerProviderSpy.called === false,
        'tracer provider should not have changed'
      );

      assert.ok(metrics.getMeterProvider() instanceof MeterProvider);

      await sdk.shutdown();
    });

    it('should register a meter provider if multiple readers are provided', async () => {
      const consoleExporter = new ConsoleMetricExporter();
      const inMemoryExporter = new InMemoryMetricExporter(
        AggregationTemporality.CUMULATIVE
      );
      const metricReader1 = new PeriodicExportingMetricReader({
        exporter: consoleExporter,
        exportIntervalMillis: 100,
        exportTimeoutMillis: 100,
      });
      const metricReader2 = new PeriodicExportingMetricReader({
        exporter: inMemoryExporter,
        exportIntervalMillis: 100,
        exportTimeoutMillis: 100,
      });

      const sdk = new NodeSDK({
        metricReaders: [metricReader1, metricReader2],
        autoDetectResources: false,
      });

      sdk.start();

      assertDefaultContextManagerRegistered();
      assertDefaultPropagatorRegistered();

      assert.ok(
        setGlobalTracerProviderSpy.called === false,
        'tracer provider should not have changed'
      );

      const meterProvider = metrics.getMeterProvider() as MeterProvider;
      assert.ok(meterProvider instanceof MeterProvider);

      // Verify that both metric readers are registered
      const sharedState = (meterProvider as any)['_sharedState'];
      assert.strictEqual(sharedState.metricCollectors.length, 2);

      await sdk.shutdown();
    });

    it('should not register meter provider when metricReaders is empty array', async () => {
      const sdk = new NodeSDK({
        metricReaders: [],
        autoDetectResources: false,
      });

      sdk.start();

      assertDefaultContextManagerRegistered();
      assertDefaultPropagatorRegistered();

      assert.ok(
        setGlobalTracerProviderSpy.called === false,
        'tracer provider should not have changed'
      );

      assert.ok(!(metrics.getMeterProvider() instanceof MeterProvider));

      await sdk.shutdown();
    });

    it('should configure components for SDK metrics if enabled', async () => {
      process.env.OTEL_NODE_EXPERIMENTAL_SDK_METRICS = 'true';
      process.env.OTEL_TRACES_EXPORTER = 'console';
      process.env.OTEL_LOGS_EXPORTER = 'console';
      process.env.OTEL_METRICS_EXPORTER = 'console';

      const sdk = new NodeSDK();

      sdk.start();

      assert.strictEqual(setGlobalTracerProviderSpy.callCount, 1);
      const tracerProvider = setGlobalTracerProviderSpy.lastCall.args[0];
      assert.ok(tracerProvider instanceof TracerProvider);
      assert.ok(
        (tracerProvider as any)._tracerOptions.meterProvider instanceof
          MeterProvider
      );
      assert.notDeepEqual(
        (tracerProvider as any)._activeSpanProcessor._spanProcessors[0]._metrics
          .processedSpans,
        NOOP_COUNTER_METRIC
      );

      const loggerProvider = setGlobalLoggerProviderSpy.lastCall.args[0];
      assert.notDeepEqual(
        (loggerProvider as any)['_sharedState'].loggerMetrics.createdLogs,
        NOOP_COUNTER_METRIC
      );
      assert.notDeepEqual(
        (loggerProvider as any)['_sharedState'].registeredLogRecordProcessors[0]
          ._metrics.processedLogs,
        NOOP_COUNTER_METRIC
      );

      const meterProvider = metrics.getMeterProvider();
      assert.ok(meterProvider instanceof MeterProvider);
      assert.notDeepEqual(
        (meterProvider as any)['_sharedState'].metricCollectors[0]._metricReader
          ._selfObsMetrics.collectionDuration,
        NOOP_HISTOGRAM_METRIC
      );

      await sdk.shutdown();
    });

    it('should configure initialized components for SDK metrics if enabled', async () => {
      process.env.OTEL_NODE_EXPERIMENTAL_SDK_METRICS = 'true';
      process.env.OTEL_LOGS_EXPORTER = 'console';

      const exporter = new ConsoleMetricExporter();
      const metricReader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: 100,
        exportTimeoutMillis: 100,
      });

      const sdk = new NodeSDK({
        metricReaders: [metricReader],
        traceExporter: new ConsoleSpanExporter(),
        autoDetectResources: false,
      });

      sdk.start();

      assert.strictEqual(setGlobalTracerProviderSpy.callCount, 1);
      const tracerProvider = setGlobalTracerProviderSpy.lastCall.args[0];
      assert.ok(tracerProvider instanceof TracerProvider);

      const loggerProvider = setGlobalLoggerProviderSpy.lastCall.args[0];
      assert.notDeepEqual(
        (loggerProvider as any)['_sharedState'].loggerMetrics.createdLogs,
        NOOP_COUNTER_METRIC
      );
      assert.notDeepEqual(
        (loggerProvider as any)['_sharedState'].registeredLogRecordProcessors[0]
          ._metrics.processedLogs,
        NOOP_COUNTER_METRIC
      );

      assert.ok(metrics.getMeterProvider() instanceof MeterProvider);
      assert.notDeepEqual(
        (metricReader as any)._selfObsMetrics.collectionDuration,
        NOOP_HISTOGRAM_METRIC
      );

      await sdk.shutdown();
    });

    it('should not configure components for SDK metrics if disabled', async () => {
      const exporter = new ConsoleMetricExporter();
      const metricReader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: 100,
        exportTimeoutMillis: 100,
      });

      const sdk = new NodeSDK({
        metricReaders: [metricReader],
        traceExporter: new ConsoleSpanExporter(),
        logRecordProcessors: [
          new SimpleLogRecordProcessor({
            exporter: new InMemoryLogRecordExporter(),
          }),
        ],
        autoDetectResources: false,
      });

      sdk.start();

      assert.strictEqual(setGlobalTracerProviderSpy.callCount, 1);
      const tracerProvider = setGlobalTracerProviderSpy.lastCall.args[0];
      const tracer = tracerProvider.getTracer('testing');
      assert.deepEqual(
        (tracer as any)._tracerMetrics.startedSpans,
        NOOP_COUNTER_METRIC
      );

      const loggerProvider = setGlobalLoggerProviderSpy.lastCall.args[0];
      assert.deepEqual(
        (loggerProvider as any)['_sharedState'].loggerMetrics.createdLogs,
        NOOP_COUNTER_METRIC
      );
      assert.deepEqual(
        (loggerProvider as any)['_sharedState'].registeredLogRecordProcessors[0]
          ._metrics.processedLogs,
        NOOP_COUNTER_METRIC
      );

      assert.ok(metrics.getMeterProvider() instanceof MeterProvider);
      assert.deepEqual(
        (metricReader as any)._selfObsMetrics.collectionDuration,
        NOOP_HISTOGRAM_METRIC
      );

      await sdk.shutdown();
    });

    it('should register a logger provider if a log record processor is provided', async () => {
      const logRecordExporter = new InMemoryLogRecordExporter();
      const logRecordProcessor = new SimpleLogRecordProcessor({
        exporter: logRecordExporter,
      });
      const sdk = new NodeSDK({
        logRecordProcessors: [logRecordProcessor],
        autoDetectResources: false,
      });

      sdk.start();

      assertDefaultContextManagerRegistered();
      assertDefaultPropagatorRegistered();

      assert.ok(
        setGlobalTracerProviderSpy.called === false,
        'tracer provider should not have changed'
      );

      assert.ok(
        setGlobalLoggerProviderSpy.called === true,
        'logger provider should have changed'
      );
      await sdk.shutdown();
    });

    it('should register a logger provider if multiple log record processors are provided', async () => {
      const logRecordExporter = new InMemoryLogRecordExporter();
      const simpleLogRecordProcessor = new SimpleLogRecordProcessor({
        exporter: logRecordExporter,
      });
      const batchLogRecordProcessor = new BatchLogRecordProcessor({
        exporter: logRecordExporter,
      });
      const sdk = new NodeSDK({
        logRecordProcessors: [
          simpleLogRecordProcessor,
          batchLogRecordProcessor,
        ],
      });

      sdk.start();

      const loggerProvider = logs.getLoggerProvider();
      const sharedState = (loggerProvider as any)['_sharedState'];
      assert.ok(sharedState.registeredLogRecordProcessors.length === 2);
      assert.ok(
        sharedState.registeredLogRecordProcessors[0]._exporter instanceof
          InMemoryLogRecordExporter
      );
      assert.ok(
        sharedState.registeredLogRecordProcessors[0] instanceof
          SimpleLogRecordProcessor
      );
      assert.ok(
        sharedState.registeredLogRecordProcessors[1]._exporter instanceof
          InMemoryLogRecordExporter
      );
      assert.ok(
        sharedState.registeredLogRecordProcessors[1] instanceof
          BatchLogRecordProcessor
      );
    });

    it('should register a context manager if only a context manager is provided', async () => {
      // arrange
      class MycontextManager extends AsyncLocalStorageContextManager {}
      const expectedContextManager = new MycontextManager();
      const sdk = new NodeSDK({
        contextManager: expectedContextManager,
      });

      // act
      sdk.start();

      // assert
      const actualContextManager = context['_getContextManager']();
      assert.equal(actualContextManager, expectedContextManager);
      await sdk.shutdown();
    });

    it('should register a propagator if only a propagator is provided', async () => {
      // arrange
      const expectedPropagator = new W3CTraceContextPropagator();
      const sdk = new NodeSDK({
        textMapPropagator: expectedPropagator,
      });

      // act
      sdk.start();

      // assert
      const actualPropagator = propagation['_getGlobalPropagator']();
      assert.equal(actualPropagator, expectedPropagator);
      await sdk.shutdown();
    });

    it('should register propagators as defined in OTEL_PROPAGATORS if trace SDK is configured', async () => {
      process.env.OTEL_PROPAGATORS = 'b3';
      const sdk = new NodeSDK({
        traceExporter: new ConsoleSpanExporter(),
        autoDetectResources: false,
      });

      sdk.start();

      assert.deepStrictEqual(propagation.fields(), ['b3']);

      await sdk.shutdown();
    });

    it('should not register propagators OTEL_PROPAGATORS contains "none"', async () => {
      process.env.OTEL_PROPAGATORS = 'none';
      const sdk = new NodeSDK({
        traceExporter: new ConsoleSpanExporter(),
        autoDetectResources: false,
      });

      sdk.start();

      assert.deepStrictEqual(propagation.fields(), []);

      await sdk.shutdown();
    });

    it('should not register propagators OTEL_PROPAGATORS contains "none" alongside valid propagator', async () => {
      process.env.OTEL_PROPAGATORS = 'b3, none';
      const sdk = new NodeSDK({
        traceExporter: new ConsoleSpanExporter(),
        autoDetectResources: false,
      });

      sdk.start();

      assert.deepStrictEqual(propagation.fields(), []);

      await sdk.shutdown();
    });

    it('should not register propagators OTEL_PROPAGATORS contains valid propagator but option is set to null', async () => {
      process.env.OTEL_PROPAGATORS = 'b3';
      const sdk = new NodeSDK({
        traceExporter: new ConsoleSpanExporter(),
        autoDetectResources: false,
        textMapPropagator: null,
      });

      sdk.start();

      assert.deepStrictEqual(propagation.fields(), []);

      await sdk.shutdown();
    });
  });

  async function waitForNumberOfMetrics(
    exporter: InMemoryMetricExporter,
    numberOfMetrics: number
  ): Promise<void> {
    if (numberOfMetrics <= 0) {
      throw new Error('numberOfMetrics must be greater than or equal to 0');
    }

    let totalExports = 0;
    while (totalExports < numberOfMetrics) {
      await new Promise(resolve => setTimeout(resolve, 20));
      const exportedMetrics = exporter.getMetrics();
      totalExports = exportedMetrics.length;
    }
  }

  it('should register meter views when provided', async () => {
    const exporter = new InMemoryMetricExporter(
      AggregationTemporality.CUMULATIVE
    );
    const metricReader = new PeriodicExportingMetricReader({
      exporter: exporter,
      exportIntervalMillis: 100,
      exportTimeoutMillis: 100,
    });

    const sdk = new NodeSDK({
      metricReaders: [metricReader],
      views: [
        {
          name: 'test-view',
          instrumentName: 'test_counter',
          instrumentType: InstrumentType.COUNTER,
        },
      ],
      autoDetectResources: false,
    });

    sdk.start();

    assertDefaultContextManagerRegistered();
    assertDefaultPropagatorRegistered();

    assert.ok(
      setGlobalTracerProviderSpy.called === false,
      'tracer provider should not have changed'
    );

    const meterProvider = metrics.getMeterProvider() as MeterProvider;
    assert.ok(meterProvider);

    const meter = meterProvider.getMeter('NodeSDKViews', '1.0.0');
    const counter = meter.createCounter('test_counter', {
      description: 'a test description',
    });
    counter.add(10);

    await waitForNumberOfMetrics(exporter, 1);
    const exportedMetrics = exporter.getMetrics();
    const [firstExportedMetric] = exportedMetrics;
    assert.ok(firstExportedMetric, 'should have one exported metric');
    const [firstScopeMetric] = firstExportedMetric.scopeMetrics;
    assert.ok(firstScopeMetric, 'should have one scope metric');
    assert.ok(
      firstScopeMetric.scope.name === 'NodeSDKViews',
      'scope should match created view'
    );
    assert.ok(
      firstScopeMetric.metrics.length > 0,
      'should have at least one metrics entry'
    );
    const [firstMetricRecord] = firstScopeMetric.metrics;
    assert.ok(
      firstMetricRecord.descriptor.name === 'test-view',
      'should have renamed counter metric'
    );

    await sdk.shutdown();
    delete process.env.OTEL_TRACES_EXPORTER;
  });

  describe('shutdown', () => {
    it('should wait for every provider before rejecting', async () => {
      const failure = new Error('final export failed');
      let meterProviderFinished = false;
      Sinon.stub(TracerProvider.prototype, 'shutdown').rejects(failure);
      Sinon.stub(MeterProvider.prototype, 'shutdown').callsFake(
        () =>
          new Promise<void>(resolve =>
            setTimeout(() => {
              meterProviderFinished = true;
              resolve();
            }, 10)
          )
      );
      const sdk = new NodeSDK({
        spanProcessors: [new NoopSpanProcessor()],
        metricReaders: [
          new PeriodicExportingMetricReader({
            exporter: new ConsoleMetricExporter(),
          }),
        ],
        autoDetectResources: false,
      });
      sdk.start();

      await assert.rejects(sdk.shutdown(), error => {
        assert.strictEqual(error, failure);
        assert.strictEqual(meterProviderFinished, true);
        return true;
      });
    });
  });

  describe('detectResources', async () => {
    beforeEach(() => {
      process.env.OTEL_RESOURCE_ATTRIBUTES =
        'service.instance.id=627cc493,service.name=my-service,service.namespace=default,service.version=0.0.1';
    });

    afterEach(() => {
      delete process.env.OTEL_RESOURCE_ATTRIBUTES;
    });

    describe('with a custom resource', () => {
      it('returns a merged resource', async () => {
        const sdk = new NodeSDK({
          autoDetectResources: true,
          resourceDetectors: [
            processDetector,
            {
              detect(): DetectedResource {
                return {
                  attributes: { customAttr: 'someValue' },
                };
              },
            },
            envDetector,
            hostDetector,
          ],
        });
        sdk.start();
        const resource = sdk['_resource'];
        await resource.waitForAsyncAttributes?.();

        assert.strictEqual(resource.attributes['customAttr'], 'someValue');

        assertServiceResource(resource, {
          instanceId: '627cc493',
          name: 'my-service',
          namespace: 'default',
          version: '0.0.1',
        });
        await sdk.shutdown();
      });
    });

    describe('default resource detectors', () => {
      it('default detectors populate values properly', async () => {
        const sdk = new NodeSDK();
        sdk.start();
        const resource = sdk['_resource'];
        await resource.waitForAsyncAttributes?.();

        assertServiceResource(resource, {
          instanceId: '627cc493',
          name: 'my-service',
          namespace: 'default',
          version: '0.0.1',
        });

        assert.notEqual(resource.attributes[ATTR_PROCESS_PID], undefined);
        assert.notEqual(resource.attributes[ATTR_HOST_NAME], undefined);
      });
    });

    describe('with a buggy detector', () => {
      it('returns a merged resource', async () => {
        const sdk = new NodeSDK({
          autoDetectResources: true,
          resourceDetectors: [
            processDetector,
            {
              detect() {
                throw new Error('Buggy detector');
              },
            },
            envDetector,
            hostDetector,
          ],
        });

        sdk.start();
        const resource = sdk['_resource'];
        await resource.waitForAsyncAttributes?.();

        assertServiceResource(resource, {
          instanceId: '627cc493',
          name: 'my-service',
          namespace: 'default',
          version: '0.0.1',
        });
        await sdk.shutdown();
      });
    });

    describe('with a diag logger', () => {
      // Local function to test if a mocked method is ever called with regex matching for an argument.
      // Needed because of race condition with parallel detectors.
      const callArgsMatches = (
        mockedFunction: Sinon.SinonSpy,
        regex: RegExp
      ): boolean => {
        return mockedFunction.getCalls().some(call => {
          return call.args.some(callArgs => regex.test(callArgs.toString()));
        });
      };

      describe('with unknown OTEL_NODE_RESOURCE_DETECTORS value', () => {
        before(() => {
          process.env.OTEL_NODE_RESOURCE_DETECTORS = 'env,os,no-such-detector';
        });

        after(() => {
          delete process.env.OTEL_NODE_RESOURCE_DETECTORS;
        });

        // 1. If not auto-detecting resources, then NodeSDK should not
        //    complain about `OTEL_NODE_RESOURCE_DETECTORS` values.
        // 2. If given resourceDetectors, then NodeSDK should not complain
        //    about `OTEL_NODE_RESOURCE_DETECTORS` values.
        //
        // Practically, these tests help ensure that there is no spurious
        // diag error message when using OTEL_NODE_RESOURCE_DETECTORS with
        // @opentelemetry/auto-instrumentations-node, which supports more values
        // than this package (e.g. 'gcp').
        it('does not diag.warn when not using the envvar', async () => {
          const diagMocks = {
            error: Sinon.fake(),
            warn: Sinon.fake(),
            info: Sinon.fake(),
            debug: Sinon.fake(),
            verbose: Sinon.fake(),
          };
          diag.setLogger(diagMocks, DiagLogLevel.DEBUG);

          const sdk1 = new NodeSDK({
            autoDetectResources: false,
          });
          sdk1.start();
          await sdk1.shutdown();

          const sdk2 = new NodeSDK({
            resourceDetectors: [envDetector],
          });
          sdk2.start();
          await sdk2.shutdown();

          assert.ok(
            !callArgsMatches(diagMocks.error, /no-such-detector/),
            'diag.error() messages do not mention "no-such-detector"'
          );
        });
      });

      describe('with a faulty environment variable', () => {
        beforeEach(() => {
          process.env.OTEL_RESOURCE_ATTRIBUTES = 'bad=' + 'x'.repeat(300);
        });

        it('prints correct error messages when EnvDetector has an invalid variable', async () => {
          const sdk = new NodeSDK({
            autoDetectResources: true,
          });
          const mockedLoggerMethod = Sinon.fake();
          diag.setLogger(
            {
              debug: mockedLoggerMethod,
            } as any,
            DiagLogLevel.DEBUG
          );

          sdk.start();

          assert.ok(
            callArgsMatches(
              mockedLoggerMethod,
              /EnvDetector failed: Attribute value exceeds the maximum length of 255 characters/
            )
          );
          await sdk.shutdown();
        });
      });
    });
  });

  describe('configureServiceName', async () => {
    afterEach(function () {
      delete process.env.OTEL_RESOURCE_ATTRIBUTES;
      delete process.env.OTEL_SERVICE_NAME;
    });

    it('should configure service name via config', async () => {
      const sdk = new NodeSDK({
        serviceName: 'config-set-name',
      });

      sdk.start();
      const resource = sdk['_resource'];

      assertServiceResource(resource, {
        name: 'config-set-name',
      });
      await sdk.shutdown();
    });

    it('should configure service name via OTEL_SERVICE_NAME env var', async () => {
      process.env.OTEL_SERVICE_NAME = 'env-set-name';
      const sdk = new NodeSDK();

      sdk.start();
      const resource = sdk['_resource'];
      await resource.waitForAsyncAttributes?.();

      assertServiceResource(resource, {
        name: 'env-set-name',
      });
      await sdk.shutdown();
    });

    it('should favor config set service name over OTEL_SERVICE_NAME env set service name', async () => {
      process.env.OTEL_SERVICE_NAME = 'env-set-name';
      const sdk = new NodeSDK({
        serviceName: 'config-set-name',
      });

      sdk.start();
      const resource = sdk['_resource'];
      await resource.waitForAsyncAttributes?.();

      assertServiceResource(resource, {
        name: 'config-set-name',
      });
      await sdk.shutdown();
    });

    it('should configure service name via OTEL_RESOURCE_ATTRIBUTES env var', async () => {
      process.env.OTEL_RESOURCE_ATTRIBUTES =
        'service.name=resource-env-set-name,service.instance.id=my-instance-id';
      const sdk = new NodeSDK();

      sdk.start();
      const resource = sdk['_resource'];
      await resource.waitForAsyncAttributes?.();

      assertServiceResource(resource, {
        name: 'resource-env-set-name',
        instanceId: 'my-instance-id',
      });
      await sdk.shutdown();
    });

    it('should favor config set service name over OTEL_RESOURCE_ATTRIBUTES env set service name', async () => {
      process.env.OTEL_RESOURCE_ATTRIBUTES =
        'service.name=resource-env-set-name,service.instance.id=my-instance-id';
      const sdk = new NodeSDK({
        serviceName: 'config-set-name',
      });

      sdk.start();
      const resource = sdk['_resource'];
      await resource.waitForAsyncAttributes?.();

      assertServiceResource(resource, {
        name: 'config-set-name',
        instanceId: 'my-instance-id',
      });
      await sdk.shutdown();
    });
  });

  describe('service.instance.id resource attribute', async () => {
    afterEach(function () {
      delete process.env.OTEL_NODE_RESOURCE_DETECTORS;
      delete process.env.OTEL_RESOURCE_ATTRIBUTES;
    });

    it('should be added by default', async () => {
      const sdk = new NodeSDK();
      sdk.start();
      const resource = sdk['_resource'];
      await resource.waitForAsyncAttributes?.();

      assertServiceInstanceIdIsUUID(resource);
      await sdk.shutdown();
    });

    it('should configure service instance id via OTEL_RESOURCE_ATTRIBUTES env var', async () => {
      process.env.OTEL_RESOURCE_ATTRIBUTES =
        'service.instance.id=627cc493,service.name=my-service,service.namespace=default';
      const sdk = new NodeSDK();

      sdk.start();
      const resource = sdk['_resource'];
      await resource.waitForAsyncAttributes?.();

      assertServiceResource(resource, {
        name: 'my-service',
        instanceId: '627cc493',
      });
      await sdk.shutdown();
    });

    it('should configure service instance id via OTEL_NODE_RESOURCE_DETECTORS env var', async () => {
      process.env.OTEL_NODE_RESOURCE_DETECTORS = 'env,host,os,serviceinstance';
      const sdk = new NodeSDK();

      sdk.start();
      const resource = sdk['_resource'];
      await resource.waitForAsyncAttributes?.();

      assertServiceInstanceIdIsUUID(resource);
      await sdk.shutdown();
    });

    it('should configure service instance id with random UUID', async () => {
      const sdk = new NodeSDK({
        autoDetectResources: true,
        resourceDetectors: [
          processDetector,
          envDetector,
          hostDetector,
          serviceInstanceIdDetector,
        ],
      });

      sdk.start();
      const resource = sdk['_resource'];
      await resource.waitForAsyncAttributes?.();

      assertServiceInstanceIdIsUUID(resource);
      await sdk.shutdown();
    });

    it('should configure service instance id with service instance id from env variable taking priority over random UUID', async () => {
      process.env.OTEL_RESOURCE_ATTRIBUTES =
        'service.instance.id=custom-service,service.name=my-service';
      process.env.OTEL_NODE_RESOURCE_DETECTORS = 'all';
      const sdk = new NodeSDK({
        autoDetectResources: true,
      });

      sdk.start();
      const resource = sdk['_resource'];
      await resource.waitForAsyncAttributes?.();

      assertServiceResource(resource, {
        name: 'my-service',
        instanceId: 'custom-service',
      });
      await sdk.shutdown();
    });

    it('service.instance.id from "env" detector wins if it is last', async () => {
      process.env.OTEL_RESOURCE_ATTRIBUTES =
        'service.instance.id=custom-service,service.name=my-service';
      process.env.OTEL_NODE_RESOURCE_DETECTORS = 'serviceinstance,env';
      const sdk = new NodeSDK({
        autoDetectResources: true,
      });

      sdk.start();
      const resource = sdk['_resource'];
      await resource.waitForAsyncAttributes?.();

      assertServiceResource(resource, {
        name: 'my-service',
        instanceId: 'custom-service',
      });
      await sdk.shutdown();
    });

    it('"serviceinstance" detector beats "env" if it is last', async () => {
      process.env.OTEL_RESOURCE_ATTRIBUTES =
        'service.instance.id=custom-service,service.name=my-service';
      process.env.OTEL_NODE_RESOURCE_DETECTORS = 'env,serviceinstance';
      const sdk = new NodeSDK({
        autoDetectResources: true,
      });

      sdk.start();
      const resource = sdk['_resource'];
      await resource.waitForAsyncAttributes?.();

      assertServiceInstanceIdIsUUID(resource);
      await sdk.shutdown();
    });
  });

  describe('A disabled SDK should be no-op', () => {
    beforeEach(() => {
      process.env.OTEL_SDK_DISABLED = 'TrUe';
    });

    afterEach(() => {
      delete process.env.OTEL_SDK_DISABLED;
      delete process.env.OTEL_PROPAGATORS;
    });

    it('should configure context and propagation without starting signal components', async () => {
      process.env.OTEL_PROPAGATORS = 'tracecontext,baggage';
      const detect = Sinon.spy(() => ({
        attributes: { detected: true },
      }));
      const instrumentation = new TestInstrumentation('test', '1.0.0', {
        enabled: false,
      });
      const enableInstrumentation = Sinon.spy(instrumentation, 'enable');
      const sdk = new NodeSDK({
        instrumentations: [instrumentation],
        resourceDetectors: [{ detect }],
      });

      sdk.start();

      assertDefaultContextManagerRegistered();
      assertTraceContextAndBaggagePropagation();
      assert.ok(setGlobalTracerProviderSpy.notCalled);
      assert.ok(setGlobalMeterProviderSpy.notCalled);
      assert.ok(setGlobalLoggerProviderSpy.notCalled);
      assert.ok(enableInstrumentation.notCalled);
      assert.ok(detect.notCalled);
      assert.strictEqual(sdk['_tracerProvider'], undefined);
      assert.strictEqual(sdk['_meterProvider'], undefined);
      assert.strictEqual(sdk['_loggerProvider'], undefined);

      await sdk.shutdown();
    });

    it('should not create env metric exporters', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'console';
      const sdk = new NodeSDK({});

      assert.strictEqual(sdk['_meterProviderConfig'], undefined);

      sdk.start();
      await sdk.shutdown();
    });

    it('should honor OTEL_PROPAGATORS=none', async () => {
      process.env.OTEL_PROPAGATORS = 'none';
      const sdk = new NodeSDK({});

      sdk.start();

      assertDefaultContextManagerRegistered();
      assert.deepStrictEqual(propagation.fields(), []);

      await sdk.shutdown();
    });

    it('should not register a meter provider if a reader is provided', async () => {
      const exporter = new ConsoleMetricExporter();
      const metricReader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: 100,
        exportTimeoutMillis: 100,
      });

      const sdk = new NodeSDK({
        metricReaders: [metricReader],
        autoDetectResources: false,
      });
      sdk.start();

      assert.ok(!(metrics.getMeterProvider() instanceof MeterProvider));

      await sdk.shutdown();
    });

    describe('detectResources should be no-op', async () => {
      beforeEach(() => {
        process.env.OTEL_RESOURCE_ATTRIBUTES =
          'service.instance.id=627cc493,service.name=my-service,service.namespace=default,service.version=0.0.1';
      });

      afterEach(() => {
        delete process.env.OTEL_RESOURCE_ATTRIBUTES;
      });

      it('detectResources will not read resources from env or manually', async () => {
        const sdk = new NodeSDK({
          autoDetectResources: true,
          resourceDetectors: [
            processDetector,
            {
              detect(): DetectedResource {
                return {
                  attributes: { customAttr: 'someValue' },
                };
              },
            },
            envDetector,
            hostDetector,
          ],
        });
        sdk.start();
        const resource = sdk['_resource'];
        await resource.waitForAsyncAttributes?.();

        assert.deepStrictEqual(resource, defaultResource());
        await sdk.shutdown();
      });
    });
  });

  describe('configure IdGenerator', async () => {
    class CustomIdGenerator implements IdGenerator {
      generateTraceId(): string {
        return 'constant-test-trace-id';
      }
      generateSpanId(): string {
        return 'constant-test-span-id';
      }
    }

    it('should configure IdGenerator via config', async () => {
      const idGenerator = new CustomIdGenerator();
      const spanProcessor = new SimpleSpanProcessor({
        exporter: new ConsoleSpanExporter(),
      });
      const sdk = new NodeSDK({
        idGenerator,
        spanProcessors: [spanProcessor],
      });
      sdk.start();

      const span = trace.getTracer('test').startSpan('testName');
      span.end();

      assert.strictEqual(span.spanContext().spanId, 'constant-test-span-id');
      assert.strictEqual(span.spanContext().traceId, 'constant-test-trace-id');
      await sdk.shutdown();
    });
  });

  describe('configuring logger provider from env', () => {
    let stubLogger: Sinon.SinonStub;

    beforeEach(() => {
      stubLogger = Sinon.stub(diag, 'info');
      delete process.env.OTEL_LOGS_EXPORTER;
      delete process.env.OTEL_METRICS_EXPORTER;
      delete process.env.OTEL_TRACES_EXPORTER;
    });

    afterEach(() => {
      stubLogger.reset();
      delete process.env.OTEL_LOGS_EXPORTER;
      delete process.env.OTEL_EXPORTER_OTLP_LOGS_PROTOCOL;
      delete process.env.OTEL_EXPORTER_OTLP_PROTOCOL;
      delete process.env.OTEL_TRACES_EXPORTER;
      delete process.env.OTEL_METRICS_EXPORTER;
      delete process.env.OTEL_LOGRECORD_ATTRIBUTE_COUNT_LIMIT;
      delete process.env.OTEL_LOGRECORD_ATTRIBUTE_VALUE_LENGTH_LIMIT;
    });

    it('should not register the provider if OTEL_LOGS_EXPORTER contains none', async () => {
      process.env.OTEL_LOGS_EXPORTER = 'console,none';
      const sdk = new NodeSDK();
      sdk.start();
      assert.strictEqual(
        stubLogger.args[0][0],
        'OTEL_LOGS_EXPORTER contains "none". Logger provider will not be initialized.'
      );

      assert.ok(
        setGlobalLoggerProviderSpy.callCount === 0,
        'logger provider should not have changed'
      );
      await sdk.shutdown();
    });

    it('should use otlp with http/protobuf by default', async () => {
      const sdk = new NodeSDK();
      sdk.start();
      const loggerProvider = logs.getLoggerProvider();
      const sharedState = (loggerProvider as any)['_sharedState'];
      assert.ok(
        sharedState.registeredLogRecordProcessors[0]._exporter instanceof
          OTLPProtoLogExporter
      );
      await sdk.shutdown();
    });

    it('should set up all allowed exporters', async () => {
      process.env.OTEL_LOGS_EXPORTER = 'console,otlp';
      const sdk = new NodeSDK();

      sdk.start();

      const loggerProvider = logs.getLoggerProvider();
      const sharedState = (loggerProvider as any)['_sharedState'];
      assert.ok(sharedState.registeredLogRecordProcessors.length === 2);
      assert.ok(
        sharedState.registeredLogRecordProcessors[0]._exporter instanceof
          ConsoleLogRecordExporter
      );
      assert.ok(
        sharedState.registeredLogRecordProcessors[0] instanceof
          SimpleLogRecordProcessor
      );
      // defaults to http/protobuf
      assert.ok(
        sharedState.registeredLogRecordProcessors[1]._exporter instanceof
          OTLPProtoLogExporter
      );
      assert.ok(
        sharedState.registeredLogRecordProcessors[1] instanceof
          BatchLogRecordProcessor
      );
      await sdk.shutdown();
    });

    it('should use OTEL_EXPORTER_OTLP_LOGS_PROTOCOL for otlp protocol', async () => {
      process.env.OTEL_LOGS_EXPORTER = 'otlp';
      process.env.OTEL_EXPORTER_OTLP_LOGS_PROTOCOL = 'grpc';
      const sdk = new NodeSDK();

      sdk.start();

      const loggerProvider = logs.getLoggerProvider();
      const sharedState = (loggerProvider as any)['_sharedState'];
      assert.ok(sharedState.registeredLogRecordProcessors.length === 1);
      assert.ok(
        sharedState.registeredLogRecordProcessors[0]._exporter instanceof
          OTLPGrpcLogExporter
      );
      await sdk.shutdown();
    });

    it('should use OTLPHttpLogExporter when http/json is set', async () => {
      process.env.OTEL_LOGS_EXPORTER = 'otlp';
      process.env.OTEL_EXPORTER_OTLP_LOGS_PROTOCOL = 'http/json';
      const sdk = new NodeSDK();

      sdk.start();

      const loggerProvider = logs.getLoggerProvider();
      const sharedState = (loggerProvider as any)['_sharedState'];
      assert.ok(sharedState.registeredLogRecordProcessors.length === 1);
      assert.ok(
        sharedState.registeredLogRecordProcessors[0]._exporter instanceof
          OTLPHttpLogExporter
      );
      await sdk.shutdown();
    });

    it('should fall back to OTEL_EXPORTER_OTLP_PROTOCOL', async () => {
      process.env.OTEL_LOGS_EXPORTER = 'otlp';
      process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'grpc';
      const sdk = new NodeSDK();

      sdk.start();

      const loggerProvider = logs.getLoggerProvider();
      const sharedState = (loggerProvider as any)['_sharedState'];
      assert.ok(sharedState.registeredLogRecordProcessors.length === 1);
      assert.ok(
        sharedState.registeredLogRecordProcessors[0]._exporter instanceof
          OTLPGrpcLogExporter
      );
      await sdk.shutdown();
    });

    it('should fall back to http/protobuf if invalid protocol is set', async () => {
      process.env.OTEL_LOGS_EXPORTER = 'otlp';
      process.env.OTEL_EXPORTER_OTLP_LOGS_PROTOCOL = 'grpc2';
      const sdk = new NodeSDK();

      sdk.start();

      const loggerProvider = logs.getLoggerProvider();
      const sharedState = (loggerProvider as any)['_sharedState'];
      assert.ok(sharedState.registeredLogRecordProcessors.length === 1);
      assert.ok(
        sharedState.registeredLogRecordProcessors[0]._exporter instanceof
          OTLPProtoLogExporter
      );
      await sdk.shutdown();
    });

    it('should apply OTEL_LOGRECORD_ATTRIBUTE_COUNT_LIMIT and OTEL_LOGRECORD_ATTRIBUTE_VALUE_LENGTH_LIMIT', async () => {
      // arrange
      process.env.OTEL_LOGRECORD_ATTRIBUTE_COUNT_LIMIT = '2';
      process.env.OTEL_LOGRECORD_ATTRIBUTE_VALUE_LENGTH_LIMIT = '10';

      const logRecordExporter = new InMemoryLogRecordExporter();
      const logRecordProcessor = new SimpleLogRecordProcessor({
        exporter: logRecordExporter,
      });
      const sdk = new NodeSDK({
        logRecordProcessors: [logRecordProcessor],
        autoDetectResources: false,
      });

      sdk.start();
      const logger = logs.getLogger('test-logger', '1.0.0');

      // act
      logger.emit({
        attributes: {
          shortAttr: 'short',
          longAttr: 'abcdefghijklmnopqrstuvwxyz', // Should be truncated to 10 chars
          droppedAttr: 'dropped', // should be dropped
        },
      });

      const logRecords = logRecordExporter.getFinishedLogRecords();
      assert.strictEqual(logRecords.length, 1);

      // Verify attribute count limit was applied
      const record = logRecords[0];
      const attributeCount = Object.keys(record.attributes).length;
      assert.strictEqual(attributeCount, 2);
      assert.strictEqual(record.droppedAttributesCount, 1);
      assert.strictEqual(record.attributes.shortAttr, 'short');
      assert.strictEqual(
        record.attributes.longAttr,
        'abcdefghij',
        'Long attribute should be truncated to 10 characters'
      );

      await sdk.shutdown();
    });
  });

  describe('configuring metric provider from env', () => {
    let infoStub: Sinon.SinonStub;
    let warnStub: Sinon.SinonStub;

    beforeEach(() => {
      infoStub = Sinon.stub(diag, 'info');
      warnStub = Sinon.stub(diag, 'warn');
      delete process.env.OTEL_LOGS_EXPORTER;
      delete process.env.OTEL_METRICS_EXPORTER;
      delete process.env.OTEL_TRACES_EXPORTER;
    });

    afterEach(() => {
      Sinon.restore();
      delete process.env.OTEL_METRIC_EXPORT_INTERVAL;
      delete process.env.OTEL_METRIC_EXPORT_TIMEOUT;
      delete process.env.OTEL_METRICS_EXPORTER;
      delete process.env.OTEL_EXPORTER_OTLP_METRICS_PROTOCOL;
      delete process.env.OTEL_EXPORTER_METRICS_PROTOCOL;
    });

    it('should not register the provider if OTEL_METRICS_EXPORTER contains none', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'console,none';
      const sdk = new NodeSDK();
      sdk.start();
      assert.ok(!(metrics.getMeterProvider() instanceof MeterProvider));
      assert.strictEqual(
        infoStub.args[0][0],
        'OTEL_METRICS_EXPORTER contains "none". Metric provider will not be initialized.'
      );
      await sdk.shutdown();
    });

    it('should use console with default interval and timeout', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'console';
      const sdk = new NodeSDK();
      sdk.start();
      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];
      assert.ok(
        sharedState.metricCollectors[0]._metricReader._exporter instanceof
          ConsoleMetricExporter
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportInterval,
        60000
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportTimeout,
        30000
      );
      await sdk.shutdown();
    });

    it('should use otlp with gRPC and default interval and timeout', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'otlp';
      process.env.OTEL_EXPORTER_OTLP_METRICS_PROTOCOL = 'grpc';
      const sdk = new NodeSDK();
      sdk.start();
      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];
      assert.ok(
        sharedState.metricCollectors[0]._metricReader._exporter instanceof
          OTLPGrpcMetricExporter
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportInterval,
        60000
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportTimeout,
        30000
      );
      await sdk.shutdown();
    });

    it('should use otlp with http/protobuf and default interval and timeout', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'otlp';
      process.env.OTEL_EXPORTER_OTLP_METRICS_PROTOCOL = 'http/protobuf';
      const sdk = new NodeSDK();
      sdk.start();
      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];
      assert.ok(
        sharedState.metricCollectors[0]._metricReader._exporter instanceof
          OTLPProtoMetricExporter
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportInterval,
        60000
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportTimeout,
        30000
      );
      await sdk.shutdown();
    });

    it('should use otlp with http/json and default interval and timeout', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'otlp';
      process.env.OTEL_EXPORTER_OTLP_METRICS_PROTOCOL = 'http/json';
      const sdk = new NodeSDK();
      sdk.start();
      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];
      assert.ok(
        sharedState.metricCollectors[0]._metricReader._exporter instanceof
          OTLPHttpMetricExporter
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportInterval,
        60000
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportTimeout,
        30000
      );
      await sdk.shutdown();
    });

    it('should fall back to OTEL_EXPORTER_OTLP_PROTOCOL', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'otlp';
      process.env.OTEL_EXPORTER_OTLP_METRICS_PROTOCOL = 'grpc';
      const sdk = new NodeSDK();
      sdk.start();
      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];
      assert.ok(
        sharedState.metricCollectors[0]._metricReader._exporter instanceof
          OTLPGrpcMetricExporter
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportInterval,
        60000
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportTimeout,
        30000
      );
      await sdk.shutdown();
    });

    it('should fall back to http/protobuf if invalid protocol is set', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'otlp';
      process.env.OTEL_EXPORTER_OTLP_METRICS_PROTOCOL = 'grpcx';
      const sdk = new NodeSDK();
      sdk.start();
      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];
      assert.ok(
        sharedState.metricCollectors[0]._metricReader._exporter instanceof
          OTLPProtoMetricExporter
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportInterval,
        60000
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportTimeout,
        30000
      );
      await sdk.shutdown();
    });

    it('should fall back to http/protobuf if protocol is not  set', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'otlp';
      delete process.env.OTEL_EXPORTER_OTLP_METRICS_PROTOCOL;
      const sdk = new NodeSDK();
      sdk.start();
      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];
      assert.ok(
        sharedState.metricCollectors[0]._metricReader._exporter instanceof
          OTLPProtoMetricExporter
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportInterval,
        60000
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportTimeout,
        30000
      );
      await sdk.shutdown();
    });

    it('should use otlp with http/protobuf and use user defined flushing settings', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'otlp';
      process.env.OTEL_METRIC_EXPORT_INTERVAL = '200';
      process.env.OTEL_METRIC_EXPORT_TIMEOUT = '150';
      delete process.env.OTEL_EXPORTER_OTLP_METRICS_PROTOCOL;
      const sdk = new NodeSDK();
      sdk.start();
      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];
      assert.ok(
        sharedState.metricCollectors[0]._metricReader._exporter instanceof
          OTLPProtoMetricExporter
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportInterval,
        200
      );
      assert.strictEqual(
        sharedState.metricCollectors[0]._metricReader._exportTimeout,
        150
      );
      await sdk.shutdown();
    });

    it('should clamp OTEL_METRIC_EXPORT_TIMEOUT to OTEL_METRIC_EXPORT_INTERVAL when timeout exceeds interval and log warning', async function () {
      process.env.OTEL_METRICS_EXPORTER = 'otlp';
      process.env.OTEL_METRIC_EXPORT_INTERVAL = '100';
      process.env.OTEL_METRIC_EXPORT_TIMEOUT = '200';
      const sdk = new NodeSDK();

      assert.doesNotThrow(() => sdk.start());

      // expect a warning since timeout was explicitly set
      Sinon.assert.calledWithMatch(
        warnStub,
        Sinon.match(/OTEL_METRIC_EXPORT_TIMEOUT.*Clamping/)
      );

      await sdk.shutdown();
    });

    it('should clamp default OTEL_METRIC_EXPORT_TIMEOUT to OTEL_METRIC_EXPORT_INTERVAL when interval is low and log info', async function () {
      process.env.OTEL_METRICS_EXPORTER = 'otlp';
      process.env.OTEL_METRIC_EXPORT_INTERVAL = '100';
      const sdk = new NodeSDK();

      assert.doesNotThrow(() => sdk.start());

      // expect a info log since timeout was not explicitly set
      Sinon.assert.calledWithMatch(
        infoStub,
        Sinon.match(/OTEL_METRIC_EXPORT_TIMEOUT.*Clamping/)
      );
      await sdk.shutdown();
    });

    it('should warn when OTEL_METRIC_EXPORT_INTERVAL is set to invalid value', async function () {
      process.env.OTEL_METRICS_EXPORTER = 'otlp';
      process.env.OTEL_METRIC_EXPORT_INTERVAL = '-1';
      const sdk = new NodeSDK();

      assert.doesNotThrow(() => sdk.start());

      // expect a info log since timeout was not explicitly set
      Sinon.assert.calledWithMatch(
        warnStub,
        Sinon.match(/OTEL_METRIC_EXPORT_INTERVAL.*invalid/)
      );
      await sdk.shutdown();
    });

    it('should warn when OTEL_METRIC_EXPORT_TIMEOUT is set to invalid value', async function () {
      process.env.OTEL_METRICS_EXPORTER = 'otlp';
      process.env.OTEL_METRIC_EXPORT_TIMEOUT = '-1';
      const sdk = new NodeSDK();

      assert.doesNotThrow(() => sdk.start());

      // expect a info log since timeout was not explicitly set
      Sinon.assert.calledWithMatch(
        warnStub,
        Sinon.match(/OTEL_METRIC_EXPORT_TIMEOUT.*invalid/)
      );
      await sdk.shutdown();
    });

    it('should use prometheus if that is set', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'prometheus';
      process.env.OTEL_EXPORTER_PROMETHEUS_HOST = '127.0.0.1';
      process.env.OTEL_EXPORTER_PROMETHEUS_PORT = '1234';
      delete process.env.OTEL_EXPORTER_OTLP_METRICS_PROTOCOL;
      const startServerStub = Sinon.stub(
        PrometheusMetricExporter.prototype,
        'startServer'
      ).resolves();
      const sdk = new NodeSDK();
      sdk.start();
      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];
      const metricReader = sharedState.metricCollectors[0]._metricReader;
      assert.ok(metricReader instanceof PrometheusMetricExporter);
      assert.strictEqual(metricReader['_host'], '127.0.0.1');
      assert.strictEqual(metricReader['_port'], 1234);
      Sinon.assert.calledOnce(startServerStub);
      await sdk.shutdown();
    });

    it('should use prometheus defaults for invalid environment values', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'prometheus';
      process.env.OTEL_EXPORTER_PROMETHEUS_HOST = ' ';
      process.env.OTEL_EXPORTER_PROMETHEUS_PORT = 'invalid';
      delete process.env.OTEL_EXPORTER_OTLP_METRICS_PROTOCOL;
      Sinon.stub(PrometheusMetricExporter.prototype, 'startServer').resolves();
      const sdk = new NodeSDK();
      sdk.start();
      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];
      const metricReader = sharedState.metricCollectors[0]._metricReader;
      assert.strictEqual(
        metricReader['_host'],
        PrometheusMetricExporter.DEFAULT_OPTIONS.host
      );
      assert.strictEqual(
        metricReader['_port'],
        PrometheusMetricExporter.DEFAULT_OPTIONS.port
      );
      await sdk.shutdown();
    });

    it('should use default grpc otlp exporter when empty value is provided for exporter via env', async () => {
      process.env.OTEL_METRICS_EXPORTER = '';
      const sdk = new NodeSDK();
      sdk.start();

      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];
      assert.ok(
        sharedState.metricCollectors[0]._metricReader._exporter instanceof
          OTLPProtoMetricExporter
      );
      await sdk.shutdown();
    });

    it('should not register the same exporter twice', async () => {
      process.env.OTEL_METRICS_EXPORTER = 'console,otlp,console';
      const sdk = new NodeSDK();
      sdk.start();

      const meterProvider = metrics.getMeterProvider();
      const sharedState = (meterProvider as any)['_sharedState'];

      assert.ok(sharedState.metricCollectors.length === 2);
      assert.ok(
        sharedState.metricCollectors[0]._metricReader._exporter instanceof
          ConsoleMetricExporter
      );
      assert.ok(
        sharedState.metricCollectors[1]._metricReader._exporter instanceof
          OTLPProtoMetricExporter
      );

      await sdk.shutdown();
    });
  });

  describe('setup trace exporter from env', () => {
    let stubLoggerError: Sinon.SinonStub;

    const getSdkSpanProcessors = (sdk: NodeSDK) => {
      const tracerProvider = sdk['_tracerProvider'];

      assert.ok(tracerProvider instanceof TracerProvider);

      const activeSpanProcessor = tracerProvider['_activeSpanProcessor'];

      assert.ok(activeSpanProcessor.constructor.name === 'MultiSpanProcessor');

      return (activeSpanProcessor as any)['_spanProcessors'] as SpanProcessor[];
    };

    beforeEach(() => {
      stubLoggerError = Sinon.stub(diag, 'warn');
      delete process.env.OTEL_LOGS_EXPORTER;
      delete process.env.OTEL_METRICS_EXPORTER;
      delete process.env.OTEL_TRACES_EXPORTER;
    });

    afterEach(() => {
      delete process.env.OTEL_EXPORTER_OTLP_PROTOCOL;
      delete process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL;
      delete process.env.OTEL_TRACES_EXPORTER;
      stubLoggerError.restore();
    });

    it('should use default exporter when nor env neither SDK config is given', async () => {
      const sdk = new NodeSDK();
      sdk.start();
      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 1);
      assert.ok(listOfProcessors[0] instanceof BatchSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof OTLPProtoTraceExporter
      );
      await sdk.shutdown();
    });

    it('should ignore default env exporter when user provides exporter in sdk config', async () => {
      const traceExporter = new ConsoleSpanExporter();
      const sdk = new NodeSDK({
        traceExporter,
      });
      sdk.start();
      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 1);
      assert.ok(listOfProcessors[0] instanceof BatchSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof ConsoleSpanExporter
      );
      await sdk.shutdown();
    });

    it('should ignore default env exporter when user provides span processor in sdk config', async () => {
      const exporter = new ConsoleSpanExporter();
      const spanProcessor = new SimpleSpanProcessor({ exporter });
      const sdk = new NodeSDK({
        spanProcessors: [spanProcessor],
      });
      sdk.start();
      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 1);
      assert.ok(listOfProcessors[0] instanceof SimpleSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof ConsoleSpanExporter
      );
      await sdk.shutdown();
    });

    it('should ignore exporter form env if another is provided in sdk config', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'console';
      const traceExporter = new OTLPTraceExporter();
      const sdk = new NodeSDK({
        traceExporter,
      });
      sdk.start();
      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 1);
      assert.ok(listOfProcessors[0] instanceof BatchSpanProcessor);
      assert.ok(listOfProcessors[0]['_exporter'] instanceof OTLPTraceExporter);
      await sdk.shutdown();
    });

    it('should only create one span processor when configured using env vars and config', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'console';
      const sdk = new NodeSDK({
        sampler: new AlwaysOffSampler(),
      });
      sdk.start();
      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(
        sdk['_tracerProvider']!['_tracerOptions']?.sampler instanceof
          AlwaysOffSampler
      );
      assert.strictEqual(listOfProcessors.length, 1);
      assert.ok(listOfProcessors[0] instanceof SimpleSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof ConsoleSpanExporter
      );
      await sdk.shutdown();
    });

    it('should use otlp exporter and defined exporter protocol env value', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'otlp';
      process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL = 'grpc';
      const sdk = new NodeSDK();
      sdk.start();
      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 1);
      assert.ok(listOfProcessors[0] instanceof BatchSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof OTLPGrpcTraceExporter
      );
      await sdk.shutdown();
    });

    it('should use exporter and processor from env, signal specific env for protocol takes precedence', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'otlp';
      process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/protobuf';
      process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL = 'grpc';
      const sdk = new NodeSDK();
      sdk.start();
      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 1);
      assert.ok(listOfProcessors[0] instanceof BatchSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof OTLPGrpcTraceExporter
      );
      await sdk.shutdown();
    });

    it('should use empty span processor when user sets env exporter to none', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'none';
      const sdk = new NodeSDK();
      sdk.start();

      // should warn
      assert.strictEqual(
        stubLoggerError.args[0][0],
        'OTEL_TRACES_EXPORTER contains "none". SDK will not be initialized.'
      );

      assert.ok(
        setGlobalTracerProviderSpy.called === false,
        'tracer provider should not have changed'
      );

      await sdk.shutdown();
    });

    it('should use default otlp exporter when empty value is provided for exporter via env', async () => {
      process.env.OTEL_TRACES_EXPORTER = '';
      const sdk = new NodeSDK();
      sdk.start();

      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 1);
      assert.ok(listOfProcessors[0] instanceof BatchSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof OTLPProtoTraceExporter
      );
      process.env.OTEL_TRACES_EXPORTER = '';
      await sdk.shutdown();
    });

    it('should use only default exporter when none value is provided with other exporters', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'otlp,zipkin,none';
      const sdk = new NodeSDK();
      sdk.start();

      // also it should warn
      assert.strictEqual(
        stubLoggerError.args[0][0],
        'OTEL_TRACES_EXPORTER contains "none" along with other exporters. Using default otlp exporter.'
      );

      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 1);
      assert.ok(listOfProcessors[0] instanceof BatchSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof OTLPProtoTraceExporter
      );

      await sdk.shutdown();
    });

    it('should warn that provided exporter value is unrecognized and not able to be set up', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'invalid';
      const sdk = new NodeSDK();
      sdk.start();

      assert.strictEqual(
        stubLoggerError.args[0][0],
        'Unrecognized OTEL_TRACES_EXPORTER value: invalid.'
      );

      assert.strictEqual(
        stubLoggerError.args[1][0],
        'Unable to set up trace exporter(s) due to invalid exporter and/or protocol values.'
      );

      await sdk.shutdown();
    });

    it('should be able to setup zipkin exporter', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'zipkin';
      process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL = 'grpc';
      const sdk = new NodeSDK();
      sdk.start();

      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 1);
      assert.ok(listOfProcessors[0] instanceof BatchSpanProcessor);
      assert.ok(listOfProcessors[0]['_exporter'] instanceof ZipkinExporter);

      await sdk.shutdown();
    });

    it('should be able to setup zipkin and otlp exporters', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'zipkin, otlp';
      process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL = 'grpc';
      const sdk = new NodeSDK();
      sdk.start();

      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 2);
      assert.ok(listOfProcessors[0] instanceof BatchSpanProcessor);
      assert.ok(listOfProcessors[0]['_exporter'] instanceof ZipkinExporter);
      assert.ok(listOfProcessors[1] instanceof BatchSpanProcessor);
      assert.ok(
        listOfProcessors[1]['_exporter'] instanceof OTLPGrpcTraceExporter
      );

      await sdk.shutdown();
    });

    it('should be able to use console and otlp exporters', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'console, otlp';
      const sdk = new NodeSDK();
      sdk.start();

      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 2);
      assert.ok(listOfProcessors[0] instanceof SimpleSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof ConsoleSpanExporter
      );
      assert.ok(listOfProcessors[1] instanceof BatchSpanProcessor);
      assert.ok(
        listOfProcessors[1]['_exporter'] instanceof OTLPProtoTraceExporter
      );
      await sdk.shutdown();
    });

    it('should be able to use console exporter but not http/json exporter', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'console, http/json';
      const sdk = new NodeSDK();
      sdk.start();

      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 1);
      assert.ok(listOfProcessors[0] instanceof SimpleSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof ConsoleSpanExporter
      );
      await sdk.shutdown();
    });

    it('should ignore the protocol from env when use the console exporter', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'console';
      process.env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL = 'grpc';
      const sdk = new NodeSDK();
      sdk.start();

      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 1);
      assert.ok(listOfProcessors[0] instanceof SimpleSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof ConsoleSpanExporter
      );
      await sdk.shutdown();
    });

    it('should not register the same exporter twice', async () => {
      process.env.OTEL_TRACES_EXPORTER = 'console,otlp,console';
      const sdk = new NodeSDK();
      sdk.start();

      const listOfProcessors = getSdkSpanProcessors(sdk);

      assert.ok(listOfProcessors.length === 2);
      assert.ok(listOfProcessors[0] instanceof SimpleSpanProcessor);
      assert.ok(
        listOfProcessors[0]['_exporter'] instanceof ConsoleSpanExporter
      );
      assert.ok(listOfProcessors[1] instanceof BatchSpanProcessor);
      assert.ok(
        listOfProcessors[1]['_exporter'] instanceof OTLPProtoTraceExporter
      );
      await sdk.shutdown();
    });
  });

  describe('configure sampler', async () => {
    beforeEach(function () {
      // Undo some of the env setup in the top-level `beforeEach`.
      clearOTelEnv();
    });
    afterEach(function () {
      clearOTelEnv();
    });

    it('should configure default sampler', async () => {
      const sdk = new NodeSDK();
      sdk.start();

      const tracer = trace.getTracer('test');
      const samplerRepr = (tracer as any)._sampler.toString();
      assert.equal(
        samplerRepr,
        'ParentBased{root=AlwaysOnSampler, remoteParentSampled=AlwaysOnSampler, remoteParentNotSampled=AlwaysOffSampler, localParentSampled=AlwaysOnSampler, localParentNotSampled=AlwaysOffSampler}'
      );

      await sdk.shutdown();
    });

    it('should use given sampler', async () => {
      const sdk = new NodeSDK({
        sampler: new AlwaysOffSampler(),
      });
      sdk.start();

      const tracer = trace.getTracer('test');
      const samplerRepr = (tracer as any)._sampler.toString();
      assert.equal(samplerRepr, 'AlwaysOffSampler');

      await sdk.shutdown();
    });

    it('should use sampler from env', async () => {
      process.env.OTEL_TRACES_SAMPLER = 'traceidratio';
      process.env.OTEL_TRACES_SAMPLER_ARG = '0.42';
      const sdk = new NodeSDK();
      sdk.start();

      const tracer = trace.getTracer('test');
      const samplerRepr = (tracer as any)._sampler.toString();
      assert.equal(samplerRepr, 'TraceIdRatioBased{0.42}');

      await sdk.shutdown();
    });

    it('given sampler should win over env', async () => {
      process.env.OTEL_TRACES_SAMPLER = 'traceidratio';
      process.env.OTEL_TRACES_SAMPLER_ARG = '0.42';
      const sdk = new NodeSDK({
        sampler: new AlwaysOnSampler(),
      });
      sdk.start();

      const tracer = trace.getTracer('test');
      const samplerRepr = (tracer as any)._sampler.toString();
      assert.equal(samplerRepr, 'AlwaysOnSampler');

      await sdk.shutdown();
    });
  });

  describe('configure spanLimits', async () => {
    beforeEach(function () {
      // Undo some of the env setup in the top-level `beforeEach`.
      clearOTelEnv();
    });
    afterEach(function () {
      clearOTelEnv();
    });

    it('should configure default span limits', async () => {
      const sdk = new NodeSDK();
      sdk.start();

      const tracer = trace.getTracer('test');
      const spanLimits = (tracer as any)._spanLimits;
      assert.deepStrictEqual(spanLimits, {
        attributeCountLimit: 128,
        attributePerEventCountLimit: 128,
        attributePerLinkCountLimit: 128,
        attributeValueLengthLimit: Infinity,
        eventCountLimit: 128,
        linkCountLimit: 128,
      });

      await sdk.shutdown();
    });

    it('should use given spanLimits and envvars', async () => {
      process.env.OTEL_ATTRIBUTE_COUNT_LIMIT = '42'; // loses to `attributeCountLimit` arg
      process.env.OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT = '12';
      process.env.OTEL_SPAN_ATTRIBUTE_PER_LINK_COUNT_LIMIT = '13';
      const sdk = new NodeSDK({
        spanLimits: {
          attributeCountLimit: 10,
          attributePerEventCountLimit: 11,
        },
      });
      sdk.start();

      const tracer = trace.getTracer('test');
      const spanLimits = (tracer as any)._spanLimits;
      assert.deepStrictEqual(spanLimits, {
        attributeCountLimit: 10,
        attributePerEventCountLimit: 11,
        attributePerLinkCountLimit: 13,
        attributeValueLengthLimit: 12,
        eventCountLimit: 128,
        linkCountLimit: 128,
      });

      await sdk.shutdown();
    });
  });

  describe('configure BatchSpanProcessor from env', async () => {
    beforeEach(clearOTelEnv);
    afterEach(clearOTelEnv);

    it('should configure using OTEL_BSP_ env vars', async () => {
      process.env.OTEL_BSP_MAX_QUEUE_SIZE = '1000';
      const sdk = new NodeSDK();
      sdk.start();

      const tracer = trace.getTracer('test');
      const bsp = (tracer as any)._spanProcessor._spanProcessors[0];
      assert.strictEqual(bsp._maxQueueSize, 1000); // from env
      assert.strictEqual(bsp._maxExportBatchSize, 512); // default value
      assert.ok(bsp instanceof BatchSpanProcessor);

      await sdk.shutdown();
    });
  });
});
