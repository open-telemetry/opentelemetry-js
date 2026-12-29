/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import {
  DropAggregator,
  LastValueAggregator,
  SumAggregator,
} from '../../src/aggregator';
import { DeltaMetricProcessor } from '../../src/state/DeltaMetricProcessor';
import { AttributeHashMap } from '../../src/state/HashMap';
import { commonAttributes, commonValues } from '../util';

describe('DeltaMetricProcessor', () => {
  describe('record', () => {
    it('no exceptions on record with DropAggregator', () => {
      const metricProcessor = new DeltaMetricProcessor(new DropAggregator());

      for (const value of commonValues) {
        for (const attributes of commonAttributes) {
          metricProcessor.record(value, attributes, 0);
        }
      }
    });

    it('no exceptions on record with no-drop aggregator', () => {
      const metricProcessor = new DeltaMetricProcessor(new SumAggregator(true));

      for (const value of commonValues) {
        for (const attributes of commonAttributes) {
          metricProcessor.record(value, attributes, 0);
        }
      }
    });
  });

  describe('batchCumulate', () => {
    it('no exceptions on batchCumulate with DropAggregator', () => {
      const metricProcessor = new DeltaMetricProcessor(new DropAggregator());

      const measurements = new AttributeHashMap<number>();
      for (const value of commonValues) {
        for (const attributes of commonAttributes) {
          measurements.set(attributes, value);
        }
      }
      metricProcessor.batchCumulate(measurements, [0, 0]);
    });

    it('no exceptions on record with no-drop aggregator', () => {
      const metricProcessor = new DeltaMetricProcessor(new SumAggregator(true));

      const measurements = new AttributeHashMap<number>();
      for (const value of commonValues) {
        for (const attributes of commonAttributes) {
          measurements.set(attributes, value);
        }
      }
      metricProcessor.batchCumulate(measurements, [0, 0]);
    });

    it('should compute the diff of accumulations', () => {
      const metricProcessor = new DeltaMetricProcessor(new SumAggregator(true));

      {
        const measurements = new AttributeHashMap<number>();
        measurements.set({}, 10);
        metricProcessor.batchCumulate(measurements, [0, 0]);
        const accumulations = metricProcessor.collect();
        const accumulation = accumulations.get({});
        assert.strictEqual(accumulation?.toPointValue(), 10);
      }

      {
        const measurements = new AttributeHashMap<number>();
        measurements.set({}, 21);
        metricProcessor.batchCumulate(measurements, [0, 0]);
        const accumulations = metricProcessor.collect();
        const accumulation = accumulations.get({});
        assert.strictEqual(accumulation?.toPointValue(), 11);
      }
    });

    it('should merge with active delta of accumulations', () => {
      const metricProcessor = new DeltaMetricProcessor(new SumAggregator(true));

      {
        const measurements = new AttributeHashMap<number>();
        measurements.set({}, 10);
        metricProcessor.batchCumulate(measurements, [0, 0]);
      }

      {
        const measurements = new AttributeHashMap<number>();
        measurements.set({}, 20);
        metricProcessor.batchCumulate(measurements, [1, 1]);
      }

      const accumulations = metricProcessor.collect();
      const accumulation = accumulations.get({});
      assert.strictEqual(accumulation?.toPointValue(), 20);
    });

    it('should respect the cardinality limit', () => {
      const cardinalityLimit = 2;
      const metricProcessor = new DeltaMetricProcessor(
        new SumAggregator(true),
        cardinalityLimit
      );

      {
        const measurements = new AttributeHashMap<number>();
        measurements.set({ attribute: '1' }, 10);
        measurements.set({ attribute: '2' }, 20);
        measurements.set({ attribute: '3' }, 30);
        metricProcessor.batchCumulate(measurements, [0, 0]);
      }

      const accumulations = metricProcessor.collect();
      assert.strictEqual(accumulations.size, 2);
      {
        const accumulation = accumulations.get({ attribute: '1' });
        assert.strictEqual(accumulation?.toPointValue(), 10);
      }
      {
        const overflowAccumulation = accumulations.get({
          'otel.metric.overflow': true,
        });
        assert.strictEqual(overflowAccumulation?.toPointValue(), 50);
      }
    });

    it('should diff the combined counter once across batches, even after a reset', () => {
      const processor = new DeltaMetricProcessor(new SumAggregator(true), 1);
      const overflow = { 'otel.metric.overflow': true };
      function collect(b: number, c: number, reverse = false) {
        const first = new AttributeHashMap<number>();
        first.set({ key: 'b' }, b);
        const second = new AttributeHashMap<number>();
        second.set({ key: 'c' }, c);
        processor.batchCumulate(reverse ? second : first, [0, 0]);
        processor.batchCumulate(reverse ? first : second, [0, 0]);
        const points = processor.collect();
        assert.strictEqual(points.size, 1);
        return points.get(overflow)?.toPointValue();
      }

      assert.strictEqual(collect(20, 30), 50);
      assert.strictEqual(collect(22, 35, true), 7);
      assert.strictEqual(collect(22, 35), 0);
      assert.strictEqual(collect(2, 3, true), 5);
      assert.strictEqual(processor.collect().size, 0);
    });

    it('should keep the last gauge observation in overflow', () => {
      const processor = new DeltaMetricProcessor(new LastValueAggregator(), 1);
      const measurements = new AttributeHashMap<number>();
      for (const value of [30, 35, 35, 3]) {
        measurements.set({ key: 'b' }, 20);
        measurements.set({ key: 'c' }, value);
        processor.batchCumulate(measurements, [0, 0]);
        const point = processor.collect().get({ 'otel.metric.overflow': true });
        assert.strictEqual(point?.toPointValue(), value);
      }
    });

    it('should diff overflow totals independently of observation order', () => {
      const processor = new DeltaMetricProcessor(new SumAggregator(false), 1);
      const measurements = new AttributeHashMap<number>();
      measurements.set({ key: 'a' }, 5);
      measurements.set({ key: 'b' }, -2);
      processor.batchCumulate(measurements, [0, 0]);
      const overflow = { 'otel.metric.overflow': true };
      assert.strictEqual(processor.collect().get(overflow)?.toPointValue(), 3);

      const reversed = new AttributeHashMap<number>();
      reversed.set({ key: 'b' }, -4);
      reversed.set({ key: 'a' }, 5);
      processor.batchCumulate(reversed, [1, 0]);
      assert.strictEqual(processor.collect().get(overflow)?.toPointValue(), -2);
    });
  });

  describe('collect', () => {
    it('should export', () => {
      const metricProcessor = new DeltaMetricProcessor(new SumAggregator(true));

      metricProcessor.record(1, { attribute: '1' }, 0);
      metricProcessor.record(2, { attribute: '1' }, 1000);
      metricProcessor.record(1, { attribute: '2' }, 2000);

      let accumulations = metricProcessor.collect();
      assert.strictEqual(accumulations.size, 2);
      {
        const accumulation = accumulations.get({ attribute: '1' });
        assert.strictEqual(accumulation?.toPointValue(), 3);
      }
      {
        const accumulation = accumulations.get({ attribute: '2' });
        assert.strictEqual(accumulation?.toPointValue(), 1);
      }

      /** the accumulations shall be reset. */
      accumulations = metricProcessor.collect();
      assert.strictEqual(accumulations.size, 0);
    });
  });
});
