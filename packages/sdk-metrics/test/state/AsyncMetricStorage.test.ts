/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';

import { SumAggregator } from '../../src/aggregator';
import { AggregationTemporality } from '../../src/export/AggregationTemporality';
import { DataPointType } from '../../src/export/MetricData';
import type { MetricCollectorHandle } from '../../src/state/MetricCollector';
import { AsyncMetricStorage } from '../../src/state/AsyncMetricStorage';
import { AttributeHashMap } from '../../src/state/HashMap';
import { createNoopAttributesProcessor } from '../../src/view/AttributesProcessor';
import { ObservableRegistry } from '../../src/state/ObservableRegistry';
import {
  assertMetricData,
  assertDataPoint,
  defaultInstrumentDescriptor,
  ObservableCallbackDelegate,
} from '../util';
import { ObservableInstrument } from '../../src/Instruments';
import type { HrTime } from '@opentelemetry/api';

const deltaCollector: MetricCollectorHandle = {
  selectAggregationTemporality: () => AggregationTemporality.DELTA,
  selectCardinalityLimit: () => 2000,
};

const cumulativeCollector: MetricCollectorHandle = {
  selectAggregationTemporality: () => AggregationTemporality.CUMULATIVE,
  selectCardinalityLimit: () => 2000,
};

describe('AsyncMetricStorage', () => {
  describe('collect', () => {
    it('should keep interleaved observations and resets local to each collector', () => {
      const storage = new AsyncMetricStorage(
        defaultInstrumentDescriptor,
        new SumAggregator(true),
        createNoopAttributesProcessor(),
        [deltaCollector, cumulativeCollector],
        1
      );
      const time: HrTime = [1, 0];
      const overflow = { 'otel.metric.overflow': true };
      function record(
        collector: MetricCollectorHandle,
        key: string,
        value: number
      ) {
        const batch = new AttributeHashMap<number>();
        batch.set({ key }, value);
        storage.record(collector, batch, time);
      }
      function collect(collector: MetricCollectorHandle) {
        const metric = storage.collect(collector, time);
        assertMetricData(metric, DataPointType.SUM);
        assert.strictEqual(metric.dataPoints.length, 1);
        assert.deepStrictEqual(metric.dataPoints[0].attributes, overflow);
        return metric.dataPoints[0].value;
      }

      record(deltaCollector, 'a', 10);
      const foreign = { ...deltaCollector };
      record(foreign, 'x', 1000);
      assert.strictEqual(storage.collect(foreign, time), undefined);
      record(cumulativeCollector, 'a', 100);
      assert.strictEqual(collect(cumulativeCollector), 100);
      record(deltaCollector, 'b', 20);
      assert.strictEqual(collect(deltaCollector), 30);

      record(cumulativeCollector, 'a', 5);
      assert.strictEqual(collect(cumulativeCollector), 5);
      record(deltaCollector, 'a', 35);
      assert.strictEqual(collect(deltaCollector), 5);
    });

    describe('Delta Collector', () => {
      it('should collect and reset memos', async () => {
        const delegate = new ObservableCallbackDelegate();
        const observableRegistry = new ObservableRegistry();
        const metricStorage = new AsyncMetricStorage(
          defaultInstrumentDescriptor,
          new SumAggregator(true),
          createNoopAttributesProcessor(),
          [deltaCollector]
        );

        const observable = new ObservableInstrument(
          defaultInstrumentDescriptor,
          [metricStorage],
          observableRegistry
        );

        observableRegistry.addCallback(delegate.getCallback(), observable);

        delegate.setDelegate(observableResult => {
          observableResult.observe(1, { key: '1' });
          observableResult.observe(2, { key: '2' });
          observableResult.observe(3, { key: '3' });
        });
        {
          const collectionTime: HrTime = [0, 0];
          const metric = metricStorage.collect(
            deltaCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 3);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            1,
            collectionTime,
            collectionTime
          );
          assertDataPoint(
            metric.dataPoints[1],
            { key: '2' },
            2,
            collectionTime,
            collectionTime
          );
          assertDataPoint(
            metric.dataPoints[2],
            { key: '3' },
            3,
            collectionTime,
            collectionTime
          );
        }

        delegate.setDelegate(observableResult => {});
        // The attributes should not be memorized if no measurement was reported.
        {
          const collectionTime: HrTime = [1, 1];
          const metric = metricStorage.collect(
            deltaCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assert.equal(metric, undefined);
        }

        delegate.setDelegate(observableResult => {
          observableResult.observe(4, { key: '1' });
          observableResult.observe(5, { key: '2' });
          observableResult.observe(6, { key: '3' });
        });
        {
          const collectionTime: HrTime = [2, 2];
          const metric = metricStorage.collect(
            deltaCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 3);
          // All values were diffed. StartTime is being reset for gaps.
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            3,
            collectionTime,
            collectionTime
          );
          assertDataPoint(
            metric.dataPoints[1],
            { key: '2' },
            3,
            collectionTime,
            collectionTime
          );
          assertDataPoint(
            metric.dataPoints[2],
            { key: '3' },
            3,
            collectionTime,
            collectionTime
          );
        }
      });

      it('should detect resets for monotonic sum metrics', async () => {
        const delegate = new ObservableCallbackDelegate();
        const observableRegistry = new ObservableRegistry();
        const metricStorage = new AsyncMetricStorage(
          defaultInstrumentDescriptor,
          new SumAggregator(true),
          createNoopAttributesProcessor(),
          [deltaCollector]
        );

        const observable = new ObservableInstrument(
          defaultInstrumentDescriptor,
          [metricStorage],
          observableRegistry
        );

        observableRegistry.addCallback(delegate.getCallback(), observable);

        // Observe a metric
        delegate.setDelegate(observableResult => {
          observableResult.observe(100, { key: '1' });
        });
        let lastCollectionTime: HrTime;
        {
          const collectionTime: HrTime = [0, 0];
          const metric = metricStorage.collect(
            deltaCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            100,
            collectionTime,
            collectionTime
          );
          lastCollectionTime = collectionTime;
        }

        // Observe a drop on the metric
        delegate.setDelegate(observableResult => {
          observableResult.observe(1, { key: '1' });
        });
        // The result data should not be diff-ed to be a negative value
        {
          const collectionTime: HrTime = [1, 1];
          const metric = metricStorage.collect(
            deltaCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            1,
            lastCollectionTime,
            collectionTime
          );
          lastCollectionTime = collectionTime;
        }

        // Observe a new data point
        delegate.setDelegate(observableResult => {
          observableResult.observe(50, { key: '1' });
        });
        // The result data should now be a delta to the previous collection
        {
          const collectionTime: HrTime = [2, 2];
          const metric = metricStorage.collect(
            deltaCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            49,
            lastCollectionTime,
            collectionTime
          );
        }
      });

      it('should not detect resets and gaps for non-monotonic sum metrics', async () => {
        const delegate = new ObservableCallbackDelegate();
        const observableRegistry = new ObservableRegistry();
        const metricStorage = new AsyncMetricStorage(
          defaultInstrumentDescriptor,
          new SumAggregator(false),
          createNoopAttributesProcessor(),
          [deltaCollector]
        );

        const observable = new ObservableInstrument(
          defaultInstrumentDescriptor,
          [metricStorage],
          observableRegistry
        );

        observableRegistry.addCallback(delegate.getCallback(), observable);

        // Observe a metric
        delegate.setDelegate(observableResult => {
          observableResult.observe(100, { key: '1' });
        });
        let lastCollectionTime: HrTime;
        {
          const collectionTime: HrTime = [0, 0];
          const metric = metricStorage.collect(
            deltaCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            100,
            collectionTime,
            collectionTime
          );
          lastCollectionTime = collectionTime;
        }

        // Observe a drop on the metric
        delegate.setDelegate(observableResult => {
          observableResult.observe(1, { key: '1' });
        });
        // The result data should be a delta to the previous collection
        {
          const collectionTime: HrTime = [0, 0];
          const metric = metricStorage.collect(
            deltaCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            -99,
            lastCollectionTime,
            collectionTime
          );
          lastCollectionTime = collectionTime;
        }

        // Observe a new data point
        delegate.setDelegate(observableResult => {
          observableResult.observe(50, { key: '1' });
        });
        // The result data should be a delta to the previous collection
        {
          const collectionTime: HrTime = [2, 2];
          const metric = metricStorage.collect(
            deltaCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            49,
            lastCollectionTime,
            collectionTime
          );
        }
      });
    });

    describe('Cumulative Collector', () => {
      it('should collect cumulative metrics', async () => {
        const delegate = new ObservableCallbackDelegate();
        const observableRegistry = new ObservableRegistry();
        const metricStorage = new AsyncMetricStorage(
          defaultInstrumentDescriptor,
          new SumAggregator(true),
          createNoopAttributesProcessor(),
          [cumulativeCollector]
        );

        const observable = new ObservableInstrument(
          defaultInstrumentDescriptor,
          [metricStorage],
          observableRegistry
        );

        observableRegistry.addCallback(delegate.getCallback(), observable);

        delegate.setDelegate(observableResult => {
          observableResult.observe(1, { key: '1' });
          observableResult.observe(2, { key: '2' });
          observableResult.observe(3, { key: '3' });
        });
        let startTime: HrTime;
        {
          const collectionTime: HrTime = [0, 0];
          const metric = metricStorage.collect(
            cumulativeCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          startTime = collectionTime;
          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 3);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            1,
            startTime,
            collectionTime
          );
          assertDataPoint(
            metric.dataPoints[1],
            { key: '2' },
            2,
            startTime,
            collectionTime
          );
          assertDataPoint(
            metric.dataPoints[2],
            { key: '3' },
            3,
            startTime,
            collectionTime
          );
        }

        delegate.setDelegate(observableResult => {});
        // The attributes should be memorized even if no measurement was reported.
        {
          const collectionTime: HrTime = [1, 1];
          const metric = metricStorage.collect(
            cumulativeCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 3);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            1,
            startTime,
            collectionTime
          );
          assertDataPoint(
            metric.dataPoints[1],
            { key: '2' },
            2,
            startTime,
            collectionTime
          );
          assertDataPoint(
            metric.dataPoints[2],
            { key: '3' },
            3,
            startTime,
            collectionTime
          );
        }

        delegate.setDelegate(observableResult => {
          observableResult.observe(4, { key: '1' });
          observableResult.observe(5, { key: '2' });
          observableResult.observe(6, { key: '3' });
        });
        {
          const collectionTime: HrTime = [2, 2];
          const metric = metricStorage.collect(
            cumulativeCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 3);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            4,
            startTime,
            collectionTime
          );
          assertDataPoint(
            metric.dataPoints[1],
            { key: '2' },
            5,
            startTime,
            collectionTime
          );
          assertDataPoint(
            metric.dataPoints[2],
            { key: '3' },
            6,
            startTime,
            collectionTime
          );
        }
      });

      it('should collect monotonic metrics with resets and gaps', async () => {
        const delegate = new ObservableCallbackDelegate();
        const observableRegistry = new ObservableRegistry();
        const metricStorage = new AsyncMetricStorage(
          defaultInstrumentDescriptor,
          new SumAggregator(true),
          createNoopAttributesProcessor(),
          [cumulativeCollector]
        );

        const observable = new ObservableInstrument(
          defaultInstrumentDescriptor,
          [metricStorage],
          observableRegistry
        );

        observableRegistry.addCallback(delegate.getCallback(), observable);

        // Observe a metric
        delegate.setDelegate(observableResult => {
          observableResult.observe(100, { key: '1' });
        });
        let startTime: HrTime;
        {
          const collectionTime: HrTime = [0, 0];
          const metric = metricStorage.collect(
            cumulativeCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          startTime = collectionTime;
          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            100,
            startTime,
            collectionTime
          );
        }

        // Observe a drop on the metric
        delegate.setDelegate(observableResult => {
          observableResult.observe(1, { key: '1' });
        });
        // The result data should not be diff-ed to be a negative value
        {
          const collectionTime: HrTime = [1, 1];
          const metric = metricStorage.collect(
            cumulativeCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          // The startTime should be reset.
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            1,
            collectionTime,
            collectionTime
          );
          startTime = collectionTime;
        }

        // Observe a new data point
        delegate.setDelegate(observableResult => {
          observableResult.observe(50, { key: '1' });
        });
        // The result data should now be a delta to the previous collection
        {
          const collectionTime: HrTime = [2, 2];
          const metric = metricStorage.collect(
            cumulativeCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            50,
            startTime,
            collectionTime
          );
        }
      });

      it('should collect non-monotonic metrics with resets and gaps', async () => {
        const delegate = new ObservableCallbackDelegate();
        const observableRegistry = new ObservableRegistry();
        const metricStorage = new AsyncMetricStorage(
          defaultInstrumentDescriptor,
          new SumAggregator(false),
          createNoopAttributesProcessor(),
          [cumulativeCollector]
        );

        const observable = new ObservableInstrument(
          defaultInstrumentDescriptor,
          [metricStorage],
          observableRegistry
        );

        observableRegistry.addCallback(delegate.getCallback(), observable);

        // Observe a metric
        delegate.setDelegate(observableResult => {
          observableResult.observe(100, { key: '1' });
        });
        let startTime: HrTime;
        {
          const collectionTime: HrTime = [0, 0];
          const metric = metricStorage.collect(
            cumulativeCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          startTime = collectionTime;
          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            100,
            startTime,
            collectionTime
          );
        }

        // Observe a drop on the metric
        delegate.setDelegate(observableResult => {
          observableResult.observe(1, { key: '1' });
        });
        // The result data should be a delta to the previous collection
        {
          const collectionTime: HrTime = [1, 1];
          const metric = metricStorage.collect(
            cumulativeCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          // No reset on the value or the startTime
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            1,
            startTime,
            collectionTime
          );
        }

        // Observe a new data point
        delegate.setDelegate(observableResult => {
          observableResult.observe(50, { key: '1' });
        });
        // The result data should be a delta to the previous collection
        {
          const collectionTime: HrTime = [2, 2];
          const metric = metricStorage.collect(
            cumulativeCollector,
            collectionTime,
            await observableRegistry.observe()
          );

          assertMetricData(metric, DataPointType.SUM);
          assert.strictEqual(metric.dataPoints.length, 1);
          assertDataPoint(
            metric.dataPoints[0],
            { key: '1' },
            50,
            startTime,
            collectionTime
          );
        }
      });
    });
  });
});
