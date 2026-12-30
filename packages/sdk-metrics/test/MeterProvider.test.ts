/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { diag } from '@opentelemetry/api';
import type {
  HistogramMetricData,
  DataPoint,
  ViewMatchingMode,
  MetricData,
} from '../src';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  InstrumentType,
  DataPointType,
  PeriodicExportingMetricReader,
} from '../src';
import {
  assertScopeMetrics,
  assertMetricData,
  assertPartialDeepStrictEqual,
  isSettledAfterTick,
  testResource,
} from './util';
import {
  loggingErrorHandler,
  setGlobalErrorHandler,
} from '@opentelemetry/core';
import {
  TestDeltaMetricReader,
  TestMetricReader,
} from './export/TestMetricReader';
import * as sinon from 'sinon';
import { Meter } from '../src/Meter';
import {
  createAllowListAttributesProcessor,
  createDenyListAttributesProcessor,
} from '../src/view/AttributesProcessor';
import { AggregationType } from '../src/view/AggregationOption';
import {
  defaultResource,
  resourceFromAttributes,
} from '@opentelemetry/resources';

describe('MeterProvider', () => {
  afterEach(() => {
    sinon.restore();
  });

  describe('constructor', () => {
    it('should construct without exceptions', () => {
      const meterProvider = new MeterProvider();
      assert.ok(meterProvider instanceof MeterProvider);
    });

    it('construct with resource', () => {
      const meterProvider = new MeterProvider({ resource: testResource });
      assert.ok(meterProvider instanceof MeterProvider);
    });

    it('should use default resource when no resource is passed', async function () {
      const reader = new TestMetricReader();

      const meterProvider = new MeterProvider({
        readers: [reader],
      });

      // Create meter and instrument, otherwise nothing will export
      const myMeter = meterProvider.getMeter('meter1', 'v1.0.0');
      const counter = myMeter.createCounter('non-renamed-instrument');
      counter.add(1, { attrib1: 'attrib_value1', attrib2: 'attrib_value2' });

      // Perform collection.
      const { resourceMetrics } = await reader.collect();
      assert.deepStrictEqual(resourceMetrics.resource, defaultResource());
    });

    it('should use the resource passed in constructor', async function () {
      const reader = new TestMetricReader();
      const expectedResource = resourceFromAttributes({ foo: 'bar' });

      const meterProvider = new MeterProvider({
        readers: [reader],
        resource: expectedResource,
      });

      // Create meter and instrument, otherwise nothing will export
      const myMeter = meterProvider.getMeter('meter1', 'v1.0.0');
      const counter = myMeter.createCounter('non-renamed-instrument');
      counter.add(1, { attrib1: 'attrib_value1', attrib2: 'attrib_value2' });

      // Perform collection.
      const { resourceMetrics } = await reader.collect();
      assert.deepStrictEqual(resourceMetrics.resource, expectedResource);
    });

    it('should use default resource if not passed in constructor', async function () {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        readers: [reader],
      });

      // Create meter and instrument, otherwise nothing will export
      const myMeter = meterProvider.getMeter('meter1', 'v1.0.0');
      const counter = myMeter.createCounter('non-renamed-instrument');
      counter.add(1, { attrib1: 'attrib_value1', attrib2: 'attrib_value2' });

      // Perform collection.
      const { resourceMetrics } = await reader.collect();
      assert.deepStrictEqual(resourceMetrics.resource, defaultResource());
    });
  });

  describe('getMeter', () => {
    it('should get a meter', () => {
      const meterProvider = new MeterProvider();
      const meter = meterProvider.getMeter('meter1', '1.0.0');
      assert.ok(meter instanceof Meter);
    });

    it('should get an identical meter on duplicated calls', () => {
      const meterProvider = new MeterProvider();
      const meter1 = meterProvider.getMeter('meter1', '1.0.0');
      const meter2 = meterProvider.getMeter('meter1', '1.0.0');
      assert.strictEqual(meter1, meter2);
    });

    it('should warn and fallback for invalid instrumentation scope name', () => {
      const warnStub = sinon.spy(diag, 'warn');

      const meterProvider = new MeterProvider();
      const meter = meterProvider.getMeter('');

      assert.ok(
        warnStub.calledWithMatch(
          'Invalid MeterProvider instrumentation scope name, using empty string'
        )
      );
      assert.ok(meter instanceof Meter);
    });

    it('should warn and fallback for no instrumentation scope name', () => {
      const warnStub = sinon.spy(diag, 'warn');

      const meterProvider = new MeterProvider();
      // @ts-expect-error Intentionally calling with a required argument.
      const meter = meterProvider.getMeter();

      assert.ok(
        warnStub.calledWithMatch(
          'Invalid MeterProvider instrumentation scope name, using empty string'
        )
      );
      assert.ok(meter instanceof Meter);
    });

    it('get a noop meter on shutdown', async () => {
      const meterProvider = new MeterProvider();
      await meterProvider.shutdown();
      const meter = meterProvider.getMeter('meter1', '1.0.0');
      // returned tracer should be no-op, not instance of Meter (from SDK)
      assert.ok(!(meter instanceof Meter));
    });

    it('get meter with same identity', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
      });

      // Create meter and instrument, needs observation on instrument, otherwise the scope will not be reported.
      // name+version pair 1
      meterProvider.getMeter('meter1', 'v1.0.0').createCounter('test').add(1);
      meterProvider.getMeter('meter1', 'v1.0.0').createCounter('test').add(1);
      // name+version pair 2
      meterProvider.getMeter('meter2', 'v1.0.0').createCounter('test').add(1);
      meterProvider.getMeter('meter2', 'v1.0.0').createCounter('test').add(1);
      // name+version pair 3
      meterProvider.getMeter('meter1', 'v1.0.1').createCounter('test').add(1);
      meterProvider.getMeter('meter1', 'v1.0.1').createCounter('test').add(1);
      // name+version+schemaUrl pair 4
      meterProvider
        .getMeter('meter1', 'v1.0.1', {
          schemaUrl: 'https://opentelemetry.io/schemas/1.4.0',
        })
        .createCounter('test')
        .add(1);
      meterProvider
        .getMeter('meter1', 'v1.0.1', {
          schemaUrl: 'https://opentelemetry.io/schemas/1.4.0',
        })
        .createCounter('test')
        .add(1);

      // Perform collection.
      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      // Results came only from de-duplicated meters.
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 4);

      // InstrumentationScope matches from de-duplicated meters.
      assertScopeMetrics(resourceMetrics.scopeMetrics[0], {
        name: 'meter1',
        version: 'v1.0.0',
      });
      assertScopeMetrics(resourceMetrics.scopeMetrics[1], {
        name: 'meter2',
        version: 'v1.0.0',
      });
      assertScopeMetrics(resourceMetrics.scopeMetrics[2], {
        name: 'meter1',
        version: 'v1.0.1',
      });
      assertScopeMetrics(resourceMetrics.scopeMetrics[3], {
        name: 'meter1',
        version: 'v1.0.1',
        schemaUrl: 'https://opentelemetry.io/schemas/1.4.0',
      });
    });
  });

  describe('addView', () => {
    it('with existing instrument should rename', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        // Add view to rename 'non-renamed-instrument' to 'renamed-instrument'
        views: [
          {
            name: 'renamed-instrument',
            description: 'my renamed instrument',
            instrumentName: 'non-renamed-instrument',
          },
        ],
        readers: [reader],
      });

      // Create meter and instrument.
      const myMeter = meterProvider.getMeter('meter1', 'v1.0.0');
      const counter = myMeter.createCounter('non-renamed-instrument');
      counter.add(1, { attrib1: 'attrib_value1', attrib2: 'attrib_value2' });

      // Perform collection.
      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      // Results came only from one Meter.
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);

      // InstrumentationScope matches the only created Meter.
      assertScopeMetrics(resourceMetrics.scopeMetrics[0], {
        name: 'meter1',
        version: 'v1.0.0',
      });

      // Collected only one Metric.
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);

      // View updated name and description.
      assertMetricData(
        resourceMetrics.scopeMetrics[0].metrics[0],
        DataPointType.SUM,
        {
          name: 'renamed-instrument',
          type: InstrumentType.COUNTER,
          description: 'my renamed instrument',
        }
      );

      // Only one DataPoint added.
      assert.strictEqual(
        resourceMetrics.scopeMetrics[0].metrics[0].dataPoints.length,
        1
      );

      // DataPoint matches attributes and point.
      assertPartialDeepStrictEqual(
        resourceMetrics.scopeMetrics[0].metrics[0].dataPoints[0],
        {
          // Attributes are still there.
          attributes: {
            attrib1: 'attrib_value1',
            attrib2: 'attrib_value2',
          },
          // Value that has been added to the counter.
          value: 1,
        }
      );
    });

    it('with allowListProcessor should drop non-listed attributes', async () => {
      const reader = new TestMetricReader();

      // Add view to drop all attributes except 'attrib1'
      const meterProvider = new MeterProvider({
        resource: testResource,
        views: [
          {
            attributesProcessors: [
              createAllowListAttributesProcessor(['attrib1']),
            ],
            instrumentName: 'non-renamed-instrument',
          },
        ],
        readers: [reader],
      });

      // Create meter and instrument.
      const myMeter = meterProvider.getMeter('meter1', 'v1.0.0');
      const counter = myMeter.createCounter('non-renamed-instrument');
      counter.add(1, { attrib1: 'attrib_value1', attrib2: 'attrib_value2' });

      // Perform collection.
      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      // Results came only from one Meter.
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);

      // InstrumentationScope matches the only created Meter.
      assertScopeMetrics(resourceMetrics.scopeMetrics[0], {
        name: 'meter1',
        version: 'v1.0.0',
      });

      // Collected only one Metric.
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);

      // View updated name and description.
      assertMetricData(
        resourceMetrics.scopeMetrics[0].metrics[0],
        DataPointType.SUM,
        {
          name: 'non-renamed-instrument',
          type: InstrumentType.COUNTER,
        }
      );

      // Only one DataPoint added.
      assert.strictEqual(
        resourceMetrics.scopeMetrics[0].metrics[0].dataPoints.length,
        1
      );

      // DataPoint matches attributes and point.
      assertPartialDeepStrictEqual(
        resourceMetrics.scopeMetrics[0].metrics[0].dataPoints[0],
        {
          // 'attrib_1' is still here but 'attrib_2' is not.
          attributes: {
            attrib1: 'attrib_value1',
          },
          // Value that has been added to the counter.
          value: 1,
        }
      );
    });

    it('with no meter name should apply view to instruments of all meters', async () => {
      const reader = new TestMetricReader();

      // Add view that renames 'test-counter' to 'renamed-instrument'
      const meterProvider = new MeterProvider({
        resource: testResource,
        views: [
          {
            name: 'renamed-instrument',
            instrumentName: 'test-counter',
          },
        ],
        readers: [reader],
      });

      // Create two meters.
      const meter1 = meterProvider.getMeter('meter1', 'v1.0.0');
      const meter2 = meterProvider.getMeter('meter2', 'v1.0.0');

      // Create identical counters on both meters.
      const counter1 = meter1.createCounter('test-counter', { unit: 'ms' });
      const counter2 = meter2.createCounter('test-counter', { unit: 'ms' });

      // Add values to counters.
      counter1.add(1);
      counter2.add(2);

      // Perform collection.
      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      // Results came from two Meters.
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 2);

      // First InstrumentationScope matches the first created Meter.
      assertScopeMetrics(resourceMetrics.scopeMetrics[0], {
        name: 'meter1',
        version: 'v1.0.0',
      });

      // Collected one Metric on 'meter1'
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);

      // View updated the name to 'renamed-instrument' and instrument is still a Counter
      assertMetricData(
        resourceMetrics.scopeMetrics[0].metrics[0],
        DataPointType.SUM,
        {
          name: 'renamed-instrument',
          type: InstrumentType.COUNTER,
        }
      );

      // Second InstrumentationScope matches the second created Meter.
      assertScopeMetrics(resourceMetrics.scopeMetrics[1], {
        name: 'meter2',
        version: 'v1.0.0',
      });

      // Collected one Metric on 'meter2'
      assert.strictEqual(resourceMetrics.scopeMetrics[1].metrics.length, 1);

      // View updated the name to 'renamed-instrument' and instrument is still a Counter
      assertMetricData(
        resourceMetrics.scopeMetrics[1].metrics[0],
        DataPointType.SUM,
        {
          name: 'renamed-instrument',
          type: InstrumentType.COUNTER,
        }
      );
    });

    it('with meter name should apply view to only the selected meter', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        views: [
          // Add view that renames 'test-counter' to 'renamed-instrument' on 'meter1'
          {
            name: 'renamed-instrument',
            instrumentName: 'test-counter',
            meterName: 'meter1',
          },
        ],
        readers: [reader],
      });

      // Create two meters.
      const meter1 = meterProvider.getMeter('meter1', 'v1.0.0');
      const meter2 = meterProvider.getMeter('meter2', 'v1.0.0');

      // Create counters with same name on both meters.
      const counter1 = meter1.createCounter('test-counter', { unit: 'ms' });
      const counter2 = meter2.createCounter('test-counter', { unit: 'ms' });

      // Add values to both.
      counter1.add(1);
      counter2.add(1);

      // Perform collection.
      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      // Results came from two Meters.
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 2);

      // First InstrumentationScope matches the first created Meter.
      assertScopeMetrics(resourceMetrics.scopeMetrics[0], {
        name: 'meter1',
        version: 'v1.0.0',
      });

      // Collected one Metric on 'meter1'
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);

      // View updated the name to 'renamed-instrument' and instrument is still a Counter
      assertMetricData(
        resourceMetrics.scopeMetrics[0].metrics[0],
        DataPointType.SUM,
        {
          name: 'renamed-instrument',
          type: InstrumentType.COUNTER,
        }
      );

      // Second InstrumentationScope matches the second created Meter.
      assertScopeMetrics(resourceMetrics.scopeMetrics[1], {
        name: 'meter2',
        version: 'v1.0.0',
      });

      // Collected one Metric on 'meter2'
      assert.strictEqual(resourceMetrics.scopeMetrics[1].metrics.length, 1);

      // No updated name on 'test-counter'.
      assertMetricData(
        resourceMetrics.scopeMetrics[1].metrics[0],
        DataPointType.SUM,
        {
          name: 'test-counter',
          type: InstrumentType.COUNTER,
        }
      );
    });

    it('with different instrument types does not throw', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        // Add Views to rename both instruments (of different types) to the same name.
        views: [
          {
            name: 'renamed-instrument',
            instrumentName: 'test-counter',
            meterName: 'meter1',
          },
          {
            name: 'renamed-instrument',
            instrumentName: 'test-histogram',
            meterName: 'meter1',
          },
        ],
        readers: [reader],
      });

      // Create meter and instruments.
      const meter = meterProvider.getMeter('meter1', 'v1.0.0');
      const counter = meter.createCounter('test-counter', { unit: 'ms' });
      const histogram = meter.createHistogram('test-histogram', { unit: 'ms' });

      // Record values for both.
      counter.add(1);
      histogram.record(1);

      // Perform collection.
      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      // Results came only from one Meter.
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);

      // InstrumentationScope matches the only created Meter.
      assertScopeMetrics(resourceMetrics.scopeMetrics[0], {
        name: 'meter1',
        version: 'v1.0.0',
      });

      // Two metrics are collected ('renamed-instrument'-Counter and 'renamed-instrument'-Histogram)
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 2);

      // Both 'renamed-instrument' are still exported with their types.
      assertMetricData(
        resourceMetrics.scopeMetrics[0].metrics[0],
        DataPointType.SUM,
        {
          name: 'renamed-instrument',
          type: InstrumentType.COUNTER,
        }
      );
      assertMetricData(
        resourceMetrics.scopeMetrics[0].metrics[1],
        DataPointType.HISTOGRAM,
        {
          name: 'renamed-instrument',
          type: InstrumentType.HISTOGRAM,
        }
      );
    });

    it('with instrument unit should apply view to only the selected instrument unit', async () => {
      // Add views with different boundaries for each unit.
      const msBoundaries = [0, 1, 2, 3, 4, 5];
      const sBoundaries = [10, 50, 250, 1000];

      const reader = new TestMetricReader();

      const meterProvider = new MeterProvider({
        resource: testResource,
        views: [
          {
            instrumentUnit: 'ms',
            // aggregation: new ExplicitBucketHistogramAggregation(msBoundaries),
            aggregation: {
              type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
              options: { boundaries: msBoundaries },
            },
          },
          {
            instrumentUnit: 's',
            aggregation: {
              type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
              options: { boundaries: sBoundaries },
            },
          },
        ],
        readers: [reader],
      });

      // Create meter and histograms, with different units.
      const meter = meterProvider.getMeter('meter1', 'v1.0.0');
      const histogram1 = meter.createHistogram('test-histogram-ms', {
        unit: 'ms',
      });
      const histogram2 = meter.createHistogram('test-histogram-s', {
        unit: 's',
      });

      // Record values for both.
      histogram1.record(1);
      histogram2.record(1);

      // Perform collection.
      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      // Results came only from one Meter
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);

      // InstrumentationScope matches the only created Meter.
      assertScopeMetrics(resourceMetrics.scopeMetrics[0], {
        name: 'meter1',
        version: 'v1.0.0',
      });

      // Two metrics are collected ('test-histogram-ms' and 'test-histogram-s')
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 2);

      // Check if the boundaries are applied to the correct instrument.
      assert.deepStrictEqual(
        (resourceMetrics.scopeMetrics[0].metrics[0] as HistogramMetricData)
          .dataPoints[0].value.buckets.boundaries,
        msBoundaries
      );
      assert.deepStrictEqual(
        (resourceMetrics.scopeMetrics[0].metrics[1] as HistogramMetricData)
          .dataPoints[0].value.buckets.boundaries,
        sBoundaries
      );
    });
  });

  describe('aggregationCardinalityLimit with view should apply the cardinality limit', () => {
    it('should respect the aggregationCardinalityLimit', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        views: [
          {
            instrumentName: 'test-counter',
            aggregationCardinalityLimit: 2, // Set cardinality limit to 2
          },
        ],
      });

      const meter = meterProvider.getMeter('meter1', 'v1.0.0');
      const counter = meter.createCounter('test-counter');

      // Add values with different attributes
      counter.add(1, { attr1: 'value1' });
      counter.add(1, { attr2: 'value2' });
      counter.add(1, { attr3: 'value3' });
      counter.add(1, { attr1: 'value1' });

      // Perform collection
      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);

      const metricData = resourceMetrics.scopeMetrics[0].metrics[0];
      assert.strictEqual(metricData.dataPoints.length, 2);

      // Check if the overflow data point is present
      const overflowDataPoint = (
        metricData.dataPoints as DataPoint<number>[]
      ).find((dataPoint: DataPoint<number>) =>
        Object.prototype.hasOwnProperty.call(
          dataPoint.attributes,
          'otel.metric.overflow'
        )
      );
      assert.ok(overflowDataPoint);
      assert.strictEqual(overflowDataPoint.value, 2);
    });

    it('should respect the aggregationCardinalityLimit across collections', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        views: [
          {
            instrumentName: 'test-counter',
            aggregationCardinalityLimit: 2,
          },
        ],
      });

      const meter = meterProvider.getMeter('meter1', 'v1.0.0');
      const counter = meter.createCounter('test-counter');

      // Record new attributes across several collections; no single
      // collection exceeds the limit on its own, but the cumulative total does.
      for (let i = 0; i < 3; i++) {
        counter.add(1, { [`attr${i}`]: `value${i}` });
        await reader.collect();
      }
      counter.add(1, { attr0: 'value0' });

      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);

      const metricData = resourceMetrics.scopeMetrics[0].metrics[0];
      assert.strictEqual(metricData.dataPoints.length, 2);
      assert.deepStrictEqual(metricData.dataPoints[0].attributes, {
        attr0: 'value0',
      });
      assert.strictEqual(metricData.dataPoints[0].value, 2);

      const overflowDataPoint = (
        metricData.dataPoints as DataPoint<number>[]
      ).find((dataPoint: DataPoint<number>) =>
        Object.prototype.hasOwnProperty.call(
          dataPoint.attributes,
          'otel.metric.overflow'
        )
      );
      assert.ok(overflowDataPoint);
      assert.strictEqual(overflowDataPoint.value, 2);
    });

    it('should respect the aggregationCardinalityLimit for observable counter', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        views: [
          {
            instrumentName: 'test-observable-counter',
            aggregationCardinalityLimit: 2, // Set cardinality limit to 2
          },
        ],
      });

      const meter = meterProvider.getMeter('meter1', 'v1.0.0');
      const observableCounter = meter.createObservableCounter(
        'test-observable-counter'
      );
      observableCounter.addCallback(observableResult => {
        observableResult.observe(1, { attr1: 'value1' });
        observableResult.observe(2, { attr2: 'value2' });
        observableResult.observe(3, { attr3: 'value3' });
        observableResult.observe(4, { attr1: 'value1' });
      });

      // Perform collection
      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);

      const metricData = resourceMetrics.scopeMetrics[0].metrics[0];
      assert.strictEqual(metricData.dataPoints.length, 2);

      // Check if the overflow data point is present
      const overflowDataPoint = (
        metricData.dataPoints as DataPoint<number>[]
      ).find((dataPoint: DataPoint<number>) =>
        Object.prototype.hasOwnProperty.call(
          dataPoint.attributes,
          'otel.metric.overflow'
        )
      );
      assert.ok(overflowDataPoint);
      assert.strictEqual(overflowDataPoint.value, 5);
    });
  });

  describe('observable overflow across collections', () => {
    async function collectOverflowAndTotal(
      reader: TestMetricReader,
      limit = 2
    ) {
      const { resourceMetrics, errors } = await reader.collect();
      assert.deepStrictEqual(errors, []);
      return overflowAndTotal(
        resourceMetrics.scopeMetrics[0].metrics[0],
        limit
      );
    }

    function overflowAndTotal(metric: MetricData, limit = 2) {
      assert.ok(metric.dataPointType === DataPointType.SUM);
      const { dataPoints } = metric;
      assert.strictEqual(dataPoints.length, limit);
      const overflow = dataPoints.find(
        p => p.attributes['otel.metric.overflow']
      );
      assert.ok(overflow);
      return [overflow.value, dataPoints.reduce((sum, p) => sum + p.value, 0)];
    }

    for (const routes of [2, 3]) {
      it(`should count ${routes} routes once through two matching views`, async () => {
        const reader = new TestMetricReader();
        const provider = new MeterProvider({
          readers: [reader],
          views: [
            { instrumentName: '*', aggregationCardinalityLimit: 2 },
            { instrumentName: 'requests', aggregationCardinalityLimit: 2 },
          ],
        });
        const counter = provider
          .getMeter('test')
          .createObservableCounter('requests');
        counter.addCallback(result => {
          result.observe(10, { route: 'a' });
          result.observe(20, { route: 'b' });
          if (routes === 3) result.observe(30, { route: 'c' });
        });
        const { resourceMetrics, errors } = await reader.collect();
        assert.deepStrictEqual(errors, []);
        const { metrics } = resourceMetrics.scopeMetrics[0];
        assert.strictEqual(metrics.length, 1);
        assert.deepStrictEqual(
          overflowAndTotal(metrics[0]),
          routes === 3 ? [50, 60] : [20, 30]
        );
      });
    }

    it('should keep every callback and named stream when views share storage', async () => {
      const reader = new TestDeltaMetricReader();
      const provider = new MeterProvider({
        readers: [reader],
        views: [
          { instrumentName: '*', aggregationCardinalityLimit: 2 },
          { instrumentName: 'requests', aggregationCardinalityLimit: 2 },
          {
            instrumentName: 'requests',
            name: 'other',
            aggregationCardinalityLimit: 2,
          },
        ],
      });
      const meter = provider.getMeter('test');
      const counter = meter.createObservableCounter('requests');
      counter.addCallback(result => result.observe(10, { route: 'a' }));
      meter.addBatchObservableCallback(
        result => {
          result.observe(counter, 20, { route: 'b' });
          result.observe(counter, 30, { route: 'c' });
        },
        [counter]
      );
      for (const expected of [
        [50, 60],
        [0, 0],
      ]) {
        const { resourceMetrics, errors } = await reader.collect();
        assert.deepStrictEqual(errors, []);
        const { metrics } = resourceMetrics.scopeMetrics[0];
        assert.deepStrictEqual(
          metrics.map(m => m.descriptor.name),
          ['requests', 'other']
        );
        for (const metric of metrics) {
          assert.deepStrictEqual(overflowAndTotal(metric), expected);
        }
      }
    });

    it('should close each buffer when its callback settles', async () => {
      const reader = new TestMetricReader({ cardinalitySelector: () => 2 });
      const provider = new MeterProvider({ readers: [reader] });
      const meter = provider.getMeter('test');
      const counter = meter.createObservableCounter('requests');
      let lateSingle!: () => void;
      let lateBatch!: () => void;
      counter.addCallback(result => {
        result.observe(10, { route: 'a' });
        result.observe(20, { route: 'b' });
        lateSingle = () => result.observe(100, { route: 'b' });
      });
      meter.addBatchObservableCallback(
        result => {
          result.observe(counter, 30, { route: 'c' });
          lateBatch = () => result.observe(counter, 200, { route: 'd' });
        },
        [counter]
      );
      meter.addBatchObservableCallback(async () => {
        await Promise.resolve();
        lateSingle();
        lateBatch();
      }, [counter]);
      assert.deepStrictEqual(await collectOverflowAndTotal(reader), [50, 60]);
    });

    it('should retain other buffers if processing one callback fails', async () => {
      const reader = new TestMetricReader();
      const failure = new Error('attribute processing failed');
      const provider = new MeterProvider({
        readers: [reader],
        views: [
          {
            instrumentName: 'requests',
            aggregationCardinalityLimit: 2,
            attributesProcessors: [
              {
                process(attributes) {
                  if (attributes.reject) throw failure;
                  return attributes;
                },
              },
            ],
          },
        ],
      });
      const counter = provider
        .getMeter('test')
        .createObservableCounter('requests');
      counter.addCallback(result => result.observe(500, { reject: true }));
      counter.addCallback(result => {
        result.observe(10, { route: 'a' });
        result.observe(20, { route: 'b' });
      });
      const { resourceMetrics, errors } = await reader.collect();
      assert.deepStrictEqual(errors, [failure]);
      assert.deepStrictEqual(
        overflowAndTotal(resourceMetrics.scopeMetrics[0].metrics[0]),
        [20, 30]
      );
    });

    it('should compute one overflow delta across observable callbacks', async () => {
      const reader = new TestDeltaMetricReader();
      const provider = new MeterProvider({
        readers: [reader],
        views: [{ instrumentName: 'requests', aggregationCardinalityLimit: 2 }],
      });
      const counter = provider
        .getMeter('test')
        .createObservableCounter('requests');
      let b = 20;
      let c = 30;
      counter.addCallback(result => {
        result.observe(10, { route: 'a' });
        result.observe(b, { route: 'b' });
      });
      counter.addCallback(result => result.observe(c, { route: 'c' }));

      assert.deepStrictEqual(await collectOverflowAndTotal(reader), [50, 60]);
      b = 22;
      c = 35;
      assert.deepStrictEqual(await collectOverflowAndTotal(reader), [7, 7]);
      assert.deepStrictEqual(await collectOverflowAndTotal(reader), [0, 0]);
      b = 2;
      c = 3;
      assert.deepStrictEqual(await collectOverflowAndTotal(reader), [5, 5]);
    });

    for (const Reader of [TestDeltaMetricReader, TestMetricReader]) {
      it(`should defer synchronous measurements made during a slow observation on ${Reader.name}`, async () => {
        const now = sinon.stub(Date, 'now').returns(1000);
        const reader = new Reader();
        const provider = new MeterProvider({ readers: [reader] });
        const jobs = provider.getMeter('sync').createCounter('jobs');
        let release!: () => void;
        const gate = new Promise<void>(resolve => {
          release = resolve;
        });
        provider
          .getMeter('async')
          .createObservableCounter('requests')
          .addCallback(() => gate);

        const first = reader.collect();
        now.returns(2000);
        jobs.add(7);
        now.returns(3000);
        release();
        assert.deepStrictEqual((await first).resourceMetrics.scopeMetrics, []);
        const next = await reader.collect();
        const [scope] = next.resourceMetrics.scopeMetrics;
        assert.strictEqual(scope.scope.name, 'sync');
        assert.deepStrictEqual(scope.metrics[0].dataPoints, [
          { attributes: {}, startTime: [2, 0], endTime: [3, 0], value: 7 },
        ]);
        await provider.shutdown();
      });
    }

    for (const reverse of [false, true]) {
      it(`should preserve established cumulative series on a late read in ${reverse ? 'reversed' : 'original'} order`, async () => {
        const now = sinon.stub(Date, 'now').returns(1000);
        const reader = new TestMetricReader({ cardinalitySelector: () => 2 });
        const provider = new MeterProvider({ readers: [reader] });
        let release!: () => void;
        const gate = new Promise<void>(resolve => {
          release = resolve;
        });
        let calls = 0;
        provider
          .getMeter('test')
          .createObservableCounter('requests')
          .addCallback(async result => {
            const i = ++calls;
            // A reset in the newer report must not change the older snapshot.
            const scale = i < 3 ? 10 : i;
            if (reverse && i === 2) result.observe(2 * scale, { route: 'b' });
            result.observe(scale, { route: 'a' });
            if (!reverse || i !== 2) result.observe(2 * scale, { route: 'b' });
            if (i === 2) await gate;
          });

        const initial = await reader.collect();
        now.returns(2000);
        const slow = reader.collect();
        now.returns(3000);
        const fast = await reader.collect();
        release();
        const late = await slow;
        now.returns(4000);
        const next = await reader.collect();
        for (const [index, result] of [initial, late, fast, next].entries()) {
          const start = index < 2 ? 1 : 3;
          const value = index < 2 ? 10 : index + 1;
          const points =
            result.resourceMetrics.scopeMetrics[0].metrics[0].dataPoints;
          assert.deepStrictEqual(
            points.map(p => [p.attributes, p.value, p.startTime, p.endTime]),
            [
              [{ route: 'a' }, value, [start, 0], [index + 1, 0]],
              [
                { 'otel.metric.overflow': true },
                2 * value,
                [start, 0],
                [index + 1, 0],
              ],
            ]
          );
        }
        await provider.shutdown();
      });
    }

    for (const operation of ['collect', 'forceFlush', 'shutdown'] as const) {
      it(`should let a callback await ${operation} on its own reader`, async () => {
        const exporter = new InMemoryMetricExporter(
          AggregationTemporality.CUMULATIVE
        );
        const reader = new PeriodicExportingMetricReader({
          exporter,
          exportTimeoutMillis: 100,
          cardinalityLimits: { default: 2 },
        });
        const provider = new MeterProvider({ readers: [reader] });
        const meter = provider.getMeter('test');
        const counter = meter.createObservableCounter('requests');
        // Settle one buffer before the batch callback starts the nested round.
        counter.addCallback(result => {
          result.observe(10, { route: 'a' });
          result.observe(20, { route: 'b' });
        });
        let calls = 0;
        let nested!: Promise<void>;
        let release!: () => void;
        const escape = new Promise<void>(resolve => {
          release = resolve;
        });
        meter.addBatchObservableCallback(
          async result => {
            if (++calls === 1) {
              await Promise.resolve();
              nested =
                operation === 'collect'
                  ? reader.collect().then(({ errors, resourceMetrics }) => {
                      assert.deepStrictEqual(errors, []);
                      assert.deepStrictEqual(
                        overflowAndTotal(
                          resourceMetrics.scopeMetrics[0].metrics[0]
                        ),
                        [50, 60]
                      );
                    })
                  : provider[operation]();
              await Promise.race([nested, escape]);
            }
            result.observe(counter, 30, { route: 'c' });
          },
          [counter]
        );

        let escaped = false;
        const timer = setTimeout(() => {
          escaped = true;
          release();
        }, 500);
        try {
          const { resourceMetrics, errors } = await reader.collect();
          await nested;
          assert.strictEqual(escaped, false);
          assert.strictEqual(calls, 2);
          assert.deepStrictEqual(errors, []);
          assert.deepStrictEqual(
            overflowAndTotal(resourceMetrics.scopeMetrics[0].metrics[0]),
            [50, 60]
          );
          if (operation !== 'collect') {
            assert.strictEqual(exporter.getMetrics().length, 1);
            assert.deepStrictEqual(
              overflowAndTotal(
                exporter.getMetrics()[0].scopeMetrics[0].metrics[0]
              ),
              [50, 60]
            );
          }
          if (operation === 'shutdown') {
            await assert.rejects(reader.collect(), /shutdown/);
          }
        } finally {
          clearTimeout(timer);
          release();
          if (operation !== 'shutdown') await provider.shutdown();
        }
      });
    }

    it('should not start a deferred observation after reader shutdown', async () => {
      const reader = new TestMetricReader();
      const provider = new MeterProvider({ readers: [reader] });
      const counter = provider
        .getMeter('test')
        .createObservableCounter('requests');
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      let calls = 0;
      counter.addCallback(async result => {
        if (++calls === 1) await gate;
        result.observe(1);
      });
      const held = reader.collect();
      const deferred = assert.rejects(reader.collect(), /shutdown/);
      try {
        await reader.shutdown();
        await deferred;
        assert.strictEqual(calls, 1);
      } finally {
        release();
        await held;
      }
    });

    for (const outcome of ['empty', 'rejected', 'timed out']) {
      it(`should keep a late delta when a newer callback is ${outcome}`, async () => {
        const clock = sinon.useFakeTimers();
        const reader = new TestDeltaMetricReader({
          cardinalitySelector: () => 2,
        });
        const provider = new MeterProvider({ readers: [reader] });
        const meter = provider.getMeter('test');
        let release!: () => void;
        const gate = new Promise<void>(resolve => {
          release = resolve;
        });
        let calls = 0;
        meter.createObservableCounter('requests').addCallback(async result => {
          const round = ++calls;
          if (round === 2) {
            if (outcome === 'empty') return;
            result.observe(100, { route: 'a' });
            result.observe(200, { route: 'b' });
            if (outcome === 'rejected') throw new Error('failed');
            await gate;
            return;
          }
          result.observe(10, { route: 'a' });
          result.observe(20, { route: 'b' });
          if (round === 1) await gate;
        });
        // A successful observation on another stream only covers that stream.
        meter.createObservableCounter('jobs').addCallback(r => r.observe(7));
        const first = reader.collect();
        const second = reader.collect({ timeoutMillis: 10 });
        await clock.tickAsync(20);
        const newer = await second;
        release();
        const late = await first;
        assert.strictEqual(newer.errors.length, outcome === 'empty' ? 0 : 1);
        const jobs = newer.resourceMetrics.scopeMetrics[0].metrics;
        assert.deepStrictEqual(
          jobs.map(m => m.descriptor.name),
          ['jobs']
        );
        assert.strictEqual(jobs[0].dataPoints[0].value, 7);
        assert.deepStrictEqual(late.errors, []);
        const requests = late.resourceMetrics.scopeMetrics[0].metrics;
        assert.deepStrictEqual(
          requests.map(m => m.descriptor.name),
          ['requests']
        );
        assert.deepStrictEqual(overflowAndTotal(requests[0]), [20, 30]);
        assert.deepStrictEqual(await collectOverflowAndTotal(reader), [0, 0]);
        await provider.shutdown();
      });
    }

    it('should recover only the missing overflow delta without rewinding a newer route', async () => {
      const now = sinon.stub(Date, 'now').returns(1000);
      const reader = new TestDeltaMetricReader({
        cardinalitySelector: () => 2,
      });
      const provider = new MeterProvider({ readers: [reader] });
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      let calls = 0;
      provider
        .getMeter('test')
        .createObservableCounter('requests')
        .addCallback(async result => {
          const round = ++calls;
          result.observe(10 * round, { route: 'a' });
          if (round !== 3) result.observe(20 * round, { route: 'b' });
          if (round === 2) await gate;
        });
      assert.deepStrictEqual(await collectOverflowAndTotal(reader), [20, 30]);
      now.returns(2000);
      const held = reader.collect();
      now.returns(3000);
      const newer = await reader.collect();
      release();
      const late = await held;
      const retained =
        newer.resourceMetrics.scopeMetrics[0].metrics[0].dataPoints;
      assert.strictEqual(retained.length, 1);
      assert.deepStrictEqual(retained[0].attributes, { route: 'a' });
      assert.strictEqual(retained[0].value, 20);
      const missing =
        late.resourceMetrics.scopeMetrics[0].metrics[0].dataPoints;
      assert.strictEqual(missing.length, 1);
      assert.deepStrictEqual(missing[0].attributes, {
        'otel.metric.overflow': true,
      });
      assert.strictEqual(missing[0].value, 20);
      assert.deepStrictEqual(missing[0].startTime, [1, 0]);
      assert.deepStrictEqual(missing[0].endTime, [2, 0]);
      now.returns(4000);
      const next = (await reader.collect()).resourceMetrics.scopeMetrics[0]
        .metrics[0];
      assert.deepStrictEqual(overflowAndTotal(next), [40, 50]);
      assert.deepStrictEqual(next.dataPoints[0].startTime, [3, 0]);
      await provider.shutdown();
    });

    it('should finish one observation round before starting another on the same reader', async () => {
      const reader = new TestDeltaMetricReader({
        cardinalitySelector: () => 2,
      });
      const provider = new MeterProvider({ readers: [reader] });
      const counter = provider
        .getMeter('test')
        .createObservableCounter('requests');
      let round = 0;
      let active = false;
      counter.addCallback(async result => {
        assert.strictEqual(active, false);
        active = true;
        round++;
        result.observe(10, { route: 'a' });
        await Promise.resolve();
        result.observe(20 * round, { route: 'b' });
        active = false;
      });

      const results = await Promise.all([
        collectOverflowAndTotal(reader),
        collectOverflowAndTotal(reader),
      ]);
      assert.deepStrictEqual(results, [
        [20, 30],
        [20, 20],
      ]);
    });

    for (const delta of [false, true]) {
      const Reader = delta ? TestDeltaMetricReader : TestMetricReader;
      const temporality = delta ? 'delta' : 'cumulative';

      it(`should isolate synchronous reentry on a ${temporality} reader`, async () => {
        const reader = new Reader({ cardinalitySelector: () => 2 });
        const provider = new MeterProvider({ readers: [reader] });
        const counter = provider
          .getMeter('test')
          .createObservableCounter('requests');
        const events: string[] = [];
        let nested!: Promise<number[]>;
        counter.addCallback(result => {
          const first = events.length === 0;
          events.push('enter');
          result.observe(10, { route: 'a' });
          result.observe(20, { route: 'b' });
          if (first) nested = collectOverflowAndTotal(reader);
          events.push('leave');
        });

        const outer = await collectOverflowAndTotal(reader);
        const inner = await nested;
        assert.deepStrictEqual(events, ['enter', 'leave', 'enter', 'leave']);
        assert.deepStrictEqual(outer, [20, 30]);
        assert.deepStrictEqual(inner, delta ? [0, 0] : [20, 30]);
      });

      it(`should keep ${temporality} history when a held callback finishes late`, async () => {
        const now = sinon.stub(Date, 'now').returns(1000);
        const reader = new Reader({ cardinalitySelector: () => 2 });
        const provider = new MeterProvider({ readers: [reader] });
        const counter = provider
          .getMeter('test')
          .createObservableCounter('requests');
        let release!: () => void;
        const gate = new Promise<void>(resolve => {
          release = resolve;
        });
        let round = 0;
        counter.addCallback(async result => {
          const scale = ++round;
          if (scale === 1) await gate;
          result.observe(10 * scale, { route: 'a' });
          result.observe(20 * scale, { route: 'b' });
        });
        const first = reader.collect();
        now.returns(2000);
        const second = await reader.collect({ timeoutMillis: 100 });
        release();
        const late = await first;
        now.returns(3000);
        const third = await reader.collect();
        for (const result of [late, second, third]) {
          assert.deepStrictEqual(result.errors, []);
        }
        if (delta) {
          // The newer report already covered the earlier interval.
          assert.deepStrictEqual(late.resourceMetrics.scopeMetrics, []);
        } else {
          assert.deepStrictEqual(
            overflowAndTotal(late.resourceMetrics.scopeMetrics[0].metrics[0]),
            [20, 30]
          );
        }
        assert.deepStrictEqual(
          overflowAndTotal(second.resourceMetrics.scopeMetrics[0].metrics[0]),
          [40, 60]
        );
        const metric = third.resourceMetrics.scopeMetrics[0].metrics[0];
        assert.deepStrictEqual(
          overflowAndTotal(metric),
          delta ? [20, 30] : [60, 90]
        );
        for (const point of metric.dataPoints) {
          assert.deepStrictEqual(point.startTime, [2, 0]);
          assert.deepStrictEqual(point.endTime, [3, 0]);
        }
      });

      it(`should timestamp both ${temporality} points when collection is invoked`, async () => {
        const now = sinon.stub(Date, 'now').returns(1000);
        const reader = new Reader({ cardinalitySelector: () => 2 });
        const provider = new MeterProvider({ readers: [reader] });
        let release!: () => void;
        const gate = new Promise<void>(resolve => {
          release = resolve;
        });
        const counter = provider
          .getMeter('test')
          .createObservableCounter('requests');
        let calls = 0;
        counter.addCallback(async result => {
          if (++calls === 1) await gate;
          result.observe(10, { route: 'a' });
          result.observe(20, { route: 'b' });
        });
        const first = reader.collect();
        now.returns(2000);
        const second = reader.collect();
        now.returns(9000);
        release();
        const results = await Promise.all([first, second]);
        for (const [i, { errors, resourceMetrics }] of results.entries()) {
          assert.deepStrictEqual(errors, []);
          const metric = resourceMetrics.scopeMetrics[0].metrics[0];
          assert.deepStrictEqual(
            overflowAndTotal(metric),
            delta && i === 1 ? [0, 0] : [20, 30]
          );
          for (const point of metric.dataPoints) {
            assert.deepStrictEqual(point.startTime, [1, 0]);
            assert.deepStrictEqual(point.endTime, [i + 1, 0]);
          }
        }
      });

      for (const { name, values, deltas } of [
        { name: 'unchanged', values: [1, 1, 1, 1, 1], deltas: [1, 0, 1, 0, 0] },
        { name: 'growing', values: [1, 2, 3, 4, 5], deltas: [1, 1, 3, 2, 2] },
      ]) {
        it(`should report ${temporality} overflow at unequal rates with ${name} values`, async () => {
          const a = new Reader({ cardinalitySelector: () => 2 });
          const b = new Reader({ cardinalitySelector: () => 2 });
          const provider = new MeterProvider({ readers: [a, b] });
          const counter = provider
            .getMeter('test')
            .createObservableCounter('requests');
          let round = 0;
          counter.addCallback(result => {
            const value = values[round++];
            result.observe(10 * value, { route: 'a' });
            result.observe(20 * value, { route: 'b' });
          });

          const results = [];
          for (const reader of [a, a, b, a, b]) {
            results.push(await collectOverflowAndTotal(reader));
          }
          assert.deepStrictEqual(
            results,
            (delta ? deltas : values).map(n => [20 * n, 30 * n])
          );
        });
      }

      for (const sharedView of [false, true]) {
        it(`should isolate concurrent ${temporality} observations ${sharedView ? 'with' : 'without'} a shared view`, async () => {
          sinon.stub(Date, 'now').returns(1000);
          const a = new Reader({ cardinalitySelector: () => 2 });
          const b = new Reader({ cardinalitySelector: () => 2 });
          const provider = new MeterProvider({
            readers: [a, b],
            views: sharedView
              ? [{ instrumentName: 'requests', aggregationCardinalityLimit: 2 }]
              : [],
          });
          const meter = provider.getMeter('test');
          const counter = meter.createObservableCounter('requests');
          // Each pair is A and B at the same timestamp. Repeat, then grow.
          const values = [1, 2, 1, 2, 3, 4];
          let observations = 0;
          counter.addCallback(result => {
            const value = values[observations++];
            result.observe(value, { route: 'a' });
            result.observe(2 * value, { route: 'b' });
          });
          meter.addBatchObservableCallback(
            result => {
              result.observe(counter, 3, { route: 'c' });
            },
            [counter]
          );

          const collectBoth = () =>
            Promise.all([
              collectOverflowAndTotal(a),
              collectOverflowAndTotal(b),
            ]);
          const initial = [
            [5, 6],
            [7, 9],
          ];
          const unchanged = delta
            ? [
                [0, 0],
                [0, 0],
              ]
            : initial;
          const growing = delta
            ? [
                [4, 6],
                [4, 6],
              ]
            : [
                [9, 12],
                [11, 15],
              ];
          assert.deepStrictEqual(await collectBoth(), initial);
          assert.deepStrictEqual(await collectBoth(), unchanged);
          assert.deepStrictEqual(await collectBoth(), growing);
          assert.strictEqual(observations, values.length);
        });
      }

      it(`should bound ${temporality} points at the default limit for each reader`, async () => {
        const a = new Reader();
        const b = new Reader();
        const provider = new MeterProvider({ readers: [a, b] });
        const counter = provider
          .getMeter('test')
          .createObservableCounter('requests');
        let value = 0;
        counter.addCallback(result => {
          value++;
          for (let route = 0; route < 2001; route++) {
            result.observe(value, { route });
          }
        });

        assert.deepStrictEqual(
          await collectOverflowAndTotal(a, 2000),
          [2, 2001]
        );
        assert.deepStrictEqual(
          await collectOverflowAndTotal(a, 2000),
          delta ? [2, 2001] : [4, 4002]
        );
        assert.deepStrictEqual(
          await collectOverflowAndTotal(b, 2000),
          [6, 6003]
        );
      });
    }
  });

  describe('aggregationCardinalityLimit via MetricReader should apply the cardinality limit', () => {
    it('should respect the aggregationCardinalityLimit set via MetricReader', async () => {
      const reader = new TestMetricReader({
        cardinalitySelector: (instrumentType: InstrumentType) => 2, // Set cardinality limit to 2 via cardinalitySelector
      });
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
      });

      const meter = meterProvider.getMeter('meter1', 'v1.0.0');
      const counter = meter.createCounter('test-counter');

      // Add values with different attributes
      counter.add(1, { attr1: 'value1' });
      counter.add(1, { attr2: 'value2' });
      counter.add(1, { attr3: 'value3' });
      counter.add(1, { attr1: 'value1' });

      // Perform collection
      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);

      const metricData = resourceMetrics.scopeMetrics[0].metrics[0];
      assert.strictEqual(metricData.dataPoints.length, 2);

      // Check if the overflow data point is present
      const overflowDataPoint = (
        metricData.dataPoints as DataPoint<number>[]
      ).find((dataPoint: DataPoint<number>) =>
        Object.prototype.hasOwnProperty.call(
          dataPoint.attributes,
          'otel.metric.overflow'
        )
      );
      assert.ok(overflowDataPoint);
      assert.strictEqual(overflowDataPoint.value, 2);
    });
  });

  describe('default aggregationCardinalityLimit should apply the cardinality limit', () => {
    it('should respect the default aggregationCardinalityLimit', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
      });

      const meter = meterProvider.getMeter('meter1', 'v1.0.0');
      const counter = meter.createCounter('test-counter');

      // Add values with different attributes
      for (let i = 0; i < 2001; i++) {
        const attributes = { [`attr${i}`]: `value${i}` };
        counter.add(1, attributes);
      }

      // Perform collection
      const { resourceMetrics, errors } = await reader.collect();

      assert.strictEqual(errors.length, 0);
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);

      const metricData = resourceMetrics.scopeMetrics[0].metrics[0];
      assert.strictEqual(metricData.dataPoints.length, 2000);

      // Check if the overflow data point is present
      const overflowDataPoint = (
        metricData.dataPoints as DataPoint<number>[]
      ).find((dataPoint: DataPoint<number>) =>
        Object.prototype.hasOwnProperty.call(
          dataPoint.attributes,
          'otel.metric.overflow'
        )
      );
      assert.ok(overflowDataPoint);
      assert.strictEqual(overflowDataPoint.value, 2);
    });
  });

  describe('shutdown', () => {
    it('should shutdown all registered metric readers', async () => {
      const reader1 = new TestMetricReader();
      const reader2 = new TestMetricReader();
      const reader1ShutdownSpy = sinon.spy(reader1, 'shutdown');
      const reader2ShutdownSpy = sinon.spy(reader2, 'shutdown');
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader1, reader2],
      });

      await meterProvider.shutdown({ timeoutMillis: 1234 });
      await meterProvider.shutdown();
      await meterProvider.shutdown();

      assert.strictEqual(reader1ShutdownSpy.callCount, 1);
      assert.deepStrictEqual(reader1ShutdownSpy.args[0][0], {
        timeoutMillis: 1234,
      });
      assert.strictEqual(reader2ShutdownSpy.callCount, 1);
      assert.deepStrictEqual(reader2ShutdownSpy.args[0][0], {
        timeoutMillis: 1234,
      });
    });
  });

  describe('when a metric reader fails', () => {
    let reported: unknown[];
    beforeEach(() => {
      reported = [];
      setGlobalErrorHandler(error => reported.push(error));
    });
    afterEach(() => {
      setGlobalErrorHandler(loggingErrorHandler());
    });

    for (const method of ['shutdown', 'forceFlush'] as const) {
      describe(method, () => {
        it('should wait for every metric reader before rejecting', async () => {
          const failure = new Error('failed');
          let releaseSlow = () => {};
          const reader1 = new TestMetricReader();
          const reader2 = new TestMetricReader();
          sinon.stub(reader1, method).rejects(failure);
          sinon.stub(reader2, method).callsFake(
            () =>
              new Promise<void>(resolve => {
                releaseSlow = resolve;
              })
          );
          const meterProvider = new MeterProvider({
            resource: testResource,
            readers: [reader1, reader2],
          });

          const result = meterProvider[method]();

          assert.strictEqual(await isSettledAfterTick(result), false);
          releaseSlow();
          await assert.rejects(result, error => error === failure);
        });

        it('should reject with the first failure in reader order and report the others', async () => {
          const first = new Error('first');
          const second = new Error('second');
          const reader1 = new TestMetricReader();
          const reader2 = new TestMetricReader();
          sinon
            .stub(reader1, method)
            .callsFake(
              () =>
                new Promise<void>((_resolve, reject) =>
                  setTimeout(() => reject(first))
                )
            );
          sinon.stub(reader2, method).rejects(second);
          const meterProvider = new MeterProvider({
            resource: testResource,
            readers: [reader1, reader2],
          });

          await assert.rejects(
            meterProvider[method](),
            error => error === first
          );
          assert.deepStrictEqual(reported, [second]);
        });
      });
    }
  });

  describe('forceFlush', () => {
    it('should forceFlush all registered metric readers', async () => {
      const reader1 = new TestMetricReader();
      const reader2 = new TestMetricReader();
      const reader1ForceFlushSpy = sinon.spy(reader1, 'forceFlush');
      const reader2ForceFlushSpy = sinon.spy(reader2, 'forceFlush');
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader1, reader2],
      });

      await meterProvider.forceFlush({ timeoutMillis: 1234 });
      await meterProvider.forceFlush({ timeoutMillis: 5678 });
      assert.strictEqual(reader1ForceFlushSpy.callCount, 2);
      assert.deepStrictEqual(reader1ForceFlushSpy.args[0][0], {
        timeoutMillis: 1234,
      });
      assert.deepStrictEqual(reader1ForceFlushSpy.args[1][0], {
        timeoutMillis: 5678,
      });
      assert.strictEqual(reader2ForceFlushSpy.callCount, 2);
      assert.deepStrictEqual(reader2ForceFlushSpy.args[0][0], {
        timeoutMillis: 1234,
      });
      assert.deepStrictEqual(reader2ForceFlushSpy.args[1][0], {
        timeoutMillis: 5678,
      });

      await meterProvider.shutdown();
      await meterProvider.forceFlush();
      assert.strictEqual(reader1ForceFlushSpy.callCount, 2);
      assert.strictEqual(reader2ForceFlushSpy.callCount, 2);
    });
  });

  describe('viewMatchingMode', () => {
    it('should warn and fall back to independent mode when given an unsupported value', async () => {
      const warnSpy = sinon.spy(diag, 'warn');
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        viewMatchingMode: 'unsupported' as unknown as ViewMatchingMode,
        views: [
          {
            instrumentName: 'http.client.request.duration',
            name: 'http.client.latency',
            aggregation: { type: AggregationType.SUM },
          },
          {
            instrumentName: '*',
            attributesProcessors: [
              createDenyListAttributesProcessor(['http.response.status_code']),
            ],
          },
        ],
      });

      assert.ok(
        warnSpy.calledWithMatch(
          'Unsupported viewMatchingMode "unsupported", falling back to "independent"'
        )
      );

      const meter = meterProvider.getMeter('otelhttp');
      const hist = meter.createHistogram('http.client.request.duration');
      hist.record(42, {
        'http.request.method': 'GET',
        'http.response.status_code': 200,
      });

      const { resourceMetrics, errors } = await reader.collect();
      assert.strictEqual(errors.length, 0);
      // In independent mode, two separate streams are produced.
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 2);
    });

    it('should compose rename, aggregation, description, and attribute filtering into one stream', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        viewMatchingMode: 'composable',
        views: [
          {
            meterName: 'otelhttp',
            instrumentName: 'http.client.request.duration',
            name: 'http.client.latency',
            description: 'Client request latency sum',
            aggregation: { type: AggregationType.SUM },
          },
          {
            meterName: 'otelhttp',
            attributesProcessors: [
              createDenyListAttributesProcessor(['http.response.status_code']),
            ],
          },
        ],
      });

      const meter = meterProvider.getMeter('otelhttp');
      const hist = meter.createHistogram('http.client.request.duration');
      hist.record(42, {
        'http.request.method': 'GET',
        'http.response.status_code': 200,
      });

      const { resourceMetrics, errors } = await reader.collect();
      assert.strictEqual(errors.length, 0);
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);

      const metric = resourceMetrics.scopeMetrics[0].metrics[0];
      assertMetricData(metric, DataPointType.SUM, {
        name: 'http.client.latency',
        description: 'Client request latency sum',
        type: InstrumentType.HISTOGRAM,
      });
      assert.strictEqual(metric.dataPoints.length, 1);
      assertPartialDeepStrictEqual(metric.dataPoints[0], {
        attributes: { 'http.request.method': 'GET' },
        value: 42,
      });
    });

    it('should compose attribute filters using logical AND across views', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        viewMatchingMode: 'composable',
        views: [
          {
            instrumentName: 'test-counter',
            attributesProcessors: [
              createAllowListAttributesProcessor(['a', 'b', 'c']),
            ],
          },
          {
            instrumentName: '*',
            attributesProcessors: [
              createAllowListAttributesProcessor(['b', 'c', 'd']),
            ],
          },
          {
            instrumentName: '*',
            attributesProcessors: [createDenyListAttributesProcessor(['c'])],
          },
        ],
      });

      const meter = meterProvider.getMeter('test');
      const counter = meter.createCounter('test-counter');
      counter.add(5, { a: '1', b: '2', c: '3', d: '4', e: '5' });

      const { resourceMetrics, errors } = await reader.collect();
      assert.strictEqual(errors.length, 0);
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);
      assertPartialDeepStrictEqual(
        resourceMetrics.scopeMetrics[0].metrics[0].dataPoints[0],
        {
          attributes: { b: '2' },
          value: 5,
        }
      );
    });

    it('should honor advice.explicitBucketBoundaries when no view overrides aggregation or last explicit aggregation is DEFAULT', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        viewMatchingMode: 'composable',
        views: [
          {
            instrumentName: 'advised-hist-default',
            aggregation: {
              type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
              options: { boundaries: [1, 2] },
            },
          },
          {
            instrumentName: 'advised-hist-default',
            aggregation: { type: AggregationType.DEFAULT },
          },
          {
            instrumentName: 'advised-hist-override',
            aggregation: {
              type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
              options: { boundaries: [100, 200] },
            },
          },
          {
            instrumentName: '*',
            attributesProcessors: [createDenyListAttributesProcessor(['drop'])],
          },
        ],
      });

      const meter = meterProvider.getMeter('test');
      const histDefault = meter.createHistogram('advised-hist-default', {
        advice: { explicitBucketBoundaries: [10, 20, 30] },
      });
      const histOverride = meter.createHistogram('advised-hist-override', {
        advice: { explicitBucketBoundaries: [10, 20, 30] },
      });

      histDefault.record(15, { keep: '1', drop: '2' });
      histOverride.record(150, { keep: '1', drop: '2' });

      const { resourceMetrics, errors } = await reader.collect();
      assert.strictEqual(errors.length, 0);
      const metrics = resourceMetrics.scopeMetrics[0].metrics;
      assert.strictEqual(metrics.length, 2);

      const defaultMetric = metrics.find(
        m => m.descriptor.name === 'advised-hist-default'
      ) as HistogramMetricData;
      const overrideMetric = metrics.find(
        m => m.descriptor.name === 'advised-hist-override'
      ) as HistogramMetricData;

      assert.deepStrictEqual(
        defaultMetric.dataPoints[0].value.buckets.boundaries,
        [10, 20, 30]
      );
      assert.deepStrictEqual(defaultMetric.dataPoints[0].attributes, {
        keep: '1',
      });
      assert.deepStrictEqual(
        overrideMetric.dataPoints[0].value.buckets.boundaries,
        [100, 200]
      );
      assert.deepStrictEqual(overrideMetric.dataPoints[0].attributes, {
        keep: '1',
      });
    });

    it('should allow specific view to re-enable metric after global DROP view', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        viewMatchingMode: 'composable',
        views: [
          {
            instrumentName: '*',
            aggregation: { type: AggregationType.DROP },
          },
          {
            instrumentName: 'kept-counter',
            aggregation: { type: AggregationType.DEFAULT },
          },
        ],
      });

      const meter = meterProvider.getMeter('test');
      meter.createCounter('dropped-counter').add(1);
      meter.createCounter('kept-counter').add(3);

      const { resourceMetrics, errors } = await reader.collect();
      assert.strictEqual(errors.length, 0);
      assert.strictEqual(resourceMetrics.scopeMetrics.length, 1);
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);
      assert.strictEqual(
        resourceMetrics.scopeMetrics[0].metrics[0].descriptor.name,
        'kept-counter'
      );
      assert.strictEqual(
        resourceMetrics.scopeMetrics[0].metrics[0].dataPoints[0].value,
        3
      );
    });

    it('should apply last-wins aggregationCardinalityLimit across composed views', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        viewMatchingMode: 'composable',
        views: [
          {
            instrumentName: 'limited-counter',
            aggregationCardinalityLimit: 10,
          },
          {
            instrumentName: '*',
            aggregationCardinalityLimit: 2,
          },
          {
            instrumentName: '*',
            description: 'does not clear cardinality limit',
          },
        ],
      });

      const meter = meterProvider.getMeter('test');
      const counter = meter.createCounter('limited-counter');
      counter.add(1, { k: '1' });
      counter.add(1, { k: '2' });
      counter.add(1, { k: '3' });

      const { resourceMetrics, errors } = await reader.collect();
      assert.strictEqual(errors.length, 0);
      const metric = resourceMetrics.scopeMetrics[0].metrics[0];
      assert.strictEqual(
        metric.descriptor.description,
        'does not clear cardinality limit'
      );
      assert.strictEqual(metric.dataPoints.length, 2);
      const overflowPoint = (metric.dataPoints as DataPoint<number>[]).find(
        dp =>
          Object.prototype.hasOwnProperty.call(
            dp.attributes,
            'otel.metric.overflow'
          )
      );
      assert.ok(overflowPoint);
      assert.strictEqual(overflowPoint.value, 2);
    });

    it('should create separate streams for distinct configured names and compose unnamed views into each', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        viewMatchingMode: 'composable',
        views: [
          {
            instrumentName: 'base-counter',
            name: 'stream-a',
            description: 'desc a',
          },
          {
            instrumentName: 'base-counter',
            name: 'stream-b',
            description: 'desc b',
          },
          {
            instrumentName: '*',
            attributesProcessors: [createDenyListAttributesProcessor(['drop'])],
          },
        ],
      });

      const meter = meterProvider.getMeter('test');
      meter.createCounter('base-counter').add(7, { keep: 'yes', drop: 'no' });

      const { resourceMetrics, errors } = await reader.collect();
      assert.strictEqual(errors.length, 0);
      const metrics = resourceMetrics.scopeMetrics[0].metrics;
      assert.strictEqual(metrics.length, 2);
      assert.strictEqual(metrics[0].descriptor.name, 'stream-a');
      assert.strictEqual(metrics[0].descriptor.description, 'desc a');
      assert.deepStrictEqual(metrics[0].dataPoints[0].attributes, {
        keep: 'yes',
      });
      assert.strictEqual(metrics[1].descriptor.name, 'stream-b');
      assert.strictEqual(metrics[1].descriptor.description, 'desc b');
      assert.deepStrictEqual(metrics[1].dataPoints[0].attributes, {
        keep: 'yes',
      });
    });

    it('should compose views for asynchronous instruments', async () => {
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        viewMatchingMode: 'composable',
        views: [
          {
            instrumentName: 'async-counter',
            name: 'renamed-async-counter',
            description: 'composed async description',
          },
          {
            instrumentName: '*',
            attributesProcessors: [
              createAllowListAttributesProcessor(['keep']),
            ],
          },
        ],
      });

      const meter = meterProvider.getMeter('test');
      const observable = meter.createObservableCounter('async-counter');
      observable.addCallback(result => {
        result.observe(10, { keep: 'yes', drop: 'no' });
      });

      const { resourceMetrics, errors } = await reader.collect();
      assert.strictEqual(errors.length, 0);
      const metrics = resourceMetrics.scopeMetrics[0].metrics;
      assert.strictEqual(metrics.length, 1);
      assertMetricData(metrics[0], DataPointType.SUM, {
        name: 'renamed-async-counter',
        description: 'composed async description',
        type: InstrumentType.OBSERVABLE_COUNTER,
      });
      assertPartialDeepStrictEqual(metrics[0].dataPoints[0], {
        attributes: { keep: 'yes' },
        value: 10,
      });
    });

    it('should produce a single storage and zero warnings when an instrument is created twice in composable mode', async () => {
      const warnSpy = sinon.spy(diag, 'warn');
      const reader = new TestMetricReader();
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
        viewMatchingMode: 'composable',
        views: [
          {
            instrumentName: 'dup-counter',
            attributesProcessors: [
              createAllowListAttributesProcessor(['k1', 'k2']),
            ],
          },
          {
            instrumentName: 'dup-counter',
            attributesProcessors: [
              createAllowListAttributesProcessor(['k2', 'k3']),
            ],
          },
        ],
      });

      const meter = meterProvider.getMeter('test');
      const c1 = meter.createCounter('dup-counter');
      const c2 = meter.createCounter('dup-counter');
      c1.add(1, { k1: 'v1', k2: 'v2', k3: 'v3' });
      c2.add(2, { k1: 'v1', k2: 'v2', k3: 'v3' });

      const { resourceMetrics, errors } = await reader.collect();
      assert.strictEqual(errors.length, 0);
      assert.strictEqual(warnSpy.callCount, 0);
      assert.strictEqual(resourceMetrics.scopeMetrics[0].metrics.length, 1);
      assertPartialDeepStrictEqual(
        resourceMetrics.scopeMetrics[0].metrics[0].dataPoints[0],
        {
          attributes: { k2: 'v2' },
          value: 3,
        }
      );
    });
  });
});
