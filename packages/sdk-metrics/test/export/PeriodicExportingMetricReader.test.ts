/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { PeriodicExportingMetricReader } from '../../src/export/PeriodicExportingMetricReader';
import { AggregationTemporality } from '../../src/export/AggregationTemporality';
import type {
  AggregationOption,
  CollectionResult,
  Histogram,
  MetricProducer,
  PushMetricExporter,
} from '../../src';
import {
  AggregationType,
  InMemoryMetricExporter,
  InstrumentType,
  MeterProvider,
} from '../../src';
import type {
  ResourceMetrics,
  ScopeMetrics,
} from '../../src/export/MetricData';
import { DataPointType } from '../../src/export/MetricData';
import * as assert from 'assert';
import * as sinon from 'sinon';
import { TimeoutError } from '../../src/utils';
import type { ExportResult } from '@opentelemetry/core';
import { ExportResultCode, setGlobalErrorHandler } from '@opentelemetry/core';
import { TestMetricProducer } from './TestMetricProducer';
import {
  assertAggregationSelector,
  assertAggregationTemporalitySelector,
} from './utils';
import {
  DEFAULT_AGGREGATION_SELECTOR,
  DEFAULT_AGGREGATION_TEMPORALITY_SELECTOR,
} from '../../src/export/AggregationSelector';
import { ValueType, diag } from '@opentelemetry/api';
import { testResource } from '../util';

const MAX_32_BIT_INT = 2 ** 31 - 1;

class TestMetricExporter implements PushMetricExporter {
  public exportTime = 0;
  public forceFlushTime = 0;
  public throwExport = false;
  public throwFlush = false;
  public rejectExport = false;
  public concurrentCalls = 0;
  public maxConcurrentCalls = 0;
  private _batches: ResourceMetrics[] = [];
  private _shutdown: boolean = false;

  export(
    metrics: ResourceMetrics,
    resultCallback: (result: ExportResult) => void
  ): void {
    this._batches.push(metrics);
    this.concurrentCalls++;
    this.maxConcurrentCalls = Math.max(
      this.maxConcurrentCalls,
      this.concurrentCalls
    );

    if (this.throwExport) {
      this.concurrentCalls--;
      throw new Error('Error during export');
    }
    setTimeout(() => {
      this.concurrentCalls--;
      if (this.rejectExport) {
        resultCallback({
          code: ExportResultCode.FAILED,
          error: new Error('some error'),
        });
      } else {
        resultCallback({ code: ExportResultCode.SUCCESS });
      }
    }, this.exportTime);
  }

  async shutdown(): Promise<void> {
    if (this._shutdown) return;
    this._shutdown = true;
  }

  async forceFlush(): Promise<void> {
    if (this.throwFlush) {
      throw new Error('Error during forceFlush');
    }

    await new Promise(resolve => setTimeout(resolve, this.forceFlushTime));
  }

  async waitForNumberOfExports(
    numberOfExports: number
  ): Promise<ResourceMetrics[]> {
    if (numberOfExports <= 0) {
      throw new Error('numberOfExports must be greater than or equal to 0');
    }

    while (this._batches.length < numberOfExports) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return this._batches.slice(0, numberOfExports);
  }

  getExports(): ResourceMetrics[] {
    return this._batches.slice(0);
  }
}

class TestDeltaMetricExporter extends TestMetricExporter {
  selectAggregationTemporality(
    _instrumentType: InstrumentType
  ): AggregationTemporality {
    return AggregationTemporality.DELTA;
  }
}

class TestDropMetricExporter extends TestMetricExporter {
  selectAggregation(_instrumentType: InstrumentType): AggregationOption {
    return { type: AggregationType.DROP };
  }
}

describe('PeriodicExportingMetricReader', () => {
  afterEach(() => {
    sinon.restore();
  });

  const waitForAsyncAttributesStub = sinon.stub().returns(
    new Promise<void>(resolve =>
      setTimeout(() => {
        resolve();
      }, 10)
    )
  );
  const scopeMetrics: ScopeMetrics[] = [
    {
      scope: {
        name: 'test',
      },
      metrics: [
        {
          dataPointType: DataPointType.GAUGE,
          dataPoints: [
            {
              // Sample hr time datapoints.
              startTime: [12345, 678901234],
              endTime: [12345, 678901234],
              attributes: {},
              value: 1,
            },
          ],
          descriptor: {
            name: '',
            description: '',
            unit: '',
            valueType: ValueType.INT,
          },
          aggregationTemporality: AggregationTemporality.CUMULATIVE,
        },
      ],
    },
  ];
  const resourceMetrics: ResourceMetrics = {
    resource: {
      attributes: {},
      merge: sinon.stub(),
      asyncAttributesPending: true, // ensure we try to await async attributes
      waitForAsyncAttributes: waitForAsyncAttributesStub, // resolve when awaited
      getRawAttributes: () => [],
    },
    scopeMetrics: scopeMetrics,
  };

  describe('timer', () => {
    it('unrefs the export interval so it does not keep Node.js alive', () => {
      const unref = sinon.spy();
      sinon
        .stub(globalThis, 'setInterval')
        .returns({ unref } as unknown as ReturnType<typeof setInterval>);
      const reader = new PeriodicExportingMetricReader({
        exporter: new TestDeltaMetricExporter(),
        exportIntervalMillis: 1000,
        exportTimeoutMillis: 500,
      });
      reader.setMetricProducer(new TestMetricProducer());
      assert.strictEqual(unref.callCount, 1);
    });
  });

  describe('constructor', () => {
    it('should construct PeriodicExportingMetricReader without exceptions', () => {
      const exporter = new TestDeltaMetricExporter();
      assert.doesNotThrow(
        () =>
          new PeriodicExportingMetricReader({
            exporter,
            exportIntervalMillis: 4000,
            exportTimeoutMillis: 3000,
          })
      );
    });

    it('should throw when interval less or equal to 0', () => {
      const exporter = new TestDeltaMetricExporter();
      assert.throws(
        () =>
          new PeriodicExportingMetricReader({
            exporter: exporter,
            exportIntervalMillis: 0,
            exportTimeoutMillis: 0,
          }),
        /exportIntervalMillis must be greater than 0/
      );
    });

    it('should throw when timeout less or equal to 0', () => {
      const exporter = new TestDeltaMetricExporter();
      assert.throws(
        () =>
          new PeriodicExportingMetricReader({
            exporter: exporter,
            exportIntervalMillis: 1,
            exportTimeoutMillis: 0,
          }),
        /exportTimeoutMillis must be greater than 0/
      );
    });

    it('should throw when maxExportBatchSize less or equal to 0', () => {
      const exporter = new TestDeltaMetricExporter();
      assert.throws(
        () =>
          new PeriodicExportingMetricReader({
            exporter: exporter,
            exportIntervalMillis: 1,
            exportTimeoutMillis: 1,
            maxExportBatchSize: 0,
          }),
        /maxExportBatchSize must be a positive integer/
      );

      assert.throws(
        () =>
          new PeriodicExportingMetricReader({
            exporter: exporter,
            exportIntervalMillis: 1,
            exportTimeoutMillis: 1,
            maxExportBatchSize: -1,
          }),
        /maxExportBatchSize must be a positive integer/
      );

      assert.throws(
        () =>
          new PeriodicExportingMetricReader({
            exporter: exporter,
            exportIntervalMillis: 1,
            exportTimeoutMillis: 1,
            maxExportBatchSize: 1.5,
          }),
        /maxExportBatchSize must be a positive integer/
      );
    });

    it('should throw when timeout less or equal to interval', () => {
      const exporter = new TestDeltaMetricExporter();
      assert.throws(
        () =>
          new PeriodicExportingMetricReader({
            exporter: exporter,
            exportIntervalMillis: 100,
            exportTimeoutMillis: 200,
          }),
        /exportIntervalMillis must be greater than or equal to exportTimeoutMillis/
      );
    });

    it('should clamp when timeout implicitly exceeds interval', () => {
      const exporter = new TestDeltaMetricExporter();

      const p1 = new PeriodicExportingMetricReader({
        exporter,
        // exportTimeoutMillis defaults to 30 seconds, which is greater than exportIntervalMillis.
        exportIntervalMillis: 100,
      }) as any;
      assert.strictEqual(p1._exportInterval, 100);
      assert.strictEqual(p1._exportTimeout, 100);

      const p2 = new PeriodicExportingMetricReader({
        exporter,
        // exportIntervalMillis defaults to 60 seconds, which is less than exportTimeoutMillis.
        exportTimeoutMillis: 90_000,
      }) as any;
      assert.strictEqual(p2._exportInterval, 60_000);
      assert.strictEqual(p2._exportTimeout, 60_000);
    });

    it('should not start exporting', async () => {
      const exporter = new TestDeltaMetricExporter();
      const exporterMock = sinon.mock(exporter);
      exporterMock.expects('export').never();

      new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: 1,
        exportTimeoutMillis: 1,
      });
      await new Promise(resolve => setTimeout(resolve, 50));

      exporterMock.verify();
    });
  });

  describe('cardinalityLimits', () => {
    const instrumentTypes = [
      { instrument: InstrumentType.COUNTER, name: 'counter' },
      { instrument: InstrumentType.GAUGE, name: 'gauge' },
      { instrument: InstrumentType.HISTOGRAM, name: 'histogram' },
      { instrument: InstrumentType.UP_DOWN_COUNTER, name: 'upDownCounter' },
      {
        instrument: InstrumentType.OBSERVABLE_COUNTER,
        name: 'observableCounter',
      },
      { instrument: InstrumentType.OBSERVABLE_GAUGE, name: 'observableGauge' },
      {
        instrument: InstrumentType.OBSERVABLE_UP_DOWN_COUNTER,
        name: 'observableUpDownCounter',
      },
    ] as const;

    it('should use default cardinality limit value if not specified', () => {
      const exporter = new TestDeltaMetricExporter();

      const p = new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: 1,
        exportTimeoutMillis: 1,
      });

      assert.strictEqual(
        p.selectCardinalityLimit(InstrumentType.COUNTER),
        2000
      );
    });

    instrumentTypes.forEach(({ instrument, name }) => {
      it('should use the provided cardinality limit for ' + name, () => {
        const exporter = new TestDeltaMetricExporter();

        const p = new PeriodicExportingMetricReader({
          exporter,
          exportIntervalMillis: 1,
          exportTimeoutMillis: 1,
          cardinalityLimits: {
            [name]: 5000,
          },
        });
        assert.strictEqual(p.selectCardinalityLimit(instrument), 5000);
      });
    });

    it('should use the provided default cardinality limit when no specific limit is provided', () => {
      const exporter = new TestDeltaMetricExporter();

      const defaultLimit = 1;

      const instrumentTypesValues = [
        InstrumentType.COUNTER,
        InstrumentType.GAUGE,
        InstrumentType.HISTOGRAM,
        InstrumentType.UP_DOWN_COUNTER,
        InstrumentType.OBSERVABLE_COUNTER,
        InstrumentType.OBSERVABLE_GAUGE,
        InstrumentType.OBSERVABLE_UP_DOWN_COUNTER,
      ];

      const p = new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: 1,
        exportTimeoutMillis: 1,
        cardinalityLimits: { default: defaultLimit },
      });

      instrumentTypesValues.forEach(instrument => {
        assert.strictEqual(p.selectCardinalityLimit(instrument), defaultLimit);
      });
    });

    it('should use the provided values for a given instrument type, or fallback to the default value otherwise', () => {
      const exporter = new TestDeltaMetricExporter();

      const p = new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: 1,
        exportTimeoutMillis: 1,
        cardinalityLimits: {
          counter: 1000,
          histogram: 3000,
          observableCounter: 4000,
        },
      });

      assert.strictEqual(
        p.selectCardinalityLimit(InstrumentType.COUNTER),
        1000
      );
      assert.strictEqual(
        p.selectCardinalityLimit(InstrumentType.HISTOGRAM),
        3000
      );
      assert.strictEqual(
        p.selectCardinalityLimit(InstrumentType.OBSERVABLE_COUNTER),
        4000
      );
      assert.strictEqual(p.selectCardinalityLimit(InstrumentType.GAUGE), 2000);
      assert.strictEqual(
        p.selectCardinalityLimit(InstrumentType.UP_DOWN_COUNTER),
        2000
      );
      assert.strictEqual(
        p.selectCardinalityLimit(InstrumentType.OBSERVABLE_GAUGE),
        2000
      );
      assert.strictEqual(
        p.selectCardinalityLimit(InstrumentType.OBSERVABLE_UP_DOWN_COUNTER),
        2000
      );
    });

    it("should fallback to the default value if the specified cardinality selector doesn't exists", () => {
      const exporter = new TestDeltaMetricExporter();
      const defaultLimit = 1;

      const p = new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: 1,
        exportTimeoutMillis: 1,
        cardinalityLimits: { default: defaultLimit },
      });

      assert.strictEqual(
        p.selectCardinalityLimit('' as InstrumentType),
        defaultLimit
      );
    });
  });

  describe('setMetricProducer', () => {
    it('should start exporting periodically', async () => {
      const exporter = new TestMetricExporter();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: 30,
        exportTimeoutMillis: 20,
      });

      reader.setMetricProducer(
        new TestMetricProducer({ resourceMetrics: resourceMetrics, errors: [] })
      );
      const result = await exporter.waitForNumberOfExports(2);

      assert.deepStrictEqual(result, [resourceMetrics, resourceMetrics]);
      await reader.shutdown();
    });
  });

  it('should not export without populated scope metrics', async () => {
    const exporter = new TestMetricExporter();
    const reader = new PeriodicExportingMetricReader({
      exporter: exporter,
      exportIntervalMillis: 30,
      exportTimeoutMillis: 20,
    });

    reader.setMetricProducer(new TestMetricProducer());
    const result = await exporter.forceFlush();

    assert.deepStrictEqual(result, undefined);
    await reader.shutdown();
  });

  describe('periodic export', () => {
    it('should keep running on export errors', async () => {
      const exporter = new TestMetricExporter();
      exporter.throwExport = true;
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: 30,
        exportTimeoutMillis: 20,
      });

      reader.setMetricProducer(
        new TestMetricProducer({ resourceMetrics: resourceMetrics, errors: [] })
      );

      const result = await exporter.waitForNumberOfExports(2);
      assert.deepStrictEqual(result, [resourceMetrics, resourceMetrics]);

      exporter.throwExport = false;
      await reader.shutdown();
    });

    it('should keep running on export failure', async () => {
      const exporter = new TestMetricExporter();
      exporter.rejectExport = true;
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: 30,
        exportTimeoutMillis: 20,
      });

      reader.setMetricProducer(
        new TestMetricProducer({ resourceMetrics: resourceMetrics, errors: [] })
      );

      const result = await exporter.waitForNumberOfExports(2);
      assert.deepStrictEqual(result, [resourceMetrics, resourceMetrics]);

      exporter.rejectExport = false;
      await reader.shutdown();
    });

    it('should keep exporting on export timeouts', async () => {
      const exporter = new TestMetricExporter();
      // set time longer than timeout.
      exporter.exportTime = 40;
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: 30,
        exportTimeoutMillis: 20,
      });

      reader.setMetricProducer(
        new TestMetricProducer({ resourceMetrics: resourceMetrics, errors: [] })
      );

      const result = await exporter.waitForNumberOfExports(2);
      assert.deepStrictEqual(result, [resourceMetrics, resourceMetrics]);

      exporter.throwExport = false;
      await reader.shutdown();
    });

    it('should initiate collect after ongoing export finishes', async () => {
      const exporter = new TestMetricExporter();
      exporter.exportTime = 100; // Make it slow
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });

      reader.setMetricProducer(
        new TestMetricProducer({ resourceMetrics: resourceMetrics, errors: [] })
      );

      const collectSpy = sinon.spy(reader, 'collect');

      // Trigger first export
      const firstFlush = reader.forceFlush();

      // Wait a bit to ensure the first call has passed the `this.collect` call
      // and is now in the export phase.
      await new Promise(resolve => setTimeout(resolve, 10));

      // Trigger second export
      await reader.forceFlush();

      // The second forceFlush should have run a new collection after waiting.
      assert.strictEqual(collectSpy.callCount, 2);

      // Wait for the first export to complete to clean up
      await firstFlush;
      await reader.shutdown();
    });

    it('should initiate collect after previous ongoing collect finishes', async () => {
      const exporter = new TestMetricExporter();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });

      reader.setMetricProducer(
        new TestMetricProducer({ resourceMetrics: resourceMetrics, errors: [] })
      );

      // Stub collect to be slow
      const collectStub = sinon.stub(reader, 'collect').callsFake(async () => {
        await new Promise(resolve => setTimeout(resolve, 100));
        return { resourceMetrics, errors: [] };
      });

      // Trigger first export (which calls collect)
      const firstFlush = reader.forceFlush();

      // Wait a bit to ensure the first call has entered `collect`
      await new Promise(resolve => setTimeout(resolve, 10));

      // Trigger second export
      // first forceFlush is still in collect phase
      await reader.forceFlush();

      // The second forceFlush should have run a new collection after waiting.
      assert.strictEqual(collectStub.callCount, 2);

      // Wait for the first export to complete to clean up
      await firstFlush;
      await reader.shutdown();
    });

    it('should await ongoing export before executing forceFlush on exporter', async () => {
      const events: string[] = [];
      const exporter = new TestMetricExporter();
      exporter.export = (metrics, callback) => {
        events.push('export start');
        setTimeout(() => {
          events.push('export end');
          callback({ code: ExportResultCode.SUCCESS });
        }, 50);
      };
      exporter.forceFlush = async () => {
        events.push('forceFlush start');
      };

      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 100,
      });

      reader.setMetricProducer(
        new TestMetricProducer({ resourceMetrics: resourceMetrics, errors: [] })
      );

      // Start first flush
      const p1 = reader.forceFlush();
      await new Promise(resolve => setTimeout(resolve, 10));

      // Start second flush while first export is ongoing
      const p2 = reader.forceFlush();

      await Promise.all([p1, p2]);

      // Both forceFlush starts should happen AFTER the export end
      assert.deepStrictEqual(events, [
        'export start',
        'export end',
        'forceFlush start',
        'export start',
        'export end',
        'forceFlush start',
      ]);

      await reader.shutdown();
    });

    // This test simulates three overlapping calls to forceFlush (p1, p2, and p3)
    // to ensure that p3 piggybacks on the fresh export started by p2,
    // rather than starting a third one.
    it('should reuse concurrent fresh export if started while waiting', async () => {
      const clock = sinon.useFakeTimers();
      const events: string[] = [];
      const exporter = new TestMetricExporter();
      exporter.export = (metrics, callback) => {
        events.push('export start');
        setTimeout(() => {
          events.push('export end');
          callback({ code: ExportResultCode.SUCCESS });
        }, 50);
      };
      exporter.forceFlush = async () => {
        events.push('forceFlush start');
      };

      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 100,
      });

      reader.setMetricProducer(
        new TestMetricProducer({
          resourceMetrics: { resource: testResource, scopeMetrics },
          errors: [],
        })
      );

      // Start p1 (export 1)
      const p1 = reader.forceFlush();
      await clock.tickAsync(10);
      assert.deepStrictEqual(events, ['export start']);

      // Start p2 (will wait for p1, then start export 2)
      const p2 = reader.forceFlush();
      await clock.tickAsync(10);

      // Start p3 (will wait for p1, and should then wait for p2's export instead of starting export 3)
      const p3 = reader.forceFlush();

      await clock.tickAsync(30);
      assert.deepStrictEqual(events, [
        'export start',
        'export end',
        'forceFlush start',
        'export start',
      ]);

      await clock.tickAsync(50);
      await Promise.all([p1, p2, p3]);

      assert.deepStrictEqual(events, [
        'export start',
        'export end',
        'forceFlush start',
        'export start',
        'export end',
        'forceFlush start',
        'forceFlush start',
      ]);

      const shutdown = reader.shutdown();
      await clock.tickAsync(50);
      await shutdown;
    });
  });

  describe('forceFlush', () => {
    afterEach(() => {
      sinon.restore();
    });

    it('should collect and forceFlush exporter', async () => {
      const exporter = new TestMetricExporter();
      const exporterMock = sinon.mock(exporter);
      exporterMock.expects('forceFlush').calledOnceWithExactly();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });

      reader.setMetricProducer(
        new TestMetricProducer({ resourceMetrics: resourceMetrics, errors: [] })
      );
      await reader.forceFlush();
      exporterMock.verify();

      const exports = exporter.getExports();
      assert.strictEqual(exports.length, 1);

      await reader.shutdown();
    });

    it('should complete actions before promise resolves when async resource attributes are pending', async () => {
      // arrange
      const waitForAsyncAttributesStub = sinon.stub().returns(
        new Promise<void>(resolve =>
          setTimeout(() => {
            resolve();
          }, 10)
        )
      );
      const resourceMetrics: ResourceMetrics = {
        resource: {
          attributes: {},
          merge: sinon.stub(),
          asyncAttributesPending: true, // ensure we try to await async attributes
          waitForAsyncAttributes: waitForAsyncAttributesStub, // resolve when awaited
          getRawAttributes: () => [],
        },
        scopeMetrics: scopeMetrics,
      };

      const mockCollectionResult: CollectionResult = {
        errors: [],
        resourceMetrics,
      };
      const producerStubs: MetricProducer = {
        collect: sinon.stub().resolves(mockCollectionResult),
      };

      const exporter = new TestMetricExporter();

      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });

      reader.setMetricProducer(producerStubs);

      // act
      await reader.forceFlush();

      // assert
      sinon.assert.calledOnce(waitForAsyncAttributesStub);
      assert.strictEqual(
        exporter.getExports().length,
        1,
        'Expected exactly 1 export to happen when awaiting forceFlush'
      );
    });

    it('should call global error handler when resolving async attributes fails', async () => {
      // arrange
      const expectedError = new Error('resolving async attributes failed');
      const waitForAsyncAttributesStub = sinon.stub().rejects(expectedError);

      const resourceMetrics: ResourceMetrics = {
        resource: {
          attributes: {},
          merge: sinon.stub(),
          asyncAttributesPending: true, // ensure we try to await async attributes
          waitForAsyncAttributes: waitForAsyncAttributesStub, // reject when awaited
          getRawAttributes: () => [],
        },
        scopeMetrics: [],
      };

      const mockCollectionResult: CollectionResult = {
        errors: [],
        resourceMetrics,
      };
      const producerStubs: MetricProducer = {
        collect: sinon.stub().resolves(mockCollectionResult),
      };

      const exporter = new TestMetricExporter();

      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });

      reader.setMetricProducer(producerStubs);
      const errorHandlerStub = sinon.stub();
      setGlobalErrorHandler(errorHandlerStub);

      // act
      await reader.forceFlush();

      // assert
      sinon.assert.calledOnce(waitForAsyncAttributesStub);
      sinon.assert.calledOnceWithExactly(errorHandlerStub, expectedError);
    });

    it('should throw TimeoutError when forceFlush takes too long', async () => {
      const exporter = new TestMetricExporter();
      exporter.forceFlushTime = 60;

      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });

      reader.setMetricProducer(new TestMetricProducer());
      await assert.rejects(
        () => reader.forceFlush({ timeoutMillis: 20 }),
        TimeoutError
      );
      await reader.shutdown();
    });

    it('should throw when exporter throws', async () => {
      const exporter = new TestMetricExporter();
      exporter.throwFlush = true;
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });
      reader.setMetricProducer(new TestMetricProducer());

      await assert.rejects(
        () => reader.forceFlush(),
        /Error during forceFlush/
      );
    });

    it('should not forceFlush exporter after shutdown', async () => {
      const exporter = new TestMetricExporter();
      const exporterMock = sinon.mock(exporter);
      // expect once on shutdown.
      exporterMock.expects('forceFlush').once();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });

      reader.setMetricProducer(new TestMetricProducer());
      await reader.shutdown();
      await reader.forceFlush();

      exporterMock.verify();
    });
  });

  describe('selectAggregationTemporality', () => {
    it('should default to Cumulative with no exporter preference', () => {
      // Adding exporter without preference.
      const exporter = new TestMetricExporter();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
      });

      assertAggregationTemporalitySelector(
        reader,
        DEFAULT_AGGREGATION_TEMPORALITY_SELECTOR
      );
      reader.shutdown();
    });

    it('should default to exporter preference', () => {
      // Adding exporter with DELTA preference.
      const exporter = new TestDeltaMetricExporter();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
      });

      assertAggregationTemporalitySelector(
        reader,
        exporter.selectAggregationTemporality
      );
      reader.shutdown();
    });
  });

  describe('selectAggregation', () => {
    it('should use default aggregation with no exporter preference', () => {
      // Adding exporter without preference.
      const exporter = new TestMetricExporter();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
      });

      // check if the default selector is used.
      assertAggregationSelector(reader, DEFAULT_AGGREGATION_SELECTOR);
      reader.shutdown();
    });

    it('should default to exporter preference', () => {
      // Adding exporter with Drop Aggregation preference.
      const exporter = new TestDropMetricExporter();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
      });

      // check if the exporter's selector is used.
      assertAggregationSelector(reader, exporter.selectAggregation);
      reader.shutdown();
    });
  });

  describe('shutdown', () => {
    afterEach(() => {
      sinon.restore();
    });

    it('should forceFlush', async () => {
      const exporter = new TestMetricExporter();
      const exporterMock = sinon.mock(exporter);
      exporterMock.expects('forceFlush').calledOnceWithExactly();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });

      reader.setMetricProducer(new TestMetricProducer());
      await reader.shutdown();
      exporterMock.verify();
    });

    it('should throw TimeoutError when forceFlush takes too long', async () => {
      const exporter = new TestMetricExporter();
      exporter.forceFlushTime = 1000;

      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });

      reader.setMetricProducer(new TestMetricProducer());
      await assert.rejects(
        () => reader.shutdown({ timeoutMillis: 20 }),
        TimeoutError
      );
    });

    it('called twice should call export shutdown only once', async () => {
      const exporter = new TestMetricExporter();
      const exporterMock = sinon.mock(exporter);
      exporterMock.expects('shutdown').calledOnceWithExactly();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });

      reader.setMetricProducer(new TestMetricProducer());

      // call twice, the exporter's shutdown must only be called once.
      await reader.shutdown();
      await reader.shutdown();

      exporterMock.verify();
    });

    it('should throw on non-initialized instance.', async () => {
      const exporter = new TestMetricExporter();
      exporter.throwFlush = true;
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 80,
      });

      await assert.rejects(() => reader.shutdown(), /Error during forceFlush/);
    });

    it('should collect and export pending metrics before shutting down the exporter', async () => {
      const events: string[] = [];
      const exporter = new InMemoryMetricExporter(
        AggregationTemporality.CUMULATIVE
      );
      const origExport = exporter.export.bind(exporter);
      sinon.stub(exporter, 'export').callsFake((metrics, cb) => {
        events.push('export');
        origExport(metrics, cb);
      });
      const origForceFlush = exporter.forceFlush.bind(exporter);
      sinon.stub(exporter, 'forceFlush').callsFake(() => {
        events.push('forceFlush');
        return origForceFlush();
      });
      const origShutdown = exporter.shutdown.bind(exporter);
      sinon.stub(exporter, 'shutdown').callsFake(() => {
        events.push('shutdown');
        return origShutdown();
      });

      const reader = new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 1000,
      });
      const meterProvider = new MeterProvider({
        readers: [reader],
      });

      const counter = meterProvider
        .getMeter('test-meter')
        .createCounter('pending_counter');
      counter.add(42, { env: 'prod' });

      // No scheduled export should have fired yet.
      assert.strictEqual(exporter.getMetrics().length, 0);

      await meterProvider.shutdown();

      // Pending metrics must be exported BEFORE exporter.shutdown().
      assert.deepStrictEqual(events, ['export', 'forceFlush', 'shutdown']);
      const exported = exporter.getMetrics();
      assert.strictEqual(exported.length, 1);
      assert.strictEqual(exported[0].scopeMetrics.length, 1);
      assert.strictEqual(
        exported[0].scopeMetrics[0].metrics[0].descriptor.name,
        'pending_counter'
      );
      assert.strictEqual(
        exported[0].scopeMetrics[0].metrics[0].dataPoints[0].value,
        42
      );
      assert.deepStrictEqual(
        exported[0].scopeMetrics[0].metrics[0].dataPoints[0].attributes,
        { env: 'prod' }
      );

      // Public collect() must remain unusable after shutdown.
      await assert.rejects(() => reader.collect(), /MetricReader is shutdown/);
    });

    it('should export pending metrics once across concurrent shutdown calls with independent timeouts', async () => {
      let releaseExport!: () => void;
      const exportGate = new Promise<void>(resolve => {
        releaseExport = resolve;
      });
      let exportStarted!: () => void;
      const exportStartedPromise = new Promise<void>(resolve => {
        exportStarted = resolve;
      });

      const events: string[] = [];
      const exportedBatches: ResourceMetrics[] = [];
      const exporter: PushMetricExporter = {
        export(metrics, resultCallback) {
          events.push('export');
          exportedBatches.push(metrics);
          exportStarted();
          void exportGate.then(() => {
            resultCallback({ code: ExportResultCode.SUCCESS });
          });
        },
        async forceFlush() {
          events.push('forceFlush');
        },
        async shutdown() {
          events.push('shutdown');
        },
      };

      const reader = new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 1000,
      });
      const meterProvider = new MeterProvider({
        readers: [reader],
      });

      meterProvider.getMeter('test-meter').createCounter('c').add(15);

      const s1 = reader.shutdown({ timeoutMillis: 20 });
      const s2 = reader.shutdown();

      await exportStartedPromise;
      // Public collect must already reject while shutdown export is in progress.
      await assert.rejects(() => reader.collect(), /MetricReader is shutdown/);

      // Caller 1 times out independently without reopening the reader.
      await assert.rejects(s1, TimeoutError);
      await assert.rejects(() => reader.collect(), /MetricReader is shutdown/);

      // Unblock export so Caller 2 completes.
      releaseExport();
      await s2;

      assert.deepStrictEqual(events, ['export', 'forceFlush', 'shutdown']);
      assert.strictEqual(exportedBatches.length, 1);
      assert.strictEqual(
        exportedBatches[0].scopeMetrics[0].metrics[0].dataPoints[0].value,
        15
      );
      await assert.rejects(() => reader.collect(), /MetricReader is shutdown/);
    });

    it('should await ongoing export and export newly recorded pending metrics sequentially on shutdown', async () => {
      const errorHandlerStub = sinon.stub();
      setGlobalErrorHandler(errorHandlerStub);

      try {
        let releaseFirstExport!: () => void;
        const firstExportGate = new Promise<void>(resolve => {
          releaseFirstExport = resolve;
        });
        let firstExportStarted!: () => void;
        const firstExportStartedPromise = new Promise<void>(resolve => {
          firstExportStarted = resolve;
        });

        let concurrentCalls = 0;
        let maxConcurrentCalls = 0;
        const events: string[] = [];
        const exportedBatches: ResourceMetrics[] = [];

        const exporter: PushMetricExporter = {
          selectAggregationTemporality: () => AggregationTemporality.DELTA,
          export(metrics, resultCallback) {
            concurrentCalls++;
            maxConcurrentCalls = Math.max(maxConcurrentCalls, concurrentCalls);
            events.push(`export-${exportedBatches.length + 1}`);
            exportedBatches.push(metrics);

            if (exportedBatches.length === 1) {
              firstExportStarted();
              void firstExportGate.then(() => {
                concurrentCalls--;
                resultCallback({ code: ExportResultCode.SUCCESS });
              });
            } else {
              concurrentCalls--;
              queueMicrotask(() =>
                resultCallback({ code: ExportResultCode.SUCCESS })
              );
            }
          },
          async forceFlush() {
            events.push('forceFlush');
          },
          async shutdown() {
            events.push('shutdown');
          },
        };

        const reader = new PeriodicExportingMetricReader({
          exporter,
          exportIntervalMillis: MAX_32_BIT_INT,
          exportTimeoutMillis: 1000,
        });
        const meterProvider = new MeterProvider({
          readers: [reader],
        });
        const counter = meterProvider
          .getMeter('test-meter')
          .createCounter('delta_counter');

        counter.add(10);
        const flushPromise = reader.forceFlush();
        await firstExportStartedPromise;

        // Record a new measurement while the first export is still active.
        counter.add(25);
        // Also start a queued pre-shutdown forceFlush before initiating shutdown
        // to verify shutdown still exports pending metrics afterward.
        const queuedFlushPromise = reader.forceFlush();

        const shutdownPromise = meterProvider.shutdown();

        // Public collect must reject immediately once shutdown starts.
        await assert.rejects(
          () => reader.collect(),
          /MetricReader is shutdown/
        );

        // Unblock first export; both flushes and shutdown should settle cleanly.
        releaseFirstExport();
        await Promise.all([flushPromise, queuedFlushPromise, shutdownPromise]);

        sinon.assert.notCalled(errorHandlerStub);
        assert.strictEqual(maxConcurrentCalls, 1);
        assert.strictEqual(exportedBatches.length, 2);
        assert.strictEqual(
          exportedBatches[0].scopeMetrics[0].metrics[0].dataPoints[0].value,
          10
        );
        assert.strictEqual(
          exportedBatches[1].scopeMetrics[0].metrics[0].dataPoints[0].value,
          25
        );
        assert.strictEqual(events[0], 'export-1');
        assert.strictEqual(events[events.length - 1], 'shutdown');
        assert.ok(events.indexOf('export-2') < events.indexOf('shutdown'));
      } finally {
        setGlobalErrorHandler(() => {});
      }
    });

    it('should still shut down exporter and export pending metrics when exporter.forceFlush rejects', async () => {
      const events: string[] = [];
      const exportedBatches: ResourceMetrics[] = [];
      const flushError = new Error('exporter forceFlush failed');
      let shutdownCalls = 0;

      const exporter: PushMetricExporter = {
        export(metrics, resultCallback) {
          events.push('export');
          exportedBatches.push(metrics);
          resultCallback({ code: ExportResultCode.SUCCESS });
        },
        async forceFlush() {
          events.push('forceFlush');
          throw flushError;
        },
        async shutdown() {
          shutdownCalls++;
          events.push('shutdown');
        },
      };

      const reader = new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 1000,
      });
      const meterProvider = new MeterProvider({
        readers: [reader],
      });
      meterProvider
        .getMeter('test-meter')
        .createCounter('pending_on_flush_fail')
        .add(9, { stage: 'flush-fail' });

      await assert.rejects(
        () => reader.shutdown(),
        err => err === flushError
      );
      assert.strictEqual(shutdownCalls, 1);
      assert.deepStrictEqual(events, ['export', 'forceFlush', 'shutdown']);
      assert.strictEqual(exportedBatches.length, 1);
      assert.strictEqual(
        exportedBatches[0].scopeMetrics[0].metrics[0].descriptor.name,
        'pending_on_flush_fail'
      );
      assert.strictEqual(
        exportedBatches[0].scopeMetrics[0].metrics[0].dataPoints[0].value,
        9
      );
      assert.deepStrictEqual(
        exportedBatches[0].scopeMetrics[0].metrics[0].dataPoints[0].attributes,
        { stage: 'flush-fail' }
      );

      // Subsequent shutdown call returns the cached rejection without re-calling exporter.shutdown.
      await assert.rejects(
        () => reader.shutdown(),
        err => err === flushError
      );
      assert.strictEqual(shutdownCalls, 1);

      // Public collect() and forceFlush() must remain unusable after shutdown begins.
      await assert.rejects(() => reader.collect(), /MetricReader is shutdown/);
      await reader.forceFlush();
      assert.deepStrictEqual(events, ['export', 'forceFlush', 'shutdown']);
    });

    it('should propagate exporter.shutdown rejection and keep reader closed on repeated shutdown', async () => {
      const shutdownError = new Error('exporter shutdown failed');
      let shutdownCalls = 0;

      const exporter: PushMetricExporter = {
        export(_metrics, resultCallback) {
          resultCallback({ code: ExportResultCode.SUCCESS });
        },
        async forceFlush() {},
        async shutdown() {
          shutdownCalls++;
          throw shutdownError;
        },
      };

      const reader = new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 1000,
      });
      reader.setMetricProducer(new TestMetricProducer());

      await assert.rejects(
        () => reader.shutdown(),
        err => err === shutdownError
      );
      await assert.rejects(
        () => reader.shutdown(),
        err => err === shutdownError
      );
      assert.strictEqual(shutdownCalls, 1);
      await assert.rejects(() => reader.collect(), /MetricReader is shutdown/);
    });

    it('should reject with forceFlush error and report shutdown error to globalErrorHandler when both reject', async () => {
      const errorHandlerStub = sinon.stub();
      setGlobalErrorHandler(errorHandlerStub);

      try {
        const events: string[] = [];
        const flushError = new Error('forceFlush boom');
        const shutdownError = new Error('shutdown boom');
        let shutdownCalls = 0;

        const exporter: PushMetricExporter = {
          export(_metrics, resultCallback) {
            events.push('export');
            resultCallback({ code: ExportResultCode.SUCCESS });
          },
          async forceFlush() {
            events.push('forceFlush');
            throw flushError;
          },
          async shutdown() {
            shutdownCalls++;
            events.push('shutdown');
            throw shutdownError;
          },
        };

        const reader = new PeriodicExportingMetricReader({
          exporter,
          exportIntervalMillis: MAX_32_BIT_INT,
          exportTimeoutMillis: 1000,
        });
        const meterProvider = new MeterProvider({
          readers: [reader],
        });
        meterProvider.getMeter('test-meter').createCounter('both_fail').add(3);

        await assert.rejects(
          () => reader.shutdown(),
          err => err === flushError
        );
        assert.strictEqual(shutdownCalls, 1);
        assert.deepStrictEqual(events, ['export', 'forceFlush', 'shutdown']);
        sinon.assert.calledOnceWithExactly(errorHandlerStub, shutdownError);

        // Cached rejection returned on subsequent shutdown without re-invoking exporter.shutdown.
        await assert.rejects(
          () => reader.shutdown(),
          err => err === flushError
        );
        assert.strictEqual(shutdownCalls, 1);
      } finally {
        setGlobalErrorHandler(() => {});
      }
    });

    it('should not emit spurious shutdown error or call exporter after shutdown for queued forceFlush', async () => {
      const errorHandlerStub = sinon.stub();
      setGlobalErrorHandler(errorHandlerStub);

      try {
        let releaseFirstExport!: () => void;
        const firstExportGate = new Promise<void>(resolve => {
          releaseFirstExport = resolve;
        });
        let firstExportStarted!: () => void;
        const firstExportStartedPromise = new Promise<void>(resolve => {
          firstExportStarted = resolve;
        });

        let concurrentExports = 0;
        let maxConcurrentExports = 0;
        let exporterShutdownCompleted = false;
        const postShutdownExporterCalls: string[] = [];
        const events: string[] = [];
        const exportedBatches: ResourceMetrics[] = [];

        const exporter: PushMetricExporter = {
          selectAggregationTemporality: () => AggregationTemporality.DELTA,
          export(metrics, resultCallback) {
            if (exporterShutdownCompleted) {
              postShutdownExporterCalls.push('export');
            }
            concurrentExports++;
            maxConcurrentExports = Math.max(
              maxConcurrentExports,
              concurrentExports
            );
            events.push(`export-${exportedBatches.length + 1}`);
            exportedBatches.push(metrics);

            if (exportedBatches.length === 1) {
              firstExportStarted();
              void firstExportGate.then(() => {
                concurrentExports--;
                resultCallback({ code: ExportResultCode.SUCCESS });
              });
            } else {
              concurrentExports--;
              queueMicrotask(() =>
                resultCallback({ code: ExportResultCode.SUCCESS })
              );
            }
          },
          async forceFlush() {
            if (exporterShutdownCompleted) {
              postShutdownExporterCalls.push('forceFlush');
            }
            events.push('forceFlush');
          },
          async shutdown() {
            events.push('shutdown');
            exporterShutdownCompleted = true;
          },
        };

        const reader = new PeriodicExportingMetricReader({
          exporter,
          exportIntervalMillis: MAX_32_BIT_INT,
          exportTimeoutMillis: 1000,
        });
        const meterProvider = new MeterProvider({
          readers: [reader],
        });
        const counter = meterProvider
          .getMeter('test-meter')
          .createCounter('queued_flush_counter');

        counter.add(10);
        const firstFlush = reader.forceFlush();
        await firstExportStartedPromise;

        // Record pending data and queue multiple pre-shutdown forceFlush calls behind export-1.
        counter.add(25);
        const queuedFlush1 = reader.forceFlush();
        const queuedFlush2 = reader.forceFlush();

        // Allow queued flushes to enter _awaitOngoingExport().
        await Promise.resolve();

        // Start shutdown while export-1 is active and queued flushes are waiting.
        const shutdownPromise = reader.shutdown();

        releaseFirstExport();
        await Promise.all([
          firstFlush,
          queuedFlush1,
          queuedFlush2,
          shutdownPromise,
        ]);

        sinon.assert.notCalled(errorHandlerStub);
        assert.deepStrictEqual(postShutdownExporterCalls, []);
        assert.strictEqual(maxConcurrentExports, 1);
        assert.strictEqual(events[events.length - 1], 'shutdown');
        assert.strictEqual(exportedBatches.length, 2);
        assert.strictEqual(
          exportedBatches[0].scopeMetrics[0].metrics[0].dataPoints[0].value,
          10
        );
        assert.strictEqual(
          exportedBatches[1].scopeMetrics[0].metrics[0].dataPoints[0].value,
          25
        );
        // Both firstFlush (after export-1 finished) and the queued flushes
        // joined shutdown instead of issuing redundant exporter.forceFlush calls.
        assert.deepStrictEqual(events, [
          'export-1',
          'export-2',
          'forceFlush',
          'shutdown',
        ]);
      } finally {
        setGlobalErrorHandler(() => {});
      }
    });

    it('should still shut down exporter and stay closed if final shutdown export fails', async () => {
      const events: string[] = [];
      const errorHandlerStub = sinon.stub();
      setGlobalErrorHandler(errorHandlerStub);

      try {
        const exporter: PushMetricExporter = {
          export(_metrics, resultCallback) {
            events.push('export');
            resultCallback({
              code: ExportResultCode.FAILED,
              error: new Error('export failed during shutdown'),
            });
          },
          async forceFlush() {
            events.push('forceFlush');
          },
          async shutdown() {
            events.push('shutdown');
          },
        };

        const reader = new PeriodicExportingMetricReader({
          exporter,
          exportIntervalMillis: MAX_32_BIT_INT,
          exportTimeoutMillis: 1000,
        });
        const meterProvider = new MeterProvider({
          readers: [reader],
        });
        meterProvider
          .getMeter('test-meter')
          .createCounter('fail_counter')
          .add(1);

        await meterProvider.shutdown();

        assert.deepStrictEqual(events, ['export', 'forceFlush', 'shutdown']);
        sinon.assert.calledOnce(errorHandlerStub);
        assert.match(
          (errorHandlerStub.firstCall.args[0] as Error).message,
          /export failed during shutdown/
        );
        await assert.rejects(
          () => reader.collect(),
          /MetricReader is shutdown/
        );
      } finally {
        setGlobalErrorHandler(() => {});
      }
    });

    it('should not run scheduled periodic exports after shutdown begins', async () => {
      const clock = sinon.useFakeTimers();
      try {
        const exporter = new InMemoryMetricExporter(
          AggregationTemporality.CUMULATIVE
        );
        const exportSpy = sinon.spy(exporter, 'export');
        const reader = new PeriodicExportingMetricReader({
          exporter,
          exportIntervalMillis: 100,
          exportTimeoutMillis: 50,
        });
        const meterProvider = new MeterProvider({
          readers: [reader],
        });
        meterProvider
          .getMeter('test-meter')
          .createCounter('scheduled_counter')
          .add(5);

        const shutdownPromise = meterProvider.shutdown();
        // InMemoryMetricExporter uses setTimeout(..., 0) to invoke resultCallback.
        await clock.tickAsync(0);
        await shutdownPromise;

        assert.strictEqual(exportSpy.callCount, 1);

        await clock.tickAsync(500);
        assert.strictEqual(exportSpy.callCount, 1);
      } finally {
        clock.restore();
      }
    });

    it('should include additional metricProducers in final shutdown export', async () => {
      const additionalProducer = new TestMetricProducer({
        resourceMetrics: {
          resource: testResource,
          scopeMetrics,
        },
        errors: [],
      });
      const exporter = new InMemoryMetricExporter(
        AggregationTemporality.CUMULATIVE
      );
      const reader = new PeriodicExportingMetricReader({
        exporter,
        exportIntervalMillis: MAX_32_BIT_INT,
        exportTimeoutMillis: 1000,
        metricProducers: [additionalProducer],
      });
      const meterProvider = new MeterProvider({
        resource: testResource,
        readers: [reader],
      });
      meterProvider.getMeter('sdk-meter').createCounter('sdk_counter').add(7);

      await meterProvider.shutdown();

      const exported = exporter.getMetrics();
      assert.strictEqual(exported.length, 1);
      const scopeNames = exported[0].scopeMetrics.map(s => s.scope.name);
      assert.deepStrictEqual(scopeNames, ['sdk-meter', 'test']);
      assert.strictEqual(
        exported[0].scopeMetrics[0].metrics[0].dataPoints[0].value,
        7
      );
      assert.strictEqual(
        exported[0].scopeMetrics[1].metrics[0].dataPoints[0].value,
        1
      );
    });

    describe('maxExportBatchSize', () => {
      it('should split batches when exceeding maxExportBatchSize', async () => {
        const exporter = new TestMetricExporter();
        const reader = new PeriodicExportingMetricReader({
          exporter: exporter,
          exportIntervalMillis: MAX_32_BIT_INT,
          maxExportBatchSize: 2,
        });

        const resourceMetrics: ResourceMetrics = {
          resource: {
            attributes: {},
            merge: sinon.stub(),
            getRawAttributes: () => [],
          } as any,
          scopeMetrics: [
            {
              scope: { name: 'test' },
              metrics: [
                {
                  dataPointType: DataPointType.GAUGE,
                  dataPoints: [
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 1,
                    },
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 2,
                    },
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 3,
                    },
                  ],
                  descriptor: {
                    name: 'm1',
                    description: '',
                    unit: '',
                    valueType: ValueType.INT,
                  },
                  aggregationTemporality: AggregationTemporality.CUMULATIVE,
                },
              ],
            },
          ],
        };

        reader.setMetricProducer(
          new TestMetricProducer({
            resourceMetrics: resourceMetrics,
            errors: [],
          })
        );

        await reader.forceFlush();

        const exports = exporter.getExports();
        assert.strictEqual(exports.length, 2);

        // First batch should have 2 data points
        assert.strictEqual(
          exports[0].scopeMetrics[0].metrics[0].dataPoints.length,
          2
        );
        assert.strictEqual(
          exports[0].scopeMetrics[0].metrics[0].dataPoints[0].value,
          1
        );
        assert.strictEqual(
          exports[0].scopeMetrics[0].metrics[0].dataPoints[1].value,
          2
        );

        // Second batch should have 1 data point
        assert.strictEqual(
          exports[1].scopeMetrics[0].metrics[0].dataPoints.length,
          1
        );
        assert.strictEqual(
          exports[1].scopeMetrics[0].metrics[0].dataPoints[0].value,
          3
        );

        await reader.shutdown();
      });

      it('should not export batches simultaneously when one times out', async () => {
        const exporter = new TestMetricExporter();
        exporter.exportTime = 50; // Make export take some time
        const reader = new PeriodicExportingMetricReader({
          exporter: exporter,
          exportIntervalMillis: MAX_32_BIT_INT,
          exportTimeoutMillis: 20, // Timeout smaller than export time
          maxExportBatchSize: 1,
        });

        const resourceMetrics: ResourceMetrics = {
          resource: {
            attributes: {},
            merge: sinon.stub(),
            getRawAttributes: () => [],
          } as any,
          scopeMetrics: [
            {
              scope: { name: 'test' },
              metrics: [
                {
                  dataPointType: DataPointType.GAUGE,
                  dataPoints: [
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 1,
                    },
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 2,
                    },
                  ],
                  descriptor: {
                    name: 'm1',
                    description: '',
                    unit: '',
                    valueType: ValueType.INT,
                  },
                  aggregationTemporality: AggregationTemporality.CUMULATIVE,
                },
              ],
            },
          ],
        };

        const producer = new TestMetricProducer({
          resourceMetrics: resourceMetrics,
          errors: [],
        });
        reader.setMetricProducer(producer);

        await reader.forceFlush();

        // Assert that they didn't overlap
        assert.strictEqual(
          exporter.maxConcurrentCalls,
          1,
          'Batches should not be exported simultaneously'
        );

        await reader.shutdown();
      });

      it('should run subsequent export after ongoing export finishes', async () => {
        const exporter = new TestMetricExporter();
        exporter.exportTime = 50; // Make export take some time
        const reader = new PeriodicExportingMetricReader({
          exporter: exporter,
          exportIntervalMillis: MAX_32_BIT_INT,
        });

        const resourceMetrics: ResourceMetrics = {
          resource: {
            attributes: {},
            merge: sinon.stub(),
            getRawAttributes: () => [],
          } as any,
          scopeMetrics: [
            {
              scope: { name: 'test' },
              metrics: [
                {
                  dataPointType: DataPointType.GAUGE,
                  dataPoints: [
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 1,
                    },
                  ],
                  descriptor: {
                    name: 'm1',
                    description: '',
                    unit: '',
                    valueType: ValueType.INT,
                  },
                  aggregationTemporality: AggregationTemporality.CUMULATIVE,
                },
              ],
            },
          ],
        };

        const producer = new TestMetricProducer({
          resourceMetrics: resourceMetrics,
          errors: [],
        });
        reader.setMetricProducer(producer);

        // Trigger first export
        const p1 = reader.forceFlush();
        // Wait a bit to ensure the first call has passed the `this.collect` call
        // and is now in the export phase.
        await new Promise(resolve => setTimeout(resolve, 10));
        // Trigger second export
        const p2 = reader.forceFlush();

        await Promise.all([p1, p2]);

        const exports = exporter.getExports();
        assert.strictEqual(exports.length, 2);

        // Assert that they didn't overlap (they ran sequentially)
        assert.strictEqual(exporter.maxConcurrentCalls, 1);

        await reader.shutdown();
      });

      it('should split data points across metrics if needed', async () => {
        const exporter = new TestMetricExporter();
        const reader = new PeriodicExportingMetricReader({
          exporter: exporter,
          exportIntervalMillis: MAX_32_BIT_INT,
          maxExportBatchSize: 2,
        });

        const resourceMetrics: ResourceMetrics = {
          resource: {
            attributes: {},
            merge: sinon.stub(),
            getRawAttributes: () => [],
          } as any,
          scopeMetrics: [
            {
              scope: { name: 'test' },
              metrics: [
                {
                  dataPointType: DataPointType.GAUGE,
                  dataPoints: [
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 1,
                    },
                  ],
                  descriptor: {
                    name: 'm1',
                    description: '',
                    unit: '',
                    valueType: ValueType.INT,
                  },
                  aggregationTemporality: AggregationTemporality.CUMULATIVE,
                },
                {
                  dataPointType: DataPointType.GAUGE,
                  dataPoints: [
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 2,
                    },
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 3,
                    },
                  ],
                  descriptor: {
                    name: 'm2',
                    description: '',
                    unit: '',
                    valueType: ValueType.INT,
                  },
                  aggregationTemporality: AggregationTemporality.CUMULATIVE,
                },
              ],
            },
          ],
        };

        reader.setMetricProducer(
          new TestMetricProducer({
            resourceMetrics: resourceMetrics,
            errors: [],
          })
        );

        await reader.forceFlush();

        const exports = exporter.getExports();
        assert.strictEqual(exports.length, 2);

        // First batch should have 2 data points (m1:1, m2:2)
        assert.strictEqual(exports[0].scopeMetrics[0].metrics.length, 2);
        assert.strictEqual(
          exports[0].scopeMetrics[0].metrics[0].dataPoints.length,
          1
        );
        assert.strictEqual(
          exports[0].scopeMetrics[0].metrics[0].dataPoints[0].value,
          1
        );
        assert.strictEqual(
          exports[0].scopeMetrics[0].metrics[1].dataPoints.length,
          1
        );
        assert.strictEqual(
          exports[0].scopeMetrics[0].metrics[1].dataPoints[0].value,
          2
        );

        // Second batch should have 1 data point (m2:3)
        assert.strictEqual(exports[1].scopeMetrics[0].metrics.length, 1);
        assert.strictEqual(
          exports[1].scopeMetrics[0].metrics[0].descriptor.name,
          'm2'
        );
        assert.strictEqual(
          exports[1].scopeMetrics[0].metrics[0].dataPoints.length,
          1
        );
        assert.strictEqual(
          exports[1].scopeMetrics[0].metrics[0].dataPoints[0].value,
          3
        );

        await reader.shutdown();
      });

      it('should continue exporting remaining batches if one fails', async () => {
        const exporter = new TestMetricExporter();
        exporter.rejectExport = true; // Fail all exports
        const reader = new PeriodicExportingMetricReader({
          exporter: exporter,
          exportIntervalMillis: MAX_32_BIT_INT,
          maxExportBatchSize: 1,
        });

        const resourceMetrics: ResourceMetrics = {
          resource: {
            attributes: {},
            merge: sinon.stub(),
            getRawAttributes: () => [],
          } as any,
          scopeMetrics: [
            {
              scope: { name: 'test' },
              metrics: [
                {
                  dataPointType: DataPointType.GAUGE,
                  dataPoints: [
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 1,
                    },
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 2,
                    },
                  ],
                  descriptor: {
                    name: 'm1',
                    description: '',
                    unit: '',
                    valueType: ValueType.INT,
                  },
                  aggregationTemporality: AggregationTemporality.CUMULATIVE,
                },
              ],
            },
          ],
        };

        reader.setMetricProducer(
          new TestMetricProducer({
            resourceMetrics: resourceMetrics,
            errors: [],
          })
        );

        // Call forceFlush to trigger the export
        await reader.forceFlush();

        const exports = exporter.getExports();
        assert.strictEqual(exports.length, 2); // Both batches should have been attempted

        await reader.shutdown();
      });

      it('should apply timeout to individual batches and not combination', async () => {
        const clock = sinon.useFakeTimers();
        const exporter = new TestMetricExporter();
        exporter.exportTime = 15; // Each batch takes 15ms

        const reader = new PeriodicExportingMetricReader({
          exporter: exporter,
          exportIntervalMillis: MAX_32_BIT_INT,
          maxExportBatchSize: 1, // Results in 2 batches
          exportTimeoutMillis: 20, // Timeout is 20ms
        });

        const resourceMetrics: ResourceMetrics = {
          resource: {
            attributes: {},
            merge: sinon.stub(),
            getRawAttributes: () => [],
          } as any,
          scopeMetrics: [
            {
              scope: { name: 'test' },
              metrics: [
                {
                  dataPointType: DataPointType.GAUGE,
                  dataPoints: [
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 1,
                    },
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 2,
                    },
                  ],
                  descriptor: {
                    name: 'm1',
                    description: '',
                    unit: '',
                    valueType: ValueType.INT,
                  },
                  aggregationTemporality: AggregationTemporality.CUMULATIVE,
                },
              ],
            },
          ],
        };

        reader.setMetricProducer(
          new TestMetricProducer({
            resourceMetrics: resourceMetrics,
            errors: [],
          })
        );

        // Call _runOnce directly to avoid forceFlush timer issues in this specific test
        const runOncePromise = (reader as any)._runOnce();

        // Batch 1 should be scheduled. Tick 15ms to complete it.
        await clock.tickAsync(15);

        // Batch 2 should be scheduled. Tick 15ms to complete it.
        await clock.tickAsync(15);

        await runOncePromise;

        const exports = exporter.getExports();
        assert.strictEqual(exports.length, 2);

        clock.restore();
      });

      it('should log timeout error to diag and not propagate to globalErrorHandler', async () => {
        const clock = sinon.useFakeTimers();
        const exporter = new TestMetricExporter();
        exporter.exportTime = 50; // Make it take 50ms

        const reader = new PeriodicExportingMetricReader({
          exporter: exporter,
          exportIntervalMillis: MAX_32_BIT_INT,
          maxExportBatchSize: 1,
          exportTimeoutMillis: 20, // Timeout is 20ms
        });

        const resourceMetrics: ResourceMetrics = {
          resource: {
            attributes: {},
            merge: sinon.stub(),
            getRawAttributes: () => [],
          } as any,
          scopeMetrics: [
            {
              scope: { name: 'test' },
              metrics: [
                {
                  dataPointType: DataPointType.GAUGE,
                  dataPoints: [
                    {
                      startTime: [0, 0],
                      endTime: [0, 0],
                      attributes: {},
                      value: 1,
                    },
                  ],
                  descriptor: {
                    name: 'm1',
                    description: '',
                    unit: '',
                    valueType: ValueType.INT,
                  },
                  aggregationTemporality: AggregationTemporality.CUMULATIVE,
                },
              ],
            },
          ],
        };

        reader.setMetricProducer(
          new TestMetricProducer({
            resourceMetrics: resourceMetrics,
            errors: [],
          })
        );

        const diagErrorStub = sinon.stub(diag, 'error');
        const errorHandlerStub = sinon.stub();
        setGlobalErrorHandler(errorHandlerStub);

        const runOncePromise = (reader as any)._runOnce();

        // Tick 20ms to trigger timeout
        await clock.tickAsync(20);

        await runOncePromise;

        sinon.assert.calledOnce(diagErrorStub);
        assert.match(
          diagErrorStub.firstCall.args[0],
          /metrics export timed out/
        );

        // Global error handler should not be called for timeout errors
        sinon.assert.notCalled(errorHandlerStub);

        // Restore global error handler
        setGlobalErrorHandler(() => {});
        clock.restore();
      });
    });
  });

  describe('sdk metrics', () => {
    it('should record collection duration when meter provider set', async () => {
      const exporter = new TestMetricExporter();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: 30,
        exportTimeoutMillis: 20,
      });
      const meterProvider = new MeterProvider({
        readers: [reader],
        sdkMetricsEnabled: true,
      });

      const counter = meterProvider
        .getMeter('test')
        .createCounter('test_counter');
      counter.add(1);

      // First export will not have the collection metric, so wait for two.
      const result = await exporter.waitForNumberOfExports(2);
      assert.strictEqual(result.length, 2);
      const scopeMetrics = result[1].scopeMetrics.find(
        sm => sm.scope.name === '@opentelemetry/sdk-metrics'
      );
      assert.ok(scopeMetrics);
      const collectionDurationMetric = scopeMetrics.metrics.find(
        m => m.descriptor.name === 'otel.sdk.metric_reader.collection.duration'
      );
      assert.ok(collectionDurationMetric);
      const histogram = collectionDurationMetric.dataPoints[0]
        .value as Histogram;
      assert.strictEqual(histogram.count, 1);
      const attrs = collectionDurationMetric.dataPoints[0].attributes;
      assert.strictEqual(
        attrs['otel.component.type'],
        'periodic_metric_reader'
      );
      assert.ok(
        attrs['otel.component.name']
          ?.toString()
          .startsWith('periodic_metric_reader/')
      );
      assert.strictEqual(attrs['error.type'], undefined);

      await meterProvider.shutdown();
    });

    it('should record collection error', async () => {
      const exporter = new TestMetricExporter();
      const reader = new PeriodicExportingMetricReader({
        exporter: exporter,
        exportIntervalMillis: 30,
        exportTimeoutMillis: 20,
      });
      const meterProvider = new MeterProvider({
        readers: [reader],
        sdkMetricsEnabled: true,
      });

      meterProvider
        .getMeter('test')
        .createObservableCounter('bad_counter')
        .addCallback(() => {
          throw new Error('bad metric');
        });

      const counter = meterProvider
        .getMeter('test')
        .createCounter('test_counter');
      counter.add(1);

      // First export will not have the collection metric, so wait for two.
      const result = await exporter.waitForNumberOfExports(2);
      assert.strictEqual(result.length, 2);
      const scopeMetrics = result[1].scopeMetrics.find(
        sm => sm.scope.name === '@opentelemetry/sdk-metrics'
      );
      assert.ok(scopeMetrics);
      const collectionDurationMetric = scopeMetrics.metrics.find(
        m => m.descriptor.name === 'otel.sdk.metric_reader.collection.duration'
      );
      assert.ok(collectionDurationMetric);
      const histogram = collectionDurationMetric.dataPoints[0]
        .value as Histogram;
      assert.strictEqual(histogram.count, 1);
      const attrs = collectionDurationMetric.dataPoints[0].attributes;
      assert.strictEqual(
        attrs['otel.component.type'],
        'periodic_metric_reader'
      );
      assert.ok(
        attrs['otel.component.name']
          ?.toString()
          .startsWith('periodic_metric_reader/')
      );
      assert.strictEqual(attrs['error.type'], 'Error');

      await meterProvider.shutdown();
    });
  });
});
