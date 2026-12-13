/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as path from 'path';

const distIndex = path.resolve(__dirname, '../dist/index.cjs');

function getCleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith('OTEL_')) {
      delete env[k];
    }
  }
  return env;
}

function runAndCheckModules(script: string): string[] {
  const out = execFileSync(process.execPath, ['-e', script], {
    env: getCleanEnv(),
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

const UNUSED_DEFAULT_MODULES = [
  'sdk-config',
  'node_modules/yaml',
  'exporter-zipkin',
  'exporter-prometheus',
  'propagator-b3',
  'exporter-trace-otlp-grpc',
  'exporter-metrics-otlp-grpc',
  'exporter-logs-otlp-grpc',
  'otlp-grpc-exporter-base',
  'exporter-trace-otlp-http',
  'exporter-logs-otlp-http',
];

describe('sdk-node lazy loading', () => {
  it('does not load sdk-config or any optional exporters when processors are empty', () => {
    const forbidden = [
      ...UNUSED_DEFAULT_MODULES,
      'exporter-metrics-otlp-http',
      'exporter-trace-otlp-proto',
      'exporter-metrics-otlp-proto',
      'exporter-logs-otlp-proto',
    ];
    const loaded = runAndCheckModules(`
      const { NodeSDK } = require(${JSON.stringify(distIndex)});
      const sdk = new NodeSDK({
        spanProcessors: [],
        metricReaders: [],
        logRecordProcessors: [],
        autoDetectResources: false,
      });
      sdk.start();
      const cache = Object.keys(require.cache);
      const found = ${JSON.stringify(forbidden)}.filter(name =>
        cache.some(f => f.includes(name))
      );
      process.stdout.write(JSON.stringify(found));
      void sdk.shutdown();
    `);
    assert.deepStrictEqual(loaded, []);
  });

  it('does not load sdk-config or unused exporters under default NodeSDK http/protobuf config', () => {
    const loaded = runAndCheckModules(`
      const { NodeSDK } = require(${JSON.stringify(distIndex)});
      const sdk = new NodeSDK({ autoDetectResources: false });
      sdk.start();
      const cache = Object.keys(require.cache);
      const found = ${JSON.stringify(UNUSED_DEFAULT_MODULES)}.filter(name =>
        cache.some(f => f.includes(name))
      );
      process.stdout.write(JSON.stringify(found));
      void sdk.shutdown();
    `);
    assert.deepStrictEqual(loaded, []);
  });

  it('does not load sdk-config or unused exporters when using startNodeSdk() with env config', () => {
    const loaded = runAndCheckModules(`
      const { startNodeSdk } = require(${JSON.stringify(distIndex)});
      const sdk = startNodeSdk({ resourceDetectors: [] });
      const cache = Object.keys(require.cache);
      const found = ${JSON.stringify(UNUSED_DEFAULT_MODULES)}.filter(name =>
        cache.some(f => f.includes(name))
      );
      process.stdout.write(JSON.stringify(found));
      void sdk.shutdown();
    `);
    assert.deepStrictEqual(loaded, []);
  });
});
