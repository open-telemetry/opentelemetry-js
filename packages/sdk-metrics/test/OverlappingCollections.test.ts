/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as sinon from 'sinon';
import { setGlobalErrorHandler } from '@opentelemetry/core';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '../src';
import { TimeoutError } from '../src/utils';
import {
  TestDeltaMetricReader,
  TestMetricReader,
} from './export/TestMetricReader';

const wait = (ms: number) =>
  new Promise<void>(resolve => setTimeout(resolve, ms));

describe('overlapping metric collections', () => {
  afterEach(() => sinon.restore());

  for (const Reader of [TestMetricReader, TestDeltaMetricReader]) {
    it(`applies the default view limit when merging checkpoints for ${Reader.name}`, async () => {
      const reader = new Reader();
      const provider = new MeterProvider({
        readers: [reader],
        views: [{ instrumentName: 'jobs' }],
      });
      const meter = provider.getMeter('test');
      const jobs = meter.createCounter('jobs');
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      let first = true;
      meter.createObservableGauge('delay').addCallback(async () => {
        if (first) {
          first = false;
          await gate;
        }
      });
      for (let i = 0; i < 1500; i++) jobs.add(1, { i });
      const pending = reader.collect();
      for (let i = 1500; i < 3000; i++) jobs.add(1, { i });
      const result = await reader.collect();
      release();
      await pending;
      await provider.shutdown();
      const points =
        result.resourceMetrics.scopeMetrics[0].metrics[0].dataPoints;
      assert.strictEqual(points.length, 2000);
      assert.strictEqual(
        points.reduce((sum, p) => sum + Number(p.value), 0),
        3000
      );
      assert.strictEqual(
        points.find(p => p.attributes['otel.metric.overflow'])?.value,
        1001
      );
    });
  }

  for (const mode of [
    'empty',
    'partial',
    'rejected',
    'complete',
    'unchanged',
  ]) {
    it(`keeps the latest actual observation after a ${mode} cumulative collection`, async () => {
      const clock = sinon.useFakeTimers();
      const exporter = new InMemoryMetricExporter(
        AggregationTemporality.CUMULATIVE
      );
      const reader = new PeriodicExportingMetricReader({
        exporter,
        cardinalityLimits: { default: 2 },
      });
      const provider = new MeterProvider({ readers: [reader] });
      let calls = 0;
      provider
        .getMeter('test')
        .createObservableCounter('requests')
        .addCallback(async result => {
          const n = ++calls;
          if (n <= 2) {
            result.observe(n * 5, { route: 'a' });
            result.observe(n * 10, { route: 'b' });
            if (n === 2) await wait(40);
          } else if (n === 3) {
            if (mode === 'rejected') throw new Error('failed observation');
            if (mode === 'empty') return;
            result.observe(15, { route: 'a' });
            if (mode === 'complete' || mode === 'unchanged')
              result.observe(mode === 'complete' ? 25 : 10, { route: 'b' });
          }
        });
      const seed = provider.forceFlush();
      await clock.tickAsync(5);
      await seed;
      const first = provider.forceFlush();
      await clock.tickAsync(1);
      const second = provider.forceFlush();
      await clock.tickAsync(50);
      await Promise.all([first, second]);
      const values = () =>
        exporter
          .getMetrics()
          .flatMap(batch =>
            batch.scopeMetrics[0].metrics[0].dataPoints
              .filter(p => p.attributes['otel.metric.overflow'])
              .map(p => p.value)
          );
      const expected =
        mode === 'complete' ? 25 : mode === 'unchanged' ? 10 : 20;
      assert.strictEqual(values().at(-1), expected);
      const closing = provider.shutdown();
      await clock.tickAsync(5);
      await closing;
      const final = exporter.getMetrics().at(-1)!.scopeMetrics[0].metrics[0];
      assert.deepStrictEqual(
        final.dataPoints.map(point => point.value),
        [mode === 'empty' || mode === 'rejected' ? 10 : 15, expected]
      );
    });
  }

  for (const deadline of [true, false]) {
    it(`waits for an earlier delta before completing a second flush (deadline=${deadline})`, async () => {
      const clock = sinon.useFakeTimers();
      const exporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
      const reader = new PeriodicExportingMetricReader({ exporter });
      const provider = new MeterProvider({ readers: [reader] });
      const meter = provider.getMeter('test');
      let first = true;
      meter.createObservableCounter('jobs').addCallback(result => {
        if (first) result.observe(7);
      });
      meter.createObservableGauge('delay').addCallback(async () => {
        if (first) {
          first = false;
          await wait(50);
        }
      });
      const pending = provider.forceFlush();
      await clock.tickAsync(5);
      const next = provider
        .forceFlush(deadline ? { timeoutMillis: 15 } : undefined)
        .then(
          () => exporter.getMetrics().length,
          () => 'expired'
        );
      await clock.tickAsync(100);
      assert.strictEqual(await next, deadline ? 'expired' : 1);
      await pending;
      await provider.shutdown();
      assert.strictEqual(exporter.getMetrics().length, 1);
    });
  }

  it('waits for one exporter close across concurrent shutdown calls', async () => {
    const clock = sinon.useFakeTimers();
    const exporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
    const send = sinon.spy(exporter, 'export');
    const events: string[] = [];
    const close = sinon.stub(exporter, 'shutdown').callsFake(async () => {
      await wait(10);
      events.push('closed');
    });
    const reader = new PeriodicExportingMetricReader({ exporter });
    const provider = new MeterProvider({ readers: [reader] });
    let calls = 0;
    provider
      .getMeter('test')
      .createObservableCounter('requests')
      .addCallback(async result => {
        const value = ++calls;
        if (value === 1) await wait(20);
        result.observe(value, { value });
      });
    const outer = reader.forceFlush();
    await clock.tickAsync(1);
    const callers = [1, 2].map(async id => {
      await reader.shutdown();
      events.push(`resolved${id}`);
    });
    await clock.tickAsync(24);
    assert.deepStrictEqual(events, []);
    sinon.assert.calledOnce(close);
    sinon.assert.calledTwice(send);
    assert.ok(send.lastCall.calledBefore(close.firstCall));
    await clock.tickAsync(10);
    await Promise.all([outer, ...callers]);
    sinon.assert.calledOnce(close);
    assert.strictEqual(events[0], 'closed');
    assert.deepStrictEqual(events.slice(1).sort(), ['resolved1', 'resolved2']);
  });

  for (const delay of [112, 119]) {
    it(`waits for exports and exporter shutdown with a native ${delay} ms callback`, async () => {
      const events: string[] = [];
      const reader = new PeriodicExportingMetricReader({
        exportTimeoutMillis: 120,
        exporter: {
          selectAggregationTemporality: () => AggregationTemporality.DELTA,
          export(batch, done) {
            for (const scope of batch.scopeMetrics) {
              for (const metric of scope.metrics) {
                for (const point of metric.dataPoints) {
                  events.push(`send${point.value}`);
                }
              }
            }
            done({ code: 0 });
          },
          async forceFlush() {},
          async shutdown() {
            await wait(5);
            events.push('closed');
          },
        },
      });
      const provider = new MeterProvider({ readers: [reader] });
      let entered!: () => void;
      const ready = new Promise<void>(resolve => {
        entered = resolve;
      });
      let first = true;
      provider
        .getMeter('test')
        .createObservableCounter('requests')
        .addCallback(async result => {
          if (first) {
            first = false;
            result.observe(12, { route: 'early' });
            entered();
            await wait(delay);
            result.observe(13, { route: 'first' });
          } else {
            result.observe(14, { route: 'second' });
          }
        });
      const outer = provider.forceFlush();
      await ready;
      await wait(1);
      await reader.shutdown();
      events.push('resolved');
      await outer;
      assert.deepStrictEqual(events.slice(-2), ['closed', 'resolved']);
      assert.deepStrictEqual(events.slice(0, -2).sort(), [
        'send12',
        'send13',
        'send14',
      ]);
    });
  }

  for (const mode of [
    'deep',
    'detached',
    'external',
    'external-partial',
    'external-rejected',
  ] as const) {
    it(`drains observations before shutdown closes the exporter (${mode})`, async () => {
      const clock = sinon.useFakeTimers();
      const exporter = new InMemoryMetricExporter(AggregationTemporality.DELTA);
      const close = sinon.spy(exporter, 'shutdown');
      const send = sinon.spy(exporter, 'export');
      const reader = new PeriodicExportingMetricReader({
        exporter,
        exportTimeoutMillis: 120,
      });
      const provider = new MeterProvider({ readers: [reader] });
      const external = mode.startsWith('external');
      const shutdown = async (depth: number): Promise<void> => {
        if (depth) await shutdown(depth - 1);
        else {
          await Promise.resolve();
          await provider.shutdown();
        }
      };
      let calls = 0;
      let resumed: number | undefined;
      provider
        .getMeter('test')
        .createObservableCounter('requests')
        .addCallback(async result => {
          if (++calls !== 1) {
            result.observe(14, { route: 'second' });
            return;
          }
          if (external) {
            if (mode !== 'external') result.observe(12, { route: 'early' });
            await wait(119);
            if (mode === 'external-rejected') throw new Error('late rejection');
            result.observe(mode === 'external' ? 12 : 13, { route: 'first' });
            return;
          }
          result.observe(12, { route: 'first' });
          await wait(10);
          if (mode === 'deep') await shutdown(16);
          else
            await new Promise<void>((resolve, reject) => {
              setTimeout(() => provider.shutdown().then(resolve, reject), 1);
            });
          resumed = clock.now;
        });
      const outer = provider.forceFlush();
      await clock.tickAsync(1);
      const closing = external
        ? provider.shutdown().then(() => {
            sinon.assert.calledOnce(close);
          })
        : undefined;
      await clock.tickAsync(150);
      await Promise.all([outer, closing]);
      // Without callback ownership, shutdown must wait for the observation
      // deadline. Node can still identify the deep async call via ALS.
      if (!external) {
        // Each of the two in-memory exports schedules a zero-delay timer.
        assert.ok(resumed !== undefined && resumed <= 122);
        if (mode === 'deep' && !('window' in globalThis)) {
          assert.ok(resumed < 120);
        }
      }
      sinon.assert.calledOnce(close);
      sinon.assert.callCount(send, mode === 'external-rejected' ? 1 : 2);
      assert.ok(send.lastCall.calledBefore(close.firstCall));
      assert.deepStrictEqual(
        exporter
          .getMetrics()
          .flatMap(batch =>
            batch.scopeMetrics[0].metrics[0].dataPoints.map(
              point => point.value
            )
          )
          .sort(),
        mode === 'external-rejected'
          ? [14]
          : mode === 'external-partial'
            ? [12, 13, 14]
            : [12, 14]
      );
    });
  }

  for (const external of [true, false]) {
    it(
      external
        ? 'waits for close when a callback wakes an external shutdown caller'
        : 'allows shutdown from a callback after a timer',
      async () => {
        const clock = sinon.useFakeTimers();
        const exporter = new InMemoryMetricExporter(
          AggregationTemporality.DELTA
        );
        const closed = sinon.spy(exporter, 'shutdown');
        const reader = new PeriodicExportingMetricReader({
          exporter,
          exportTimeoutMillis: 120,
        });
        const provider = new MeterProvider({ readers: [reader] });
        let entered!: () => void;
        const ready = new Promise<void>(resolve => {
          entered = resolve;
        });
        let calls = 0;
        provider
          .getMeter('test')
          .createObservableCounter('requests')
          .addCallback(async result => {
            const n = ++calls;
            result.observe(n, { n });
            if (n === 1) {
              entered();
              await wait(10);
              if (!external) await provider.shutdown();
            }
          });
        const caller = ready.then(async () => {
          if (external) {
            await provider.shutdown();
            sinon.assert.calledOnce(closed);
          }
        });
        const pending = provider.forceFlush();
        await clock.tickAsync(150);
        await Promise.all([pending, caller]);
        sinon.assert.calledOnce(closed);
        assert.deepStrictEqual(
          exporter
            .getMetrics()
            .map(batch => batch.scopeMetrics[0].metrics[0].dataPoints[0].value)
            .sort(),
          [1, 2]
        );
      }
    );
  }

  it('closes once and enters terminal shutdown after a transient flush failure', async () => {
    const clock = sinon.useFakeTimers();
    let flushes = 0;
    let closes = 0;
    const events: string[] = [];
    const reader = new PeriodicExportingMetricReader({
      exporter: {
        export(_, done) {
          events.push('export');
          done({ code: 0 });
        },
        async forceFlush() {
          events.push('flush');
          if (++flushes === 1) throw new Error('transient');
        },
        async shutdown() {
          closes++;
          await wait(15);
          events.push('closed');
        },
      },
    });
    const provider = new MeterProvider({ readers: [reader] });
    provider.getMeter('test').createCounter('requests').add(1);

    const callers = [1, 2].map(id =>
      reader.shutdown().then(
        () => 'ok',
        error => {
          events.push(`rejected${id}:${error.message}`);
          return error.message;
        }
      )
    );
    await clock.tickAsync(10);
    assert.strictEqual(flushes, 1);
    assert.strictEqual(closes, 1);
    assert.deepStrictEqual(events, ['export', 'flush']);
    await assert.rejects(reader.collect(), /MetricReader is shutdown/);

    await clock.tickAsync(5);
    assert.deepStrictEqual(await Promise.all(callers), [
      'transient',
      'transient',
    ]);
    assert.strictEqual(events[2], 'closed');
    assert.deepStrictEqual(events.slice(3).sort(), [
      'rejected1:transient',
      'rejected2:transient',
    ]);

    await assert.rejects(reader.shutdown(), /transient/);
    await reader.forceFlush();
    assert.strictEqual(flushes, 1);
    assert.strictEqual(closes, 1);
    await assert.rejects(reader.collect(), /MetricReader is shutdown/);
  });

  it('drains and closes once across concurrent callers when flush rejects persistently', async () => {
    const clock = sinon.useFakeTimers();
    let closes = 0;
    let flushes = 0;
    const events: string[] = [];
    const reader = new PeriodicExportingMetricReader({
      exporter: {
        selectAggregationTemporality: () => AggregationTemporality.DELTA,
        export(batch, done) {
          for (const scope of batch.scopeMetrics) {
            for (const metric of scope.metrics) {
              for (const point of metric.dataPoints) {
                events.push(`send${point.value}`);
              }
            }
          }
          done({ code: 0 });
        },
        async forceFlush() {
          flushes++;
          throw new Error('persistent');
        },
        async shutdown() {
          closes++;
          await wait(15);
          events.push('closed');
        },
      },
    });
    const provider = new MeterProvider({ readers: [reader] });
    let calls = 0;
    provider
      .getMeter('test')
      .createObservableCounter('requests')
      .addCallback(async result => {
        const value = ++calls;
        if (value === 1) await wait(20);
        result.observe(value, { value });
      });

    const outer = reader.forceFlush().then(
      () => 'ok',
      error => error.message
    );
    await clock.tickAsync(1);
    const callers = [1, 2, 3].map(id =>
      reader.shutdown().then(
        () => 'ok',
        error => {
          events.push(`rejected${id}:${error.message}`);
          return error.message;
        }
      )
    );
    await assert.rejects(reader.collect(), /MetricReader is shutdown/);
    await clock.tickAsync(30);
    assert.strictEqual(closes, 1);
    assert.ok(flushes >= 1);
    assert.strictEqual(events.includes('closed'), false);

    await clock.tickAsync(10);
    assert.strictEqual(await outer, 'persistent');
    assert.deepStrictEqual(await Promise.all(callers), [
      'persistent',
      'persistent',
      'persistent',
    ]);
    assert.deepStrictEqual(events.slice(0, 2), ['send1', 'send2']);
    assert.strictEqual(events[2], 'closed');
    assert.deepStrictEqual(events.slice(3).sort(), [
      'rejected1:persistent',
      'rejected2:persistent',
      'rejected3:persistent',
    ]);
    assert.strictEqual(closes, 1);
    await assert.rejects(reader.collect(), /MetricReader is shutdown/);
  });

  it('waits for close after a reentrant flush failure before settling external shutdown callers', async () => {
    const clock = sinon.useFakeTimers();
    let flushes = 0;
    let closes = 0;
    const events: string[] = [];
    const reader = new PeriodicExportingMetricReader({
      exportTimeoutMillis: 120,
      exporter: {
        selectAggregationTemporality: () => AggregationTemporality.DELTA,
        export(batch, done) {
          for (const scope of batch.scopeMetrics) {
            for (const metric of scope.metrics) {
              for (const point of metric.dataPoints) {
                events.push(`send${point.value}`);
              }
            }
          }
          done({ code: 0 });
        },
        async forceFlush() {
          events.push('flush');
          if (++flushes === 1) throw new Error('reentrant-transient');
        },
        async shutdown() {
          closes++;
          await wait(15);
          events.push('closed');
        },
      },
    });
    const provider = new MeterProvider({ readers: [reader] });
    let entered!: () => void;
    const ready = new Promise<void>(resolve => {
      entered = resolve;
    });
    let calls = 0;
    provider
      .getMeter('test')
      .createObservableCounter('requests')
      .addCallback(async result => {
        const value = ++calls;
        if (value === 1) {
          result.observe(12, { route: 'early' });
          entered();
          await wait(10);
          const outcome = await reader.shutdown().then(
            () => 'ok',
            error => error.message
          );
          events.push(`reentrant:${outcome}`);
          await wait(10);
          result.observe(13, { route: 'first' });
        } else {
          result.observe(14, { route: 'second' });
        }
      });

    const outer = provider.forceFlush();
    const external = ready.then(async () => {
      await wait(12);
      return [1, 2].map(id =>
        reader.shutdown().then(
          () => 'ok',
          error => {
            events.push(`external${id}:${error.message}`);
            return error.message;
          }
        )
      );
    });
    await clock.tickAsync(15);
    assert.strictEqual(flushes, 1);
    assert.strictEqual(closes, 0);
    assert.ok(events.includes('reentrant:reentrant-transient'));
    assert.ok(!events.some(event => event.startsWith('external')));
    await assert.rejects(reader.collect(), /MetricReader is shutdown/);

    await clock.tickAsync(15);
    assert.strictEqual(closes, 1);
    assert.ok(!events.includes('closed'));
    assert.ok(!events.some(event => event.startsWith('external')));

    await clock.tickAsync(15);
    await outer;
    const outcomes = await Promise.all(await external);
    assert.deepStrictEqual(outcomes, [
      'reentrant-transient',
      'reentrant-transient',
    ]);
    assert.strictEqual(closes, 1);
    assert.strictEqual(flushes, 1);
    const closedIndex = events.indexOf('closed');
    assert.ok(closedIndex > events.indexOf('send13'));
    assert.ok(closedIndex > events.indexOf('send14'));
    assert.deepStrictEqual(events.slice(closedIndex + 1).sort(), [
      'external1:reentrant-transient',
      'external2:reentrant-transient',
    ]);
    await assert.rejects(reader.shutdown(), /reentrant-transient/);
    await assert.rejects(reader.collect(), /MetricReader is shutdown/);
  });

  it('preserves flush error and reports close error when both fail', async () => {
    const clock = sinon.useFakeTimers();
    let closes = 0;
    const closeError = new Error('close-failure');
    const reported: unknown[] = [];
    setGlobalErrorHandler(err => reported.push(err));
    try {
      const reader = new PeriodicExportingMetricReader({
        exporter: {
          export(_, done) {
            done({ code: 0 });
          },
          async forceFlush() {
            throw new Error('flush-failure');
          },
          async shutdown() {
            closes++;
            await wait(10);
            throw closeError;
          },
        },
      });
      const provider = new MeterProvider({ readers: [reader] });
      provider.getMeter('test').createCounter('requests').add(1);

      const callers = [reader.shutdown(), reader.shutdown()];
      await clock.tickAsync(10);
      await assert.rejects(callers[0], /flush-failure/);
      await assert.rejects(callers[1], /flush-failure/);
      await assert.rejects(reader.shutdown(), /flush-failure/);
      assert.strictEqual(closes, 1);
      assert.deepStrictEqual(reported, [closeError]);
      await assert.rejects(reader.collect(), /MetricReader is shutdown/);
    } finally {
      setGlobalErrorHandler(() => {});
    }
  });

  it('keeps caller timeoutMillis deadlines independent when flush fails and close is slow', async () => {
    const clock = sinon.useFakeTimers();
    let flushes = 0;
    let closes = 0;
    const events: string[] = [];
    const reader = new PeriodicExportingMetricReader({
      exporter: {
        export(_, done) {
          done({ code: 0 });
        },
        async forceFlush() {
          flushes++;
          await wait(2);
          throw new Error('transient');
        },
        async shutdown() {
          closes++;
          await wait(40);
          events.push('closed');
        },
      },
    });
    const provider = new MeterProvider({ readers: [reader] });
    provider.getMeter('test').createCounter('requests').add(1);

    const shortCaller = reader.shutdown({ timeoutMillis: 5 }).then(
      () => 'ok',
      error => (error instanceof TimeoutError ? 'timeout' : error.message)
    );
    const mediumCaller = reader.shutdown({ timeoutMillis: 25 }).then(
      () => 'ok',
      error => (error instanceof TimeoutError ? 'timeout' : error.message)
    );
    const patientCaller = reader.shutdown().then(
      () => 'ok',
      error => {
        events.push(`patient:${error.message}`);
        return error instanceof TimeoutError ? 'timeout' : error.message;
      }
    );

    await clock.tickAsync(10);
    assert.strictEqual(await shortCaller, 'timeout');
    assert.strictEqual(flushes, 1);
    assert.strictEqual(closes, 1);
    assert.deepStrictEqual(events, []);

    await clock.tickAsync(20);
    assert.strictEqual(await mediumCaller, 'timeout');
    assert.deepStrictEqual(events, []);

    await clock.tickAsync(20);
    assert.strictEqual(await patientCaller, 'transient');
    assert.deepStrictEqual(events, ['closed', 'patient:transient']);
    await assert.rejects(reader.shutdown(), /transient/);
    assert.strictEqual(flushes, 1);
    assert.strictEqual(closes, 1);
    await assert.rejects(reader.collect(), /MetricReader is shutdown/);
  });
});
