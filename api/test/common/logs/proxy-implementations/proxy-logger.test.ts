/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as sinon from 'sinon';
import type { Logger } from '../../../../src/logs/Logger';
import type { LoggerProvider } from '../../../../src/logs/LoggerProvider';
import { NoopLogger } from '../../../../src/logs/NoopLogger';
import { ProxyLogger } from '../../../../src/logs/ProxyLogger';
import { ProxyLoggerProvider } from '../../../../src/logs/ProxyLoggerProvider';

describe('ProxyLogger', () => {
  let provider: ProxyLoggerProvider;
  const sandbox = sinon.createSandbox();

  beforeEach(() => {
    provider = new ProxyLoggerProvider();
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('when no delegate is set', () => {
    it('should return proxy loggers', () => {
      const logger = provider.getLogger('test');
      assert.ok(logger instanceof ProxyLogger);
    });

    it('should allow undefined version and options', () => {
      const fromProvider = provider.getLogger('test') as ProxyLogger;
      assert.strictEqual(fromProvider.version, undefined);
      assert.strictEqual(fromProvider.options, undefined);

      const direct = new ProxyLogger(provider, 'test', undefined, undefined);
      assert.strictEqual(direct.version, undefined);
      assert.strictEqual(direct.options, undefined);
    });
  });

  describe('when delegate is set before getLogger', () => {
    let delegate: LoggerProvider;
    let getLoggerStub: sinon.SinonStub;

    beforeEach(() => {
      getLoggerStub = sandbox.stub().returns(new NoopLogger());
      delegate = {
        getLogger: getLoggerStub,
      };
      provider._setDelegate(delegate);
    });

    it('should return loggers directly from the delegate', () => {
      const logger = provider.getLogger('test', 'v0');

      sandbox.assert.calledOnce(getLoggerStub);
      assert.strictEqual(getLoggerStub.firstCall.returnValue, logger);
      assert.deepStrictEqual(getLoggerStub.firstCall.args, [
        'test',
        'v0',
        undefined,
      ]);
    });

    it('should return loggers directly from the delegate with schema url', () => {
      const logger = provider.getLogger('test', 'v0', {
        schemaUrl: 'https://opentelemetry.io/schemas/1.7.0',
      });

      sandbox.assert.calledOnce(getLoggerStub);
      assert.strictEqual(getLoggerStub.firstCall.returnValue, logger);
      assert.deepStrictEqual(getLoggerStub.firstCall.args, [
        'test',
        'v0',
        { schemaUrl: 'https://opentelemetry.io/schemas/1.7.0' },
      ]);
    });

    it('should pass LoggerOptions with attributes to delegate', () => {
      const attributes = {
        'service.name': 'api',
        version: 1,
        nested: { key: 'value' },
        bytes: new Uint8Array([1, 2, 3]),
      };
      const options = {
        schemaUrl: 'https://opentelemetry.io/schemas/1.7.0',
        attributes,
      };
      const logger = provider.getLogger('test', 'v0', options);

      sandbox.assert.calledOnce(getLoggerStub);
      assert.strictEqual(getLoggerStub.firstCall.returnValue, logger);
      assert.deepStrictEqual(getLoggerStub.firstCall.args, [
        'test',
        'v0',
        options,
      ]);
      assert.strictEqual(
        getLoggerStub.firstCall.args[2]?.attributes,
        attributes
      );
    });
  });

  describe('when delegate is set after getLogger', () => {
    let logger: Logger;
    let delegateProvider: LoggerProvider;

    let delegateLogger: Logger;
    let emitCalled: boolean;
    let enabledCalled: boolean;

    beforeEach(() => {
      emitCalled = false;
      delegateLogger = {
        emit() {
          emitCalled = true;
        },
        enabled() {
          enabledCalled = true;
          return true;
        },
      };

      logger = provider.getLogger('test');

      delegateProvider = {
        getLogger() {
          return delegateLogger;
        },
      };
      provider._setDelegate(delegateProvider);
    });

    it('should emit from the delegate logger', () => {
      logger.emit({
        body: 'Test',
      });
      assert.ok(emitCalled);
    });

    it('should call enabled from the delegate logger', () => {
      logger.enabled();
      assert.ok(enabledCalled);
    });
  });
});
