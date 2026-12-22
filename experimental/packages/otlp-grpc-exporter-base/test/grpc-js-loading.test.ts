/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const packageRoot = path.resolve(__dirname, '..');
const otelConditionHook = path.resolve(
  packageRoot,
  '../../../scripts/mocha-otel-condition.cjs'
);

function runFixture(name: string): string {
  return execFileSync(
    process.execPath,
    [
      '-r',
      'ts-node/register',
      '-r',
      otelConditionHook,
      path.join(__dirname, 'fixtures', name),
    ],
    { cwd: packageRoot, encoding: 'utf8' }
  ).trim();
}

describe('@grpc/grpc-js loading', function () {
  this.timeout(60000);

  it('is loaded asynchronously by the first send, so the helpers and the status lookup need no synchronous require', function () {
    assert.strictEqual(
      runFixture('count-grpc-js-requires-after-send.ts'),
      '0 0 0 0'
    );
  });

  describe('in a standalone ESM bundle', function () {
    let esmDir: string;
    let bundleDir: string;

    before(async function () {
      fs.mkdirSync(path.join(packageRoot, 'build'), { recursive: true });
      esmDir = fs.mkdtempSync(path.join(packageRoot, 'build', 'esm-'));
      bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'otlp-grpc-bundle-'));
      const { build } = await import('tsdown');
      const common = {
        config: false,
        tsconfig: false,
        logLevel: 'silent',
        format: 'esm',
        platform: 'node',
        dts: false,
        clean: false,
      } as const;
      await build({
        ...common,
        entry: [
          path.join(__dirname, 'fixtures', 'send-in-standalone-bundle.ts'),
        ],
        outDir: esmDir,
        deps: { neverBundle: true },
      });
      await build({
        ...common,
        entry: [path.join(esmDir, 'send-in-standalone-bundle.mjs')],
        outDir: bundleDir,
        deps: { alwaysBundle: () => true, onlyBundle: false },
      });
      fs.writeFileSync(
        path.join(bundleDir, 'package.json'),
        '{"type":"module"}'
      );
    });

    after(function () {
      fs.rmSync(esmDir, { recursive: true, force: true });
      fs.rmSync(bundleDir, { recursive: true, force: true });
    });

    it('sends without @grpc/grpc-js being resolvable from node_modules', function () {
      const { NODE_PATH: _nodePath, ...env } = process.env;
      const output = execFileSync(
        process.execPath,
        [path.join(bundleDir, 'send-in-standalone-bundle.mjs')],
        { cwd: bundleDir, env, encoding: 'utf8' }
      );
      const { status, code } = JSON.parse(output);
      assert.strictEqual(status, 'failure');
      assert.strictEqual(typeof code, 'number');
    });
  });

  it('is not loaded when the configuration is read from OTEL_EXPORTER_OTLP_HEADERS', function () {
    assert.strictEqual(
      runFixture('env-headers-configuration.ts'),
      '0 {"a":"b","c":"d"}'
    );
  });
});
