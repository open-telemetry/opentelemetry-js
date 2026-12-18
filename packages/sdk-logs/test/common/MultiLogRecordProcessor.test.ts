/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as sinon from 'sinon';

import { ROOT_CONTEXT } from '@opentelemetry/api';
import type { LogRecordProcessor, ReadableLogRecord } from '../../src';
import {
  LoggerProvider,
  InMemoryLogRecordExporter,
  SimpleLogRecordProcessor,
} from './../../src';
import { MultiLogRecordProcessor } from './../../src/MultiLogRecordProcessor';
import {
  loggingErrorHandler,
  setGlobalErrorHandler,
} from '@opentelemetry/core';
import { isSettledAfterTick, withResolvers } from './utils';

class TestProcessor implements LogRecordProcessor {
  shutdownCalled = false;
  logRecords: ReadableLogRecord[] = [];
  onEmit(logRecord: ReadableLogRecord): void {
    if (!this.shutdownCalled) {
      this.logRecords.push(logRecord);
    }
  }
  shutdown(): Promise<void> {
    this.logRecords = [];
    this.shutdownCalled = true;
    return Promise.resolve();
  }
  forceFlush(): Promise<void> {
    return Promise.resolve();
  }
  enabled(): boolean {
    return !this.shutdownCalled;
  }
}

const setup = (processors: LogRecordProcessor[] = []) => {
  const forceFlushTimeoutMillis = 30_000;
  const multiProcessor = new MultiLogRecordProcessor(processors);
  return { multiProcessor, forceFlushTimeoutMillis };
};

describe('MultiLogRecordProcessor', () => {
  describe('constructor', () => {
    it('should create an instance', () => {
      assert.ok(setup().multiProcessor instanceof MultiLogRecordProcessor);
    });
  });

  describe('onEmit', () => {
    it('should handle empty log record processor', () => {
      const { multiProcessor } = setup();
      const provider = new LoggerProvider({ processors: [multiProcessor] });
      const logger = provider.getLogger('default');
      logger.emit({ body: 'one' });
      multiProcessor.shutdown();
    });

    it('should handle one log record processor', () => {
      const processor1 = new TestProcessor();
      const { multiProcessor } = setup([processor1]);
      const provider = new LoggerProvider({ processors: [multiProcessor] });
      const logger = provider.getLogger('default');
      assert.strictEqual(processor1.logRecords.length, 0);

      logger.emit({ body: 'one' });
      assert.strictEqual(processor1.logRecords.length, 1);
      multiProcessor.shutdown();
    });

    it('should handle two log record processor', async () => {
      const processor1 = new TestProcessor();
      const processor2 = new TestProcessor();
      const { multiProcessor } = setup([processor1, processor2]);
      const provider = new LoggerProvider({ processors: [multiProcessor] });
      const logger = provider.getLogger('default');

      assert.strictEqual(processor1.logRecords.length, 0);
      assert.strictEqual(
        processor1.logRecords.length,
        processor2.logRecords.length
      );

      logger.emit({ body: 'one' });
      assert.strictEqual(processor1.logRecords.length, 1);
      assert.strictEqual(
        processor1.logRecords.length,
        processor2.logRecords.length
      );

      await multiProcessor.shutdown();
      assert.strictEqual(processor1.logRecords.length, 0);
      assert.strictEqual(
        processor1.logRecords.length,
        processor2.logRecords.length
      );
    });
  });

  describe('forceFlush', () => {
    it('should force log record processors to flush', () => {
      let flushed = false;
      const processor: LogRecordProcessor = {
        forceFlush: () => {
          flushed = true;
          return Promise.resolve();
        },
        onEmit: () => {},
        shutdown: () => {
          return Promise.resolve();
        },
      };
      const { multiProcessor } = setup([processor]);
      multiProcessor.forceFlush();
      assert.ok(flushed);
    });

    it('should wait for all log record processors to finish flushing', done => {
      let flushed = 0;
      const processor1 = new SimpleLogRecordProcessor({
        exporter: new InMemoryLogRecordExporter(),
      });
      const processor2 = new SimpleLogRecordProcessor({
        exporter: new InMemoryLogRecordExporter(),
      });

      const spy1 = sinon.stub(processor1, 'forceFlush').callsFake(() => {
        flushed++;
        return Promise.resolve();
      });
      const spy2 = sinon.stub(processor2, 'forceFlush').callsFake(() => {
        flushed++;
        return Promise.resolve();
      });

      const { multiProcessor } = setup([processor1, processor2]);
      multiProcessor.forceFlush().then(() => {
        sinon.assert.calledOnce(spy1);
        sinon.assert.calledOnce(spy2);
        assert.strictEqual(flushed, 2);
        done();
      });
    });

    it('should throw error if either time out', async () => {
      const processor: LogRecordProcessor = {
        forceFlush: () =>
          new Promise<void>(resolve => {
            setTimeout(() => {
              resolve();
            }, forceFlushTimeoutMillis + 1000);
          }),
        onEmit: () => {},
        shutdown: () => {
          return Promise.resolve();
        },
      };

      const clock = sinon.useFakeTimers();
      const { multiProcessor, forceFlushTimeoutMillis } = setup([
        processor,
        new TestProcessor(),
      ]);
      const res = multiProcessor.forceFlush();
      clock.tick(forceFlushTimeoutMillis + 1000);
      clock.restore();
      await assert.rejects(res, /Operation timed out/);
    });
  });

  describe('shutdown', () => {
    it('should export log records on manual shutdown from two log record processor', async () => {
      const processor1 = new TestProcessor();
      const processor2 = new TestProcessor();
      const { multiProcessor } = setup([processor1, processor2]);
      const provider = new LoggerProvider({ processors: [multiProcessor] });
      const logger = provider.getLogger('default');

      assert.strictEqual(processor1.logRecords.length, 0);
      assert.strictEqual(
        processor1.logRecords.length,
        processor2.logRecords.length
      );

      logger.emit({ body: 'one' });
      assert.strictEqual(processor1.logRecords.length, 1);
      assert.strictEqual(
        processor1.logRecords.length,
        processor2.logRecords.length
      );

      await provider.shutdown();
      assert.strictEqual(processor1.logRecords.length, 0);
      assert.strictEqual(
        processor1.logRecords.length,
        processor2.logRecords.length
      );
    });
  });

  describe('enabled', () => {
    const processor1 = new TestProcessor();
    const processor2 = new TestProcessor();
    const { multiProcessor } = setup([processor1, processor2]);
    const context = ROOT_CONTEXT;
    const instrumentationScope = { name: 'test', version: '0.0.0' };

    it('should return "true" if all processors are enabled', async () => {
      assert.ok(multiProcessor.enabled({ context, instrumentationScope }));
    });

    it('should return "true" if any of the processors is enabled', async () => {
      await processor1.shutdown();
      assert.ok(multiProcessor.enabled({ context, instrumentationScope }));
    });

    it('should return "false" if all processors are not enabled', async () => {
      await processor2.shutdown();
      assert.ok(!multiProcessor.enabled({ context, instrumentationScope }));
    });
  });

  describe('when a log record processor fails', () => {
    function stubProcessor(
      overrides: Partial<LogRecordProcessor>
    ): LogRecordProcessor {
      return {
        onEmit: () => {},
        forceFlush: () => Promise.resolve(),
        shutdown: () => Promise.resolve(),
        ...overrides,
      };
    }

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
        it('should wait for every log record processor before rejecting', async () => {
          const failure = new Error('failed');
          const slow = withResolvers<void>();
          const { multiProcessor } = setup([
            stubProcessor({ [method]: () => Promise.reject(failure) }),
            stubProcessor({ [method]: () => slow.promise }),
          ]);

          const result = multiProcessor[method]();

          assert.strictEqual(await isSettledAfterTick(result), false);
          slow.resolve();
          await assert.rejects(result, error => error === failure);
        });

        it('should reject with the first failure in processor order and report the others', async () => {
          const first = new Error('first');
          const second = new Error('second');
          const { multiProcessor } = setup([
            stubProcessor({
              [method]: () =>
                new Promise<void>((_resolve, reject) =>
                  setTimeout(() => reject(first))
                ),
            }),
            stubProcessor({ [method]: () => Promise.reject(second) }),
          ]);

          await assert.rejects(
            multiProcessor[method](),
            error => error === first
          );
          assert.deepStrictEqual(reported, [second]);
        });

        it('should call every log record processor when one throws synchronously', async () => {
          const failure = new Error('failed');
          const other = sinon.stub().resolves();
          const { multiProcessor } = setup([
            stubProcessor({
              [method]: () => {
                throw failure;
              },
            }),
            stubProcessor({ [method]: other }),
          ]);

          await assert.rejects(
            multiProcessor[method](),
            error => error === failure
          );
          sinon.assert.calledOnce(other);
        });
      });
    }
  });
});
