/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { parseGrpcStatusCode, parsePort } from '../src/utils';

describe('utils', () => {
  describe('parsePort()', () => {
    it('accepts integers in [0, 65535] from string or number input', () => {
      assert.strictEqual(parsePort('0'), 0);
      assert.strictEqual(parsePort('80'), 80);
      assert.strictEqual(parsePort('65535'), 65535);
      assert.strictEqual(parsePort(8080), 8080);
    });

    it('rejects non-numeric input', () => {
      assert.strictEqual(parsePort('x'), undefined);
      assert.strictEqual(parsePort('80x'), undefined);
      assert.strictEqual(parsePort(NaN), undefined);
    });

    it('rejects non-finite input', () => {
      assert.strictEqual(parsePort('1e999'), undefined);
      assert.strictEqual(parsePort(Infinity), undefined);
      assert.strictEqual(parsePort(-Infinity), undefined);
    });

    it('rejects values outside the [0, 65535] range', () => {
      assert.strictEqual(parsePort('-1'), undefined);
      assert.strictEqual(parsePort('65536'), undefined);
      assert.strictEqual(parsePort('1e300'), undefined);
    });

    it('rejects non-integer values', () => {
      assert.strictEqual(parsePort('3.14'), undefined);
      assert.strictEqual(parsePort(80.5), undefined);
    });

    it('rejects null and undefined', () => {
      assert.strictEqual(parsePort(undefined), undefined);
      assert.strictEqual(parsePort(null), undefined);
    });
  });

  describe('parseGrpcStatusCode()', () => {
    it('accepts non-negative safe integers', () => {
      assert.strictEqual(parseGrpcStatusCode(0), 0);
      assert.strictEqual(parseGrpcStatusCode(14), 14);
      assert.strictEqual(
        parseGrpcStatusCode(Number.MAX_SAFE_INTEGER),
        Number.MAX_SAFE_INTEGER
      );
    });

    it('rejects non-number input', () => {
      assert.strictEqual(parseGrpcStatusCode('0'), undefined);
      assert.strictEqual(parseGrpcStatusCode('14'), undefined);
      assert.strictEqual(parseGrpcStatusCode(undefined), undefined);
      assert.strictEqual(parseGrpcStatusCode(null), undefined);
    });

    it('rejects non-finite numbers', () => {
      assert.strictEqual(parseGrpcStatusCode(NaN), undefined);
      assert.strictEqual(parseGrpcStatusCode(Infinity), undefined);
      assert.strictEqual(parseGrpcStatusCode(-Infinity), undefined);
    });

    it('rejects negative numbers', () => {
      assert.strictEqual(parseGrpcStatusCode(-1), undefined);
      assert.strictEqual(parseGrpcStatusCode(-14), undefined);
    });

    it('rejects non-integer numbers', () => {
      assert.strictEqual(parseGrpcStatusCode(1.5), undefined);
      assert.strictEqual(parseGrpcStatusCode(0.1), undefined);
    });

    it('rejects integers beyond MAX_SAFE_INTEGER', () => {
      assert.strictEqual(
        parseGrpcStatusCode(Number.MAX_SAFE_INTEGER + 1),
        undefined
      );
      assert.strictEqual(parseGrpcStatusCode(1e300), undefined);
    });
  });
});
