/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  Context,
  BatchObservableCallback,
  Attributes,
  ObservableCallback,
} from '@opentelemetry/api';
import { ValueType } from '@opentelemetry/api';
import type { InstrumentationScope } from '@opentelemetry/core';
import type { Resource } from '@opentelemetry/resources';
import {
  defaultResource,
  resourceFromAttributes,
} from '@opentelemetry/resources';
import * as assert from 'assert';
import type { InstrumentDescriptor } from '../src/InstrumentDescriptor';
import type {
  MetricData,
  DataPoint,
  ScopeMetrics,
} from '../src/export/MetricData';
import { InstrumentType, DataPointType } from '../src/export/MetricData';
import type { HrTime } from '@opentelemetry/api';
import type { Histogram } from '../src/aggregator/types';
import type { AggregationTemporality } from '../src/export/AggregationTemporality';

export type Measurement = {
  value: number;
  attributes: Attributes;
  context?: Context;
};

export const testResource: Resource = defaultResource().merge(
  resourceFromAttributes({ resourceKey: 'my-resource' })
);

export const defaultInstrumentDescriptor: InstrumentDescriptor = {
  name: 'default_metric',
  description: 'a simple instrument',
  type: InstrumentType.COUNTER,
  unit: '1',
  valueType: ValueType.DOUBLE,
  advice: {},
};

export const defaultInstrumentationScope: InstrumentationScope = {
  name: 'default',
  version: '1.0.0',
  schemaUrl: 'https://opentelemetry.io/schemas/1.7.0',
};

export const invalidNames = ['', 'a'.repeat(256), '1a', '-a', '.a', '_a'];
export const validNames = [
  'a',
  'a'.repeat(255),
  'a1',
  'a-1',
  'a.1',
  'a_1',
  'a/1',
];

export const commonValues: number[] = [1, -1, 1.0, Infinity, -Infinity, NaN];
export const commonAttributes: Attributes[] = [
  {},
  { 1: '1' },
  { a: '2' },
  new (class Foo {
    a = '1';
  })(),
];

export const sleep = (time: number) =>
  new Promise<void>(resolve => {
    return setTimeout(resolve, time);
  });

export function assertScopeMetrics(
  actual: unknown,
  instrumentationScope: Partial<InstrumentationScope>
): asserts actual is ScopeMetrics {
  const it = actual as ScopeMetrics;
  assertPartialDeepStrictEqual(it.scope, instrumentationScope);
  assert.ok(Array.isArray(it.metrics));
}

export function assertMetricData(
  actual: unknown,
  dataPointType?: DataPointType,
  metricDescriptor: Partial<InstrumentDescriptor> | null = defaultInstrumentDescriptor,
  aggregationTemporality?: AggregationTemporality
): asserts actual is MetricData {
  const it = actual as MetricData;
  if (metricDescriptor != null) {
    assertPartialDeepStrictEqual(it.descriptor, metricDescriptor);
  }
  if (dataPointType != null) {
    assert.strictEqual(it.dataPointType, dataPointType);
  } else {
    assert.ok(DataPointType[it.dataPointType] != null);
  }
  if (aggregationTemporality != null) {
    assert.strictEqual(aggregationTemporality, it.aggregationTemporality);
  }
  assert.ok(Array.isArray(it.dataPoints));
}

export function assertDataPoint(
  actual: unknown,
  attributes: Attributes,
  point: Histogram | number,
  startTime?: HrTime,
  endTime?: HrTime
): asserts actual is DataPoint<unknown> {
  const it = actual as DataPoint<unknown>;
  assert.deepStrictEqual(it.attributes, attributes);
  assert.deepStrictEqual(it.value, point);
  if (startTime) {
    assert.deepStrictEqual(
      it.startTime,
      startTime,
      'startTime should be equal'
    );
  } else {
    assert.ok(Array.isArray(it.startTime));
    assert.strictEqual(it.startTime.length, 2, 'startTime should be equal');
  }
  if (endTime) {
    assert.deepStrictEqual(it.endTime, endTime, 'endTime should be equal');
  } else {
    assert.ok(Array.isArray(it.endTime));
    assert.strictEqual(it.endTime.length, 2, 'endTime should be equal');
  }
}

export function assertMeasurementEqual(
  actual: unknown,
  expected: Measurement
): asserts actual is Measurement {
  // NOTE: Node.js v8 assert.strictEquals treat two NaN as different values.
  if (Number.isNaN(expected.value)) {
    assert.ok(Number.isNaN((actual as Measurement).value));
  } else {
    assert.strictEqual((actual as Measurement).value, expected.value);
  }
  assert.deepStrictEqual(
    (actual as Measurement).attributes,
    expected.attributes
  );
  assert.deepStrictEqual((actual as Measurement).context, expected.context);
}

export function assertPartialDeepStrictEqual<T>(
  actual: unknown,
  expected: T,
  message?: string
): asserts actual is T {
  assert.strictEqual(typeof actual, typeof expected, message);
  if (typeof expected !== 'object' && typeof expected !== 'function') {
    return;
  }
  const ownNames = Object.getOwnPropertyNames(expected);
  for (const ownName of ownNames) {
    assert.deepStrictEqual(
      (actual as any)[ownName],
      (expected as any)[ownName],
      `${ownName} not equals: ${message ?? '<no-message>'}`
    );
  }
}

export class ObservableCallbackDelegate {
  private _delegate?: ObservableCallback;
  setDelegate(delegate: ObservableCallback) {
    this._delegate = delegate;
  }

  getCallback(): ObservableCallback {
    return observableResult => {
      return this._delegate?.(observableResult);
    };
  }
}

export class BatchObservableCallbackDelegate {
  private _delegate?: BatchObservableCallback;
  setDelegate(delegate: BatchObservableCallback) {
    this._delegate = delegate;
  }

  getCallback(): BatchObservableCallback {
    return observableResult => {
      return this._delegate?.(observableResult);
    };
  }
}

/**
 * Whether `promise` has settled once the currently queued microtasks and
 * timers have run.
 */
export async function isSettledAfterTick(
  promise: Promise<unknown>
): Promise<boolean> {
  let settled = false;
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    }
  );
  await new Promise(resolve => setTimeout(resolve, 0));
  return settled;
}
