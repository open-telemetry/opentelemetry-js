/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as sinon from 'sinon';
import { diag } from '@opentelemetry/api';
import type { OtlpSharedConfiguration } from '../../../src';
import { mergeOtlpSharedConfigurationWithDefaults } from '../../../src';
import { validateTimeoutMillis } from '../../../src/configuration/shared-configuration';

export function testSharedConfigBehavior<T extends OtlpSharedConfiguration>(
  sut: (
    userProvidedConfiguration: Partial<OtlpSharedConfiguration>,
    fallbackConfiguration: Partial<OtlpSharedConfiguration>,
    defaultConfiguration: T
  ) => OtlpSharedConfiguration,
  defaults: T
): void {
  // copy so that we don't modify the original and pollute other tests.
  const testDefaults = Object.assign({}, defaults);

  testDefaults.timeoutMillis = 1;
  testDefaults.compression = 'none';
  testDefaults.concurrencyLimit = 2;
  testDefaults.maxRequestSize = 3;

  describe('timeout', function () {
    it('uses user provided timeout over fallback', () => {
      const config = sut(
        {
          timeoutMillis: 222,
        },
        {
          timeoutMillis: 333,
        },
        testDefaults
      );
      assert.deepEqual(config.timeoutMillis, 222);
    });
    it('uses fallback timeout over default', () => {
      const config = sut(
        {},
        {
          timeoutMillis: 444,
        },
        testDefaults
      );
      assert.deepEqual(config.timeoutMillis, 444);
    });
    it('uses default if none other are specified', () => {
      const config = sut({}, {}, testDefaults);
      assert.deepEqual(config.timeoutMillis, testDefaults.timeoutMillis);
    });

    it('throws when value is negative', function () {
      assert.throws(() => sut({ timeoutMillis: -1 }, {}, testDefaults));
    });
  });

  describe('compression', function () {
    it('uses user provided compression over fallback', () => {
      const config = sut(
        {
          compression: 'gzip',
        },
        {
          compression: 'none',
        },
        testDefaults
      );
      assert.deepEqual(config.compression, 'gzip');
    });
    it('uses fallback compression over default', () => {
      const config = sut(
        {},
        {
          compression: 'gzip',
        },
        testDefaults
      );
      assert.deepEqual(config.compression, 'gzip');
    });
    it('uses default if none other are specified', () => {
      const config = sut({}, {}, testDefaults);
      assert.deepEqual(config.compression, testDefaults.compression);
    });
  });

  describe('concurrency limit', function () {
    it('uses user provided limit over fallback', () => {
      const config = sut(
        {
          concurrencyLimit: 20,
        },
        {
          concurrencyLimit: 40,
        },
        testDefaults
      );
      assert.deepEqual(config.concurrencyLimit, 20);
    });
    it('uses fallback limit over default', () => {
      const config = sut(
        {},
        {
          concurrencyLimit: 50,
        },
        testDefaults
      );
      assert.deepEqual(config.concurrencyLimit, 50);
    });
    it('uses default if none other are specified', () => {
      const config = sut({}, {}, testDefaults);
      assert.deepEqual(config.concurrencyLimit, testDefaults.concurrencyLimit);
    });
  });

  describe('maxRequestSize', function () {
    afterEach(function () {
      sinon.restore();
    });

    it('uses user provided maxRequestSize over fallback', () => {
      const config = sut(
        {
          maxRequestSize: 10,
        },
        {
          maxRequestSize: 20,
        },
        testDefaults
      );
      assert.deepEqual(config.maxRequestSize, 10);
    });
    it('uses fallback maxRequestSize over default', () => {
      const config = sut(
        {},
        {
          maxRequestSize: 30,
        },
        testDefaults
      );
      assert.deepEqual(config.maxRequestSize, 30);
    });
    it('uses default if none other are specified', () => {
      const config = sut({}, {}, testDefaults);
      assert.deepEqual(config.maxRequestSize, testDefaults.maxRequestSize);
    });
    it('keeps 0 to disable the limit', () => {
      const warnStub = sinon.stub(diag, 'warn');
      const config = sut(
        { maxRequestSize: 0 },
        { maxRequestSize: 20 },
        testDefaults
      );
      sinon.assert.notCalled(warnStub);
      assert.strictEqual(config.maxRequestSize, 0);
    });
    for (const maxRequestSize of [-1, 0.5, NaN, Infinity]) {
      it(`warns and uses default when maxRequestSize is ${maxRequestSize}`, () => {
        const warnStub = sinon.stub(diag, 'warn');
        const config = sut({ maxRequestSize }, {}, testDefaults);
        sinon.assert.calledOnceWithExactly(
          warnStub,
          `Configuration: maxRequestSize is invalid, expected integer greater than or equal to 0 (actual: ${maxRequestSize})`
        );
        assert.strictEqual(config.maxRequestSize, testDefaults.maxRequestSize);
      });
    }
  });
}

describe('mergeOtlpSharedConfigurationWithDefaults', function () {
  testSharedConfigBehavior(mergeOtlpSharedConfigurationWithDefaults, {
    timeoutMillis: 1,
    compression: 'none',
    concurrencyLimit: 2,
  });
});

describe('validateTimeoutMillis', function () {
  it('throws if timeout is not a positive number', () => {
    const values = [null, '1', true, NaN, Infinity, -Infinity, -1, 0];

    for (let i = 0; i < values.length; ++i) {
      assert.throws(() => {
        validateTimeoutMillis(values[i] as any);
      }, /Configuration: timeoutMillis is invalid/);
    }
  });
});
