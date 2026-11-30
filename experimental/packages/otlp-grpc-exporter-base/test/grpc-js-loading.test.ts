/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as assert from 'assert';
import { execFileSync } from 'child_process';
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

  it('is not loaded when the configuration is read from OTEL_EXPORTER_OTLP_HEADERS', function () {
    assert.strictEqual(
      runFixture('env-headers-configuration.ts'),
      '0 {"a":"b","c":"d"}'
    );
  });
});
