/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as sinon from 'sinon';
import { SumAggregator } from '../../src/aggregator';
import { AggregationTemporality } from '../../src/export/AggregationTemporality';
import { DataPointType } from '../../src/export/MetricData';
import { DeltaMetricProcessor } from '../../src/state/DeltaMetricProcessor';
import { AttributeHashMap } from '../../src/state/HashMap';
import type { MetricCollectorHandle } from '../../src/state/MetricCollector';
import { TemporalMetricProcessor } from '../../src/state/TemporalMetricProcessor';
import {
  assertMetricData,
  assertDataPoint,
  defaultInstrumentDescriptor,
} from '../util';

const deltaCollector1: MetricCollectorHandle = {
  selectAggregationTemporality: () => AggregationTemporality.DELTA,
  selectCardinalityLimit: () => 2000,
};

const deltaCollector2: MetricCollectorHandle = {
  selectAggregationTemporality: () => AggregationTemporality.DELTA,
  selectCardinalityLimit: () => 2000,
};

const cumulativeCollector1: MetricCollectorHandle = {
  selectAggregationTemporality: () => AggregationTemporality.CUMULATIVE,
  selectCardinalityLimit: () => 2000,
};

describe('TemporalMetricProcessor', () => {
  afterEach(() => {
    sinon.restore();
  });

  describe('buildMetrics', () => {
    describe('single delta collector', () => {
      it('should build delta recording metrics', () => {
        const spy = sinon.spy(deltaCollector1, 'selectAggregationTemporality');

        const aggregator = new SumAggregator(true);
        const deltaMetricStorage = new DeltaMetricProcessor(aggregator);
        const temporalMetricStorage = new TemporalMetricProcessor(aggregator, [
          deltaCollector1,
        ]);
        deltaMetricStorage.record(1, {}, 1000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            deltaCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [2, 2]
          );

          assertMetricData(
            metric,
            DataPointType.SUM,
            defaultInstrumentDescriptor,
            AggregationTemporality.DELTA
          );
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(metric.dataPoints[0], {}, 1, [1, 0], [2, 2]);
        }

        deltaMetricStorage.record(2, {}, 3000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            deltaCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [4, 4]
          );

          assertMetricData(
            metric,
            DataPointType.SUM,
            defaultInstrumentDescriptor,
            AggregationTemporality.DELTA
          );
          assert.strictEqual(metric.dataPoints.length, 1);
          // Time span: (lastCollectionTime, collectionTime)
          assertDataPoint(metric.dataPoints[0], {}, 2, [2, 2], [4, 4]);
        }

        {
          const metric = temporalMetricStorage.buildMetrics(
            deltaCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [5, 5]
          );

          // nothing recorded -> nothing collected
          assert.equal(metric, undefined);
        }

        // selectAggregationTemporality should be called only once.
        assert.strictEqual(spy.callCount, 1);
      });
    });

    describe('two delta collector', () => {
      it('should build delta recording metrics', () => {
        const aggregator = new SumAggregator(true);
        const deltaMetricStorage = new DeltaMetricProcessor(aggregator);
        const temporalMetricStorage = new TemporalMetricProcessor(aggregator, [
          deltaCollector1,
          deltaCollector2,
        ]);

        deltaMetricStorage.record(1, {}, 1000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            deltaCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [2, 2]
          );

          assertMetricData(
            metric,
            DataPointType.SUM,
            defaultInstrumentDescriptor,
            AggregationTemporality.DELTA
          );
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(metric.dataPoints[0], {}, 1, [1, 0], [2, 2]);
        }

        {
          const metric = temporalMetricStorage.buildMetrics(
            deltaCollector2,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [3, 3]
          );

          assertMetricData(
            metric,
            DataPointType.SUM,
            defaultInstrumentDescriptor,
            AggregationTemporality.DELTA
          );
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(metric.dataPoints[0], {}, 1, [1, 0], [3, 3]);
        }
      });
    });

    describe('single cumulative collector', () => {
      it('should build delta recording metrics', () => {
        const spy = sinon.spy(
          cumulativeCollector1,
          'selectAggregationTemporality'
        );

        const aggregator = new SumAggregator(true);
        const deltaMetricStorage = new DeltaMetricProcessor(aggregator);
        const temporalMetricStorage = new TemporalMetricProcessor(aggregator, [
          cumulativeCollector1,
        ]);

        deltaMetricStorage.record(1, {}, 1000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            cumulativeCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [2, 2]
          );

          assertMetricData(
            metric,
            DataPointType.SUM,
            defaultInstrumentDescriptor,
            AggregationTemporality.CUMULATIVE
          );
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(metric.dataPoints[0], {}, 1, [1, 0], [2, 2]);
        }

        deltaMetricStorage.record(2, {}, 3000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            cumulativeCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [4, 4]
          );

          assertMetricData(
            metric,
            DataPointType.SUM,
            defaultInstrumentDescriptor,
            AggregationTemporality.CUMULATIVE
          );
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(metric.dataPoints[0], {}, 3, [1, 0], [4, 4]);
        }

        // selectAggregationTemporality should be called only once.
        assert.strictEqual(spy.callCount, 1);
      });
    });

    describe('cumulative collector with delta collector', () => {
      it('should build delta recording metrics', () => {
        const aggregator = new SumAggregator(true);
        const deltaMetricStorage = new DeltaMetricProcessor(aggregator);
        const temporalMetricStorage = new TemporalMetricProcessor(aggregator, [
          cumulativeCollector1,
          deltaCollector1,
        ]);

        deltaMetricStorage.record(1, {}, 1000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            cumulativeCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [2, 2]
          );

          assertMetricData(
            metric,
            DataPointType.SUM,
            defaultInstrumentDescriptor,
            AggregationTemporality.CUMULATIVE
          );
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(metric.dataPoints[0], {}, 1, [1, 0], [2, 2]);
        }

        deltaMetricStorage.record(2, {}, 3000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            deltaCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [4, 4]
          );

          assertMetricData(
            metric,
            DataPointType.SUM,
            defaultInstrumentDescriptor,
            AggregationTemporality.DELTA
          );
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(metric.dataPoints[0], {}, 3, [1, 0], [4, 4]);
        }
        {
          const metric = temporalMetricStorage.buildMetrics(
            cumulativeCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [5, 5]
          );

          assertMetricData(
            metric,
            DataPointType.SUM,
            defaultInstrumentDescriptor,
            AggregationTemporality.CUMULATIVE
          );
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(metric.dataPoints[0], {}, 3, [1, 0], [5, 5]);
        }
      });
    });

    describe('cardinality limit', () => {
      const overflowAttributes = { 'otel.metric.overflow': true };

      it('should apply the limit across collections of a cumulative collector', () => {
        const aggregator = new SumAggregator(true);
        const deltaMetricStorage = new DeltaMetricProcessor(aggregator, 3);
        const temporalMetricStorage = new TemporalMetricProcessor(
          aggregator,
          [cumulativeCollector1],
          3
        );

        deltaMetricStorage.record(1, { key: 'a' }, 1000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            cumulativeCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [2, 2]
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(metric.dataPoints[0], { key: 'a' }, 1);
        }

        // Each collection stays below the limit on its own; the limit must
        // still hold across the cumulative history.
        deltaMetricStorage.record(2, { key: 'b' }, 3000);
        deltaMetricStorage.record(3, { key: 'c' }, 3000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            cumulativeCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [4, 4]
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 3);
          assertDataPoint(metric.dataPoints[0], { key: 'a' }, 1);
          assertDataPoint(metric.dataPoints[1], { key: 'b' }, 2);
          assertDataPoint(metric.dataPoints[2], overflowAttributes, 3);
        }

        deltaMetricStorage.record(4, { key: 'd' }, 5000);
        deltaMetricStorage.record(5, { key: 'a' }, 5000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            cumulativeCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [6, 6]
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 3);
          // 'a' is already tracked, so it is updated, not moved to overflow.
          assertDataPoint(metric.dataPoints[0], { key: 'a' }, 6);
          assertDataPoint(metric.dataPoints[1], { key: 'b' }, 2);
          assertDataPoint(metric.dataPoints[2], overflowAttributes, 7);
        }
      });

      it('should apply the limit per collection of a delta collector', () => {
        const aggregator = new SumAggregator(true);
        const deltaMetricStorage = new DeltaMetricProcessor(aggregator, 3);
        const temporalMetricStorage = new TemporalMetricProcessor(
          aggregator,
          [deltaCollector1],
          3
        );

        deltaMetricStorage.record(1, { key: 'a' }, 1000);
        deltaMetricStorage.record(2, { key: 'b' }, 1000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            deltaCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [2, 2]
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 2);
        }

        deltaMetricStorage.record(3, { key: 'c' }, 3000);
        deltaMetricStorage.record(4, { key: 'd' }, 3000);
        {
          const metric = temporalMetricStorage.buildMetrics(
            deltaCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [4, 4]
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 2);
          assertDataPoint(metric.dataPoints[0], { key: 'c' }, 3);
          assertDataPoint(metric.dataPoints[1], { key: 'd' }, 4);
        }
      });

      it('should not count the overflow attribute set as a new attribute set', () => {
        const aggregator = new SumAggregator(true);
        const deltaMetricStorage = new DeltaMetricProcessor(aggregator, 3);
        const temporalMetricStorage = new TemporalMetricProcessor(
          aggregator,
          [cumulativeCollector1],
          3
        );

        {
          const measurements = new AttributeHashMap<number>();
          measurements.set({ key: 'a' }, 1);
          measurements.set({ key: 'b' }, 2);
          measurements.set({ key: 'c' }, 3);
          deltaMetricStorage.batchCumulate(measurements, [1, 1]);
          const metric = temporalMetricStorage.buildMetrics(
            cumulativeCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [2, 2]
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 3);
          assertDataPoint(metric.dataPoints[0], { key: 'a' }, 1);
          assertDataPoint(metric.dataPoints[1], { key: 'b' }, 2);
          assertDataPoint(metric.dataPoints[2], overflowAttributes, 3);
        }

        {
          // Overflow is the first attribute set of this collection: it must
          // not consume a cardinality slot of an already-tracked attribute.
          const measurements = new AttributeHashMap<number>();
          measurements.set({ key: 'd' }, 4);
          measurements.set({ key: 'a' }, 5);
          measurements.set({ key: 'b' }, 6);
          deltaMetricStorage.batchCumulate(measurements, [3, 3]);
          const metric = temporalMetricStorage.buildMetrics(
            cumulativeCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [4, 4]
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 3);
          assertDataPoint(metric.dataPoints[0], { key: 'a' }, 5);
          assertDataPoint(metric.dataPoints[1], { key: 'b' }, 6);
          assertDataPoint(metric.dataPoints[2], overflowAttributes, 4);
        }
      });

      it('should keep retained state bounded across uneven collection rates of two collectors', () => {
        // When one collector collects more often than another, the slower one
        // used to accumulate an unbounded list of per-interval maps. Now the
        // maps are merged eagerly and capped by the cardinality limit.
        const aggregator = new SumAggregator(true);
        const deltaMetricStorage = new DeltaMetricProcessor(aggregator, 3);
        const temporalMetricStorage = new TemporalMetricProcessor(
          aggregator,
          [deltaCollector1, deltaCollector2],
          3
        );

        // Collect with collector 1 across three intervals while collector 2
        // does not collect.
        for (let interval = 0; interval < 3; interval++) {
          deltaMetricStorage.record(
            1,
            { key: `k${interval}-a` },
            interval * 1000 + 100
          );
          deltaMetricStorage.record(
            1,
            { key: `k${interval}-b` },
            interval * 1000 + 100
          );
          temporalMetricStorage.buildMetrics(
            deltaCollector1,
            defaultInstrumentDescriptor,
            deltaMetricStorage.collect(),
            [interval + 1, 0]
          );
        }

        // Collector 2 finally collects: it sees at most `cardinalityLimit`
        // data points, including the overflow bucket, instead of growing
        // linearly with the number of intermediate collections.
        const metric = temporalMetricStorage.buildMetrics(
          deltaCollector2,
          defaultInstrumentDescriptor,
          deltaMetricStorage.collect(),
          [4, 4]
        );
        assertMetricData(metric, DataPointType.SUM);
        assert.ok(metric.dataPoints.length <= 3);
        const hasOverflow = metric.dataPoints.some(
          dp =>
            Object.prototype.hasOwnProperty.call(
              dp.attributes,
              'otel.metric.overflow'
            )
        );
        assert.ok(
          hasOverflow,
          'expected overflow bucket when retained state exceeds limit'
        );
      });
    });
  });
});
