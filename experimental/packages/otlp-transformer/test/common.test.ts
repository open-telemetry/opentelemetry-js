/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { toAnyValue } from '../src/common/internal';
import type { HrTime } from '@opentelemetry/api';
import * as assert from 'assert';
import {
  JSON_ENCODER,
  MAX_ANY_VALUE_DEPTH,
  PROTOBUF_ENCODER,
} from '../src/common/utils';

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

    // Arrays and maps nested deeper than the limit become an empty AnyValue
    // so the serialized output stays decodable by receivers with their own
    // nesting limits, and so the recursion is bounded.
    describe('depth limit', () => {
      // Builds `levels` nested arrays with `leaf` at the innermost one.
      function nestArrays(levels: number, leaf: unknown): unknown {
        let v: unknown = leaf;
        for (let i = 0; i < levels; i++) v = [v];
        return v;
      }

      // Builds `levels` nested objects (`{a:{a:...}}`) with `leaf`.
      function nestObjects(levels: number, leaf: unknown): unknown {
        let v: unknown = leaf;
        for (let i = 0; i < levels; i++) v = { a: v };
        return v;
      }

      for (const encoder of [JSON_ENCODER, PROTOBUF_ENCODER] as const) {
        const label = encoder === JSON_ENCODER ? 'JSON' : 'protobuf';

        it(`${label}: encodes arrays at the depth limit all the way through`, () => {
          // MAX nested arrays: the array at depth MAX is still within the
          // limit, and its scalar leaf bypasses the depth check.
          const input = nestArrays(MAX_ANY_VALUE_DEPTH, 'leaf');
          let node: any = toAnyValue(input, encoder);
          for (let i = 0; i < MAX_ANY_VALUE_DEPTH; i++) {
            assert.ok(node.arrayValue, `expected arrayValue at level ${i}`);
            node = node.arrayValue.values[0];
          }
          assert.deepStrictEqual(node, { stringValue: 'leaf' });
        });

        it(`${label}: cuts arrays past the depth limit off with an empty AnyValue`, () => {
          // MAX+1 nested arrays: the array at depth MAX+1 is replaced with
          // {} before its contents are walked.
          const input = nestArrays(MAX_ANY_VALUE_DEPTH + 1, 'leaf');
          let node: any = toAnyValue(input, encoder);
          for (let i = 0; i < MAX_ANY_VALUE_DEPTH; i++) {
            node = node.arrayValue.values[0];
          }
          assert.deepStrictEqual(node, {});
        });

        it(`${label}: cuts objects past the depth limit off with an empty AnyValue`, () => {
          const input = nestObjects(MAX_ANY_VALUE_DEPTH + 1, 'leaf');
          let node: any = toAnyValue(input, encoder);
          for (let i = 0; i < MAX_ANY_VALUE_DEPTH; i++) {
            node = node.kvlistValue.values[0].value;
          }
          assert.deepStrictEqual(node, {});
        });

        it(`${label}: does not overflow the stack on very deeply nested arrays`, () => {
          const input = nestArrays(200_000, 'leaf');
          assert.doesNotThrow(() => toAnyValue(input, encoder));
        });
      }
    });
  });

  // A timestamp that throws while it is encoded, or that a receiver cannot
  // decode as fixed64, fails the export of the whole batch it is in.
  describe('encodeHrTime', () => {
    const MAX_FIXED64 = '18446744073709551615';
    const MAX_LONG_BITS = { low: 0xffffffff, high: 0xffffffff };
    const ZERO_LONG_BITS = { low: 0, high: 0 };

    it('encodes times within the fixed64 range', () => {
      assert.strictEqual(JSON_ENCODER.encodeHrTime([0, 0]), '0');
      assert.strictEqual(
        JSON_ENCODER.encodeHrTime([1_700_000_000, 123_456_789]),
        '1700000000123456789'
      );
      assert.strictEqual(
        JSON_ENCODER.encodeHrTime([18_446_744_073, 709_551_615]),
        MAX_FIXED64
      );
      assert.deepStrictEqual(
        PROTOBUF_ENCODER.encodeHrTime([18_446_744_073, 709_551_615]),
        MAX_LONG_BITS
      );
    });

    it('encodes times that are not finite as 0 instead of throwing', () => {
      const invalidDate = new Date('x').getTime();
      const times: HrTime[] = [
        [NaN, NaN],
        [invalidDate, invalidDate],
        [Infinity, NaN],
        [-Infinity, 0],
        [0, Infinity],
        [1_700_000_000, NaN],
      ];
      for (const time of times) {
        assert.strictEqual(JSON_ENCODER.encodeHrTime(time), '0');
        assert.deepStrictEqual(
          PROTOBUF_ENCODER.encodeHrTime(time),
          ZERO_LONG_BITS
        );
      }
    });

    it('encodes times before the epoch as 0', () => {
      const times: HrTime[] = [
        [-1, 0],
        [-1, 999_999_999],
        [0, -1],
        [-86_400, 0],
        [-1e300, 0],
      ];
      for (const time of times) {
        assert.strictEqual(JSON_ENCODER.encodeHrTime(time), '0');
        assert.deepStrictEqual(
          PROTOBUF_ENCODER.encodeHrTime(time),
          ZERO_LONG_BITS
        );
      }
    });

    it('clamps times after the fixed64 range to its maximum', () => {
      const times: HrTime[] = [
        [18_446_744_073, 709_551_616],
        [18_446_744_074, 0],
        // 9999-12-31T00:00:00Z
        [253_402_214_400, 0],
        [1e300, 0],
        [Number.MAX_VALUE, 999_999_999],
      ];
      for (const time of times) {
        assert.strictEqual(JSON_ENCODER.encodeHrTime(time), MAX_FIXED64);
        assert.deepStrictEqual(
          PROTOBUF_ENCODER.encodeHrTime(time),
          MAX_LONG_BITS
        );
      }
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
