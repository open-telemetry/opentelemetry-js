/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as sinon from 'sinon';
import * as assert from 'assert';
import type * as https from 'https';
import { convertLegacyHttpOptions } from '../../../src/platform/node/configuration/convert-legacy-node-http-options';
import { registerMockDiagLogger } from '../../common/test-utils';

describe('convertLegacyHttpOptions', function () {
  afterEach(function () {
    sinon.restore();
  });

  it('should warn when used with metadata', function () {
    const { warn } = registerMockDiagLogger();

    convertLegacyHttpOptions(
      { metadata: { foo: 'bar' } } as any,
      'SIGNAL',
      'v1/signal',
      {}
    );

    sinon.assert.calledOnceWithExactly(
      warn,
      'Metadata cannot be set when using http'
    );
  });

  it('should keep agent factory as-is', function () {
    // act
    const factory = () => null!;
    const options = convertLegacyHttpOptions(
      { httpAgentOptions: factory },
      'SIGNAL',
      'v1/signal',
      {}
    );

    // assert
    assert.strictEqual(options.agentFactory, factory);
  });

  it('should keep specific keepAlive', async () => {
    // act
    const options = convertLegacyHttpOptions(
      {
        keepAlive: true,
      },
      'SIGNAL',
      'v1/signal',
      {}
    );
    const agent = (await options.agentFactory('https:')) as https.Agent;

    // assert
    assert.ok(agent.options.keepAlive);
  });

  it('should set keepAlive on AgentOptions when not explicitly set in AgentOptions but set in config', async () => {
    // act
    const options = convertLegacyHttpOptions(
      {
        keepAlive: true,
        httpAgentOptions: {
          // set anything so that we can check that it's still there once options have been merged
          port: 1234,
        },
      },
      'SIGNAL',
      'v1/signal',
      {}
    );
    const agent = (await options.agentFactory('https:')) as https.Agent;

    // assert
    assert.ok(agent.options.keepAlive);
    assert.strictEqual(agent.options.port, 1234);
  });

  it('should pass along header factory as-is', async function () {
    const headers = { foo: 'bar' };
    const options = convertLegacyHttpOptions(
      {
        headers: async () => headers,
      },
      'SIGNAL',
      'v1/signal',
      {}
    );

    // act
    const initialHeaders = await options.headers();
    headers.foo = 'baz';
    const laterHeaders = await options.headers();

    // assert
    assert.deepStrictEqual(initialHeaders, { foo: 'bar' });
    assert.deepStrictEqual(laterHeaders, { foo: 'baz' });
  });

  describe('ignoreEnvironmentConfig', function () {
    beforeEach(function () {
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'http://env.example.com';
      process.env.OTEL_EXPORTER_OTLP_HEADERS = 'env-header=env-value';
      process.env.OTEL_EXPORTER_OTLP_TIMEOUT = '1234';
      process.env.OTEL_EXPORTER_OTLP_COMPRESSION = 'gzip';
    });

    afterEach(function () {
      delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
      delete process.env.OTEL_EXPORTER_OTLP_HEADERS;
      delete process.env.OTEL_EXPORTER_OTLP_TIMEOUT;
      delete process.env.OTEL_EXPORTER_OTLP_COMPRESSION;
    });

    it('should use environment configuration when not set', async function () {
      const options = convertLegacyHttpOptions({}, 'SIGNAL', 'v1/signal', {});

      assert.strictEqual(options.url, 'http://env.example.com/v1/signal');
      assert.strictEqual(options.timeoutMillis, 1234);
      assert.strictEqual(options.compression, 'gzip');
      assert.deepStrictEqual(await options.headers(), {
        'env-header': 'env-value',
      });
    });

    it('should ignore environment configuration and apply defaults when true', async function () {
      const options = convertLegacyHttpOptions(
        { ignoreEnvironmentConfig: true },
        'SIGNAL',
        'v1/signal',
        { 'required-header': 'required' }
      );

      assert.strictEqual(options.url, 'http://localhost:4318/v1/signal');
      assert.strictEqual(options.timeoutMillis, 10000);
      assert.strictEqual(options.concurrencyLimit, 30);
      assert.strictEqual(options.compression, 'none');
      assert.deepStrictEqual(await options.headers(), {
        'required-header': 'required',
      });
    });

    it('should still apply user-provided configuration when true', async function () {
      const options = convertLegacyHttpOptions(
        {
          ignoreEnvironmentConfig: true,
          url: 'http://user.example.com/v1/signal',
          timeoutMillis: 5000,
          headers: { 'user-header': 'user-value' },
        },
        'SIGNAL',
        'v1/signal',
        {}
      );

      assert.strictEqual(options.url, 'http://user.example.com/v1/signal');
      assert.strictEqual(options.timeoutMillis, 5000);
      assert.strictEqual(options.compression, 'none');
      assert.deepStrictEqual(await options.headers(), {
        'user-header': 'user-value',
      });
    });
  });
});
