/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { toAnyValue } from '../src/common/internal';
import * as assert from 'assert';
import { JSON_ENCODER, PROTOBUF_ENCODER } from '../src/common/utils';

describe('common', () => {
  describe('toAnyValue', () => {
    it('serializes an array', () => {
      const anyValue = toAnyValue(
        [
          1,
          'two',
          false,
          2.5,
          new Uint8Array([0, 1, 2]),
          { somekey: 'somevalue' },
        ],
        PROTOBUF_ENCODER
      );
      assert.deepStrictEqual(anyValue, {
        arrayValue: {
          values: [
            {
              intValue: 1,
            },
            {
              stringValue: 'two',
            },
            {
              boolValue: false,
            },
            {
              doubleValue: 2.5,
            },
            {
              bytesValue: new Uint8Array([0, 1, 2]),
            },
            {
              kvlistValue: {
                values: [
                  {
                    key: 'somekey',
                    value: {
                      stringValue: 'somevalue',
                    },
                  },
                ],
              },
            },
          ],
        },
      });
    });

    // JSON.stringify() writes non-finite numbers as null, which a receiver
    // rejects together with the rest of the export request. ProtoJSON has
    // string representations for them.
    it('serializes non-finite doubles as strings for JSON', () => {
      for (const value of [NaN, Infinity, -Infinity]) {
        assert.deepStrictEqual(toAnyValue(value, JSON_ENCODER), {
          doubleValue: String(value),
        });
      }
      assert.strictEqual(
        JSON.stringify(
          toAnyValue([Infinity, { nested: NaN }, -Infinity, 2.5], JSON_ENCODER)
        ),
        '{"arrayValue":{"values":[{"doubleValue":"Infinity"},' +
          '{"kvlistValue":{"values":[{"key":"nested","value":{"doubleValue":"NaN"}}]}},' +
          '{"doubleValue":"-Infinity"},{"doubleValue":2.5}]}}'
      );
    });

    it('keeps non-finite doubles as numbers for protobuf', () => {
      for (const value of [NaN, Infinity, -Infinity]) {
        assert.deepStrictEqual(toAnyValue(value, PROTOBUF_ENCODER), {
          doubleValue: value,
        });
      }
    });

    // A finite number whose magnitude exceeds Number.MAX_SAFE_INTEGER cannot
    // be represented accurately as an int64, and would reach the wire as
    // intValue: 1e+300 — which a strict receiver rejects together with the
    // rest of the export request. These values go through the double branch.
    it('routes integer-valued numbers above MAX_SAFE_INTEGER through the double branch', () => {
      assert.deepStrictEqual(toAnyValue(1e300, JSON_ENCODER), {
        doubleValue: 1e300,
      });
      assert.deepStrictEqual(toAnyValue(1e300, PROTOBUF_ENCODER), {
        doubleValue: 1e300,
      });
      // Values within the safe integer range are still intValue.
      assert.deepStrictEqual(
        toAnyValue(Number.MAX_SAFE_INTEGER, JSON_ENCODER),
        { intValue: Number.MAX_SAFE_INTEGER }
      );
    });
  });

  describe('JSON_ENCODER.encodeUint8Array', () => {
    it('base64-encodes bytes', () => {
      assert.strictEqual(
        JSON_ENCODER.encodeUint8Array(new Uint8Array([0, 1, 2, 250, 255])),
        'AAEC+v8='
      );
    });

    it('encodes an empty array', () => {
      assert.strictEqual(JSON_ENCODER.encodeUint8Array(new Uint8Array()), '');
    });

    it('round-trips 100,000 bytes without a stack overflow', () => {
      const bytes = new Uint8Array(100_000);
      for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
      const decoded = atob(JSON_ENCODER.encodeUint8Array(bytes) as string);
      assert.strictEqual(decoded.length, bytes.length);
      assert.strictEqual(decoded.charCodeAt(99_999), 99_999 % 256);
    });
  });
});
