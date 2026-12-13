/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as path from 'path';

const distIndex = path.resolve(__dirname, '../dist/index.cjs');
const distIndexMjsUrl =
  'file://' + path.resolve(__dirname, '../dist/index.mjs');

function getCleanEnv(otelEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith('OTEL_')) {
      delete env[k];
    }
  }
  return { ...env, ...otelEnv };
}

function runAndCheckModules(
  script: string,
  otelEnv: Record<string, string> = {}
): string[] {
  const out = execFileSync(process.execPath, ['-e', script], {
    env: getCleanEnv(otelEnv),
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

// Prints the package names of the CommonJS modules in require.cache. In an
// ESM script `import` does not use require.cache, so there this lists only
// what was loaded through require(). The script must define `require`.
const PRINT_REQUIRED_PACKAGE_NAMES = `
  const fs = require('fs');
  const path = require('path');
  const names = new Set();
  for (const file of Object.keys(require.cache)) {
    let dir = path.dirname(file);
    while (dir !== path.dirname(dir)) {
      const manifest = path.join(dir, 'package.json');
      if (fs.existsSync(manifest)) {
        const name = JSON.parse(fs.readFileSync(manifest, 'utf8')).name;
        if (name) {
          names.add(name);
          break;
        }
      }
      dir = path.dirname(dir);
    }
  }
  process.stdout.write(JSON.stringify([...names].sort()));
`;

function runEsmAndListRequiredPackages(script: string): string[] {
  const out = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', script],
    { env: getCleanEnv(), encoding: 'utf8' }
  );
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

  it('loads an optional exporter or propagator once it is selected', () => {
    const selected = [
      'propagator-b3',
      'exporter-zipkin',
      'exporter-trace-otlp-grpc',
    ];
    const loaded = runAndCheckModules(
      `
      const { NodeSDK } = require(${JSON.stringify(distIndex)});
      const sdk = new NodeSDK({ autoDetectResources: false });
      sdk.start();
      const cache = Object.keys(require.cache);
      const found = ${JSON.stringify(selected)}.filter(name =>
        cache.some(f => f.includes(name))
      );
      process.stdout.write(JSON.stringify(found));
      void sdk.shutdown();
    `,
      {
        OTEL_PROPAGATORS: 'b3multi',
        OTEL_TRACES_EXPORTER: 'zipkin,otlp',
        OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: 'grpc',
      }
    );
    assert.deepStrictEqual(loaded, selected);
  });

  // The ESM build resolves #deps to static imports. Loading through require()
  // from ESM would pull in a second, CommonJS copy of each package and hide
  // the dependency from bundlers.
  it('loads no @opentelemetry package through require() from the ESM build', () => {
    const requiredFromEsm = runEsmAndListRequiredPackages(`
      import { createRequire } from 'module';
      const require = createRequire(import.meta.url);
      const { NodeSDK } = await import(${JSON.stringify(distIndexMjsUrl)});
      const sdk = new NodeSDK({ autoDetectResources: false });
      sdk.start();
      ${PRINT_REQUIRED_PACKAGE_NAMES}
      void sdk.shutdown();
    `);
    assert.deepStrictEqual(
      requiredFromEsm.filter(name => name.startsWith('@opentelemetry/')),
      []
    );
  });
});
