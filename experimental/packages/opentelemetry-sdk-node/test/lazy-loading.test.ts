/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';

const distIndex = path.resolve(__dirname, '../dist/index.cjs');
const distIndexMjs = path.resolve(__dirname, '../dist/index.mjs');
const distIndexMjsUrl = pathToFileURL(distIndexMjs).href;

function getCleanEnv(otelEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k.startsWith('OTEL_')) {
      delete env[k];
    }
  }
  return { ...env, ...otelEnv };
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

function runCjsAndListRequiredPackages(
  script: string,
  otelEnv: Record<string, string> = {}
): string[] {
  const out = execFileSync(process.execPath, ['-e', script], {
    env: getCleanEnv(otelEnv),
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

function runEsmAndListRequiredPackages(script: string): string[] {
  const out = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', script],
    { env: getCleanEnv(), encoding: 'utf8' }
  );
  return JSON.parse(out);
}

const UNUSED_DEFAULT_PACKAGES = [
  '@opentelemetry/sdk-config',
  'yaml',
  '@opentelemetry/exporter-zipkin',
  '@opentelemetry/exporter-prometheus',
  '@opentelemetry/propagator-b3',
  '@opentelemetry/exporter-trace-otlp-grpc',
  '@opentelemetry/exporter-metrics-otlp-grpc',
  '@opentelemetry/exporter-logs-otlp-grpc',
  '@opentelemetry/otlp-grpc-exporter-base',
  '@opentelemetry/exporter-trace-otlp-http',
  '@opentelemetry/exporter-logs-otlp-http',
];

describe('sdk-node lazy loading', function () {
  // Spawning child Node processes can exceed Mocha's 2s default in CI, especially on Windows.
  this.timeout(30000);

  before(() => {
    assert.ok(
      fs.existsSync(distIndex) && fs.existsSync(distIndexMjs),
      'dist/ build artifacts are missing; run `npm run compile` before running lazy-loading tests'
    );
  });

  it('does not load sdk-config or any optional exporters when processors are empty', () => {
    const forbidden = [
      ...UNUSED_DEFAULT_PACKAGES,
      '@opentelemetry/otlp-exporter-base',
      '@opentelemetry/exporter-metrics-otlp-http',
      '@opentelemetry/exporter-trace-otlp-proto',
      '@opentelemetry/exporter-metrics-otlp-proto',
      '@opentelemetry/exporter-logs-otlp-proto',
    ];
    const loaded = runCjsAndListRequiredPackages(`
      const { NodeSDK } = require(${JSON.stringify(distIndex)});
      const sdk = new NodeSDK({
        spanProcessors: [],
        metricReaders: [],
        logRecordProcessors: [],
        autoDetectResources: false,
      });
      sdk.start();
      ${PRINT_REQUIRED_PACKAGE_NAMES}
      void sdk.shutdown();
    `);
    assert.deepStrictEqual(
      forbidden.filter(name => loaded.includes(name)),
      []
    );
  });

  it('does not load sdk-config or unused exporters under default NodeSDK http/protobuf config', () => {
    const loaded = runCjsAndListRequiredPackages(`
      const { NodeSDK } = require(${JSON.stringify(distIndex)});
      const sdk = new NodeSDK({ autoDetectResources: false });
      sdk.start();
      ${PRINT_REQUIRED_PACKAGE_NAMES}
      void sdk.shutdown();
    `);
    assert.deepStrictEqual(
      UNUSED_DEFAULT_PACKAGES.filter(name => loaded.includes(name)),
      []
    );
  });

  it('does not load sdk-config or unused exporters when using startNodeSdk() with env config', () => {
    const loaded = runCjsAndListRequiredPackages(`
      const { startNodeSdk } = require(${JSON.stringify(distIndex)});
      const sdk = startNodeSdk({ resourceDetectors: [] });
      ${PRINT_REQUIRED_PACKAGE_NAMES}
      void sdk.shutdown();
    `);
    assert.deepStrictEqual(
      UNUSED_DEFAULT_PACKAGES.filter(name => loaded.includes(name)),
      []
    );
  });

  it('loads an optional exporter or propagator once it is selected', () => {
    const selected = [
      '@opentelemetry/propagator-b3',
      '@opentelemetry/exporter-zipkin',
      '@opentelemetry/exporter-trace-otlp-grpc',
    ];
    const loaded = runCjsAndListRequiredPackages(
      `
      const { NodeSDK } = require(${JSON.stringify(distIndex)});
      const sdk = new NodeSDK({ autoDetectResources: false });
      sdk.start();
      ${PRINT_REQUIRED_PACKAGE_NAMES}
      void sdk.shutdown();
    `,
      {
        OTEL_PROPAGATORS: 'b3multi',
        OTEL_TRACES_EXPORTER: 'zipkin,otlp',
        OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: 'grpc',
      }
    );
    assert.deepStrictEqual(
      selected.filter(name => loaded.includes(name)),
      selected
    );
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
