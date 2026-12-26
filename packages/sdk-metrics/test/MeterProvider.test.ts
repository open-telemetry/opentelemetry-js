/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { diag } from '@opentelemetry/api';
import type { HistogramMetricData, DataPoint, ViewMatchingMode } from '../src';
import { MeterProvider, InstrumentType, DataPointType } from '../src';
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
import { TestMetricReader } from './export/TestMetricReader';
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
      assert.strictEqual(overflowDataPoint.value, 3);
    });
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
