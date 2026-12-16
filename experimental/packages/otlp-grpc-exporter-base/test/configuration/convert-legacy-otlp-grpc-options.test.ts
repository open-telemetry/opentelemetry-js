/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { convertLegacyOtlpGrpcOptions } from '../../src';
import {
  createInsecureCredentials,
  createSslCredentials,
} from '../../src/grpc-exporter-transport';

describe('convertLegacyOtlpGrpcOptions', function () {
  describe('ignoreEnvironmentConfig', function () {
    beforeEach(function () {
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = 'https://env.example.com:4317';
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

    it('should use environment configuration when not set', function () {
      const config = convertLegacyOtlpGrpcOptions({}, 'TRACES');

      assert.strictEqual(config.url, 'env.example.com:4317');
      assert.strictEqual(config.timeoutMillis, 1234);
      assert.strictEqual(config.compression, 'gzip');
      assert.deepStrictEqual(config.metadata().get('env-header'), [
        'env-value',
      ]);
    });

    it('should ignore environment configuration and apply defaults when true', function () {
      const config = convertLegacyOtlpGrpcOptions(
        { ignoreEnvironmentConfig: true },
        'TRACES'
      );

      assert.strictEqual(config.url, 'localhost:4317');
      assert.strictEqual(config.timeoutMillis, 10000);
      assert.strictEqual(config.concurrencyLimit, 30);
      assert.strictEqual(config.compression, 'none');
      assert.deepStrictEqual(config.metadata().get('env-header'), []);
      assert.deepStrictEqual(config.credentials(), createInsecureCredentials());
    });

    it('should still apply user-provided configuration when true', function () {
      const config = convertLegacyOtlpGrpcOptions(
        {
          ignoreEnvironmentConfig: true,
          url: 'https://user.example.com:4317',
          timeoutMillis: 5000,
        },
        'TRACES'
      );

      assert.strictEqual(config.url, 'user.example.com:4317');
      assert.strictEqual(config.timeoutMillis, 5000);
      assert.strictEqual(config.compression, 'none');
      assert.deepStrictEqual(config.credentials(), createSslCredentials());
    });
  });
});
