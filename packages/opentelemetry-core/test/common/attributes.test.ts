/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Attributes } from '@opentelemetry/api';
import * as assert from 'assert';
import {
  AddAttributeDecision,
  cleanAttributes,
  cleanSimpleAttributes,
  isAnyValue,
  isAttributeValue,
  isSimpleAttributeValue,
  maybeAddAttribute,
  maybeAddSimpleAttribute,
  sanitizeAttributes,
} from '../../src/common/attributes';

describe('attributes', () => {
  describe('isAttributeValue (deprecated)', () => {
    it('should allow primitive values', () => {
      assert.ok(isAttributeValue(0));
      assert.ok(isAttributeValue(true));
      assert.ok(isAttributeValue('str'));
    });

    it('should not allow objects', () => {
      assert.ok(!isAttributeValue({}));
    });

    it('should allow homogeneous arrays', () => {
      assert.ok(isAttributeValue([]));
      assert.ok(isAttributeValue([0, 1, 2]));
      assert.ok(isAttributeValue([true, false, true]));
      assert.ok(isAttributeValue(['str1', 'str2', 'str3']));
    });

    it('should allow homogeneous arrays with null values', () => {
      assert.ok(isAttributeValue([null]));
      assert.ok(isAttributeValue([0, null, 2]));
      assert.ok(isAttributeValue([true, null, true]));
      assert.ok(isAttributeValue(['str1', undefined, 'str3']));
    });

    it('should not allow heterogeneous arrays', () => {
      assert.ok(!isAttributeValue([0, false, 2]));
      assert.ok(!isAttributeValue([true, 'false', true]));
      assert.ok(!isAttributeValue(['str1', 2, 'str3']));
    });

    it('should not allow arrays of objects or nested arrays', () => {
      assert.ok(!isAttributeValue([{}]));
      assert.ok(!isAttributeValue([[]]));
    });
  });

  describe('sanitizeAttributes (deprecated)', () => {
    it('should remove invalid fields', () => {
      const attributes = sanitizeAttributes({
        str: 'string',
        num: 0,
        bool: false,
        object: {},
        arrStr: ['str1', null, 'str2'],
        arrNum: [0, null, 1],
        arrBool: [false, undefined, true],
        mixedArr: [0, false],
      });

      assert.deepStrictEqual(attributes, {
        str: 'string',
        num: 0,
        bool: false,
        arrStr: ['str1', null, 'str2'],
        arrNum: [0, null, 1],
        arrBool: [false, undefined, true],
      });
    });

    it('should copy the input', () => {
      const inp = {
        str: 'unmodified',
        arr: ['unmodified'],
      };

      const attributes = sanitizeAttributes(inp);

      inp.str = 'modified';
      inp.arr[0] = 'modified';

      assert.strictEqual(attributes.str, 'unmodified');
      assert.ok(Array.isArray(attributes.arr));
      assert.strictEqual(attributes.arr[0], 'unmodified');
    });
  });

  // Build an input attributes argument with all sorts of edge cases.
  const attrTypesSimple: any = {
    a01_Str: 'strVal',
    a02_Bool: true,
    a03_BoolFalse: false,
    a04_Int: 42,
    a05_Float: 3.141,

    a06_ArrayOfNums: [1, 2.5, 3.141],
    a07_ArrayOfStrings: ['a', 'b', 'c'],
    // Allowing null/undefined in "homogeneous" arrays, see https://github.com/open-telemetry/opentelemetry-js/pull/1488
    a08_ArrayOfStringsWithNullsUndefineds: ['a', null, 'c', undefined, 'e'],

    // Float edge cases
    a09_NaN: NaN,
    a10_Infinity: Infinity,
    a11_NegativeInfinity: -Infinity,
  };

  const attrTypesExtended: any = {
    a12_ArrayMixed: [1, 'b', null, { val: 'four' }],
    a13_Obj: { spam: 'eggs', foo: ['bar'] },
    a15_Uint8Array: new Uint8Array([104, 101, 108, 108, 111]), // 'hello' ords
    a16_Null: null,
  };
  // `a_MultipleRefs*` refs the same obj more than once, but is *not* a cycle.
  const a_ObjToRef = { an: 'obj' };
  const a_ArrayToRef = ['an', 'array'];
  attrTypesExtended.a_MultipleRefsObj = [a_ObjToRef, a_ObjToRef];
  attrTypesExtended.a_MultipleRefsObj2 = { a: a_ObjToRef, b: a_ObjToRef };
  attrTypesExtended.a_MultipleRefsArray = [a_ArrayToRef, a_ArrayToRef];

  // Some attribute values are *accepted* as AnyValue, but are changed by
  // a `cleanAttributes`.
  const attrTypesExtendedChangedByClean: any = {
    a14_ObjWithUndefinedProps: { spam: 'eggs', anUndefined: undefined },
  };
  const attrTypesExtendedChangedByClean_After: any = {
    a14_ObjWithUndefinedProps: { spam: 'eggs' },
  };

  const attrTypesDroppedSilently: any = {
    a17_Undefined: undefined,
    [Symbol.for('a18_SymbolFor')]: 'strVal',
    [Symbol('a19_Symbol')]: 'strVal',
  };

  const circleA: any = { circleA: 1 };
  const circleB: any = { circleB: 2 };
  circleA.circleB = circleB;
  circleB.circleA = circleA;
  const attrTypesDroppedWithWarning: any = {
    a20_ArrayWithFuncSymbol: [1, () => {}, 3, Symbol('six'), 4],
    a21_Func: () => {},
    a22_Uint32Array: new Uint32Array([1, 2, 3]),
    a23_BigInt: 1152921504606846976n, // less than 2**64, bigger than MAX_SAFE_INTEGER
    a24_BigInt64Array: new BigInt64Array([1n, 2n, 3n]),
    a25_CircularRef: circleA,
  };

  const allTheAttrTypes: any = {
    ...attrTypesSimple,
    ...attrTypesExtended,
    ...attrTypesExtendedChangedByClean,
    ...attrTypesDroppedSilently,
    ...attrTypesDroppedWithWarning,
  };

  const NO_ATTR_LIMITS = {
    attributeCountLimit: Infinity,
    attributeValueLengthLimit: Infinity,
  };

  describe('isAnyValue', () => {
    for (const [k, v] of Object.entries({
      ...attrTypesSimple,
      ...attrTypesExtended,
      ...attrTypesExtendedChangedByClean,
    })) {
      it(`${k} -> true`, () => {
        assert.equal(isAnyValue(v), true);
      });
    }

    for (const [k, v] of Object.entries({
      ...attrTypesDroppedSilently,
      ...attrTypesDroppedWithWarning,
    })) {
      it(`${k} -> false`, () => {
        assert.equal(isAnyValue(v), false);
      });
    }
  });

  describe('attribute value depth limit', () => {
    const DEPTH_LIMIT = 64;

    // Returns `levels` nested arrays (`[[[...]]]`) or objects (`{a:{a:{...}}}`)
    // with `leaf` as the only entry of the innermost one.
    function nest(
      kind: 'array' | 'object',
      levels: number,
      leaf?: unknown
    ): any {
      let val = leaf;
      for (let i = 0; i < levels; i++) {
        if (kind === 'array') {
          val = val === undefined ? [] : [val];
        } else {
          val = val === undefined ? {} : { a: val };
        }
      }
      return val;
    }

    // Returns the value `levels` levels into `val`.
    function descend(val: any, levels: number): unknown {
      for (let i = 0; i < levels; i++) {
        val = Array.isArray(val) ? val[0] : val.a;
      }
      return val;
    }

    for (const kind of ['array', 'object'] as const) {
      it(`keeps ${kind}s nested up to the limit`, () => {
        const value = nest(kind, DEPTH_LIMIT, 'leaf');
        assert.equal(isAnyValue(value), true);

        const { attributes, droppedAttributesCount } = cleanAttributes(
          { value },
          NO_ATTR_LIMITS
        );
        assert.deepStrictEqual(attributes, { value });
        assert.equal(droppedAttributesCount, 0);
      });

      it(`replaces ${kind}s nested deeper than the limit with null`, () => {
        const value = nest(kind, DEPTH_LIMIT + 1, 'leaf');
        const expected = nest(kind, DEPTH_LIMIT, null);
        assert.equal(isAnyValue(value), true);

        const { attributes, droppedAttributesCount } = cleanAttributes(
          { value },
          NO_ATTR_LIMITS
        );
        assert.deepStrictEqual(attributes, { value: expected });
        assert.equal(droppedAttributesCount, 0);

        const added: Attributes = {};
        const decision = maybeAddAttribute({
          key: 'value',
          value,
          attributes: added,
          limits: NO_ATTR_LIMITS,
          currentAttributesCount: 0,
        });
        assert.equal(decision, AddAttributeDecision.ADD_NEW);
        assert.deepStrictEqual(added, { value: expected });
      });

      it(`does not overflow the stack on very deeply nested ${kind}s`, () => {
        // Far more levels than fit on the call stack with one or more frames
        // per level.
        const value = nest(kind, 200_000);
        assert.equal(isAnyValue(value), true);

        const { attributes, droppedAttributesCount } = cleanAttributes(
          { value, other: 'kept' },
          NO_ATTR_LIMITS
        );
        assert.equal(droppedAttributesCount, 0);
        assert.strictEqual(attributes?.other, 'kept');
        assert.strictEqual(descend(attributes?.value, DEPTH_LIMIT), null);

        const added: Attributes = {};
        const decision = maybeAddAttribute({
          key: 'value',
          value,
          attributes: added,
          limits: NO_ATTR_LIMITS,
          currentAttributesCount: 0,
        });
        assert.equal(decision, AddAttributeDecision.ADD_NEW);
        assert.strictEqual(descend(added.value, DEPTH_LIMIT), null);
      });
    }

    it('keeps scalars and byte arrays at the deepest level', () => {
      const bytes = new Uint8Array([1, 2, 3]);
      const value = nest('array', DEPTH_LIMIT - 1, [1, 'two', true, bytes]);
      const { attributes } = cleanAttributes({ value }, NO_ATTR_LIMITS);
      assert.deepStrictEqual(attributes, { value });
    });

    it('still rejects invalid values and cycles within the limit', () => {
      assert.equal(isAnyValue(nest('array', DEPTH_LIMIT, () => {})), false);
      assert.equal(isAnyValue(nest('object', DEPTH_LIMIT, 1n)), false);
      assert.equal(
        isAnyValue(nest('array', DEPTH_LIMIT - 1, new Date())),
        false
      );
      const circle: any = nest('array', DEPTH_LIMIT - 1);
      (descend(circle, DEPTH_LIMIT - 2) as unknown[]).push(circle);
      assert.equal(isAnyValue(circle), false);
    });
  });

  describe('isSimpleAttributeValue', () => {
    for (const [k, v] of Object.entries(attrTypesSimple)) {
      it(`${k} -> true`, () => {
        assert.equal(isSimpleAttributeValue(v), true);
      });
    }

    for (const [k, v] of Object.entries({
      ...attrTypesExtended,
      ...attrTypesExtendedChangedByClean,
      ...attrTypesDroppedSilently,
      ...attrTypesDroppedWithWarning,
    })) {
      it(`${k} -> false`, () => {
        assert.equal(isSimpleAttributeValue(v), false);
      });
    }
  });

  describe('cleanAttributes', () => {
    it('should remove invalid fields', () => {
      const { attributes, droppedAttributesCount } = cleanAttributes(
        allTheAttrTypes,
        NO_ATTR_LIMITS
      );

      assert.deepStrictEqual(attributes, {
        ...attrTypesSimple,
        ...attrTypesExtended,
        ...attrTypesExtendedChangedByClean_After,
      });
      assert.equal(
        droppedAttributesCount,
        Object.keys(attrTypesDroppedWithWarning).length
      );
    });

    it('should copy the input', () => {
      const inp = {
        str: 'unmodified',
        arr: ['unmodified'],
        obj: { key: 'unmodified' },
      };
      const { attributes } = cleanAttributes(inp, NO_ATTR_LIMITS);

      inp.str = 'modified';
      inp.arr[0] = 'modified';
      inp.obj.key = 'modified';

      assert.ok(attributes !== undefined);
      assert.strictEqual(attributes.str, 'unmodified');
      assert.ok(Array.isArray(attributes.arr));
      assert.strictEqual(attributes.arr[0], 'unmodified');
      assert.strictEqual((attributes as any).obj.key, 'unmodified');
    });

    // https://opentelemetry.io/docs/specs/otel/common/#attribute-limits
    it('handles attributeCountLimit', () => {
      const { attributes, droppedAttributesCount } = cleanAttributes(
        { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 },
        {
          attributeCountLimit: 5,
          attributeValueLengthLimit: Infinity,
        }
      );

      assert.deepEqual(attributes, { a: 1, b: 2, c: 3, d: 4, e: 5 });
      assert.equal(droppedAttributesCount, 2);
    });

    it('attributeCountLimit does not apply to arrays and nested objs', () => {
      const { attributes, droppedAttributesCount } = cleanAttributes(
        { arr: [1, 2, 3, 4, 5], obj: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 } },
        {
          attributeCountLimit: 3,
          attributeValueLengthLimit: Infinity,
        }
      );

      assert.deepEqual(attributes, {
        arr: [1, 2, 3, 4, 5],
        obj: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 },
      });
      assert.equal(droppedAttributesCount, 0);
    });

    // https://opentelemetry.io/docs/specs/otel/common/#attribute-limits
    it('handles attributeValueLengthLimit', () => {
      const { attributes, droppedAttributesCount } = cleanAttributes(
        {
          str: 'abcdefghij', // truncate
          uint8Array: new Uint8Array([104, 101, 108, 108, 111]), // truncate
          recursive: [
            'abcdefghij', // truncate
            {
              str: 'abcdefghij', // truncate
              uint8Array: new Uint8Array([104, 101, 108, 108, 111]), // truncate
            },
            3,
            4,
            5,
          ],
          // Not truncated:
          num: 123456789,
          arr: [1, 2, 3, 4, 5],
          obj: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 },
        },
        {
          attributeCountLimit: Infinity,
          attributeValueLengthLimit: 3,
        }
      );

      assert.deepEqual(attributes, {
        str: 'abc',
        uint8Array: new Uint8Array([104, 101, 108]),
        recursive: [
          'abc',
          {
            str: 'abc',
            uint8Array: new Uint8Array([104, 101, 108]),
          },
          3,
          4,
          5,
        ],
        // Not truncated:
        num: 123456789,
        arr: [1, 2, 3, 4, 5],
        obj: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6 },
      });
      assert.equal(droppedAttributesCount, 0);
    });

    it('applies attributeValueLengthLimit at the boundary', () => {
      const { attributes, droppedAttributesCount } = cleanAttributes(
        { short: 'ab', exact: 'abc', long: 'abcd', num: 123456, bool: true },
        { attributeCountLimit: Infinity, attributeValueLengthLimit: 3 }
      );

      assert.deepStrictEqual(attributes, {
        short: 'ab',
        exact: 'abc',
        long: 'abc',
        num: 123456,
        bool: true,
      });
      assert.equal(droppedAttributesCount, 0);
    });

    it('truncates strings by UTF-16 code unit', () => {
      const { attributes } = cleanAttributes(
        {
          ascii: 'x'.repeat(40),
          cjk: '\u4f60\u597d'.repeat(20),
          // The limit falls between the two halves of the last emoji.
          surrogates: 'a' + '\u{1f600}'.repeat(20),
        },
        { attributeCountLimit: Infinity, attributeValueLengthLimit: 20 }
      );

      assert.deepStrictEqual(attributes, {
        ascii: 'x'.repeat(20),
        cjk: '\u4f60\u597d'.repeat(10),
        surrogates: 'a' + '\u{1f600}'.repeat(9) + '\ud83d',
      });
    });

    it('ignores a non-positive attributeValueLengthLimit', () => {
      const { attributes, droppedAttributesCount } = cleanAttributes(
        { str: 'abcdef' },
        { attributeCountLimit: Infinity, attributeValueLengthLimit: 0 }
      );

      assert.deepStrictEqual(attributes, { str: 'abcdef' });
      assert.equal(droppedAttributesCount, 0);
    });
  });

  describe('cleanSimpleAttributes', () => {
    it('should remove invalid fields', () => {
      const { attributes, droppedAttributesCount } = cleanSimpleAttributes(
        allTheAttrTypes,
        NO_ATTR_LIMITS
      );

      assert.deepStrictEqual(attributes, attrTypesSimple);
      assert.equal(
        droppedAttributesCount,
        Object.keys(attrTypesExtended).length +
          Object.keys(attrTypesExtendedChangedByClean).length +
          Object.keys(attrTypesDroppedWithWarning).length
      );
    });

    it('should copy the input', () => {
      const inp = {
        str: 'unmodified',
        arr: ['unmodified'],
      };
      const { attributes } = cleanSimpleAttributes(inp, NO_ATTR_LIMITS);

      inp.str = 'modified';
      inp.arr[0] = 'modified';

      assert.ok(attributes !== undefined);
      assert.strictEqual(attributes.str, 'unmodified');
      assert.ok(Array.isArray(attributes.arr));
      assert.strictEqual(attributes.arr[0], 'unmodified');
    });

    // https://opentelemetry.io/docs/specs/otel/common/#attribute-limits
    it('handles attributeCountLimit', () => {
      const { attributes, droppedAttributesCount } = cleanSimpleAttributes(
        { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 },
        {
          attributeCountLimit: 5,
          attributeValueLengthLimit: Infinity,
        }
      );

      assert.deepEqual(attributes, { a: 1, b: 2, c: 3, d: 4, e: 5 });
      assert.equal(droppedAttributesCount, 2);
    });

    it('attributeCountLimit does not apply to arrays', () => {
      const { attributes, droppedAttributesCount } = cleanSimpleAttributes(
        { arr: [1, 2, 3, 4, 5] },
        {
          attributeCountLimit: 3,
          attributeValueLengthLimit: Infinity,
        }
      );

      assert.deepEqual(attributes, { arr: [1, 2, 3, 4, 5] });
      assert.equal(droppedAttributesCount, 0);
    });

    // https://opentelemetry.io/docs/specs/otel/common/#attribute-limits
    it('handles attributeValueLengthLimit', () => {
      const { attributes, droppedAttributesCount } = cleanSimpleAttributes(
        {
          str: 'abcdefghij',
          recursive: ['abcdefghij', 'b', 'c', 'd', 'e'],
        },
        {
          attributeCountLimit: Infinity,
          attributeValueLengthLimit: 3,
        }
      );

      assert.deepEqual(attributes, {
        str: 'abc',
        recursive: ['abc', 'b', 'c', 'd', 'e'],
      });
      assert.equal(droppedAttributesCount, 0);
    });
  });

  describe('maybeAddAttribute', () => {
    it('DROP_UNDEFINED', () => {
      const attributes = { foo: 'bar' };
      const decision = maybeAddAttribute({
        key: 'spam',
        value: undefined,
        attributes,
        limits: NO_ATTR_LIMITS,
        currentAttributesCount: Object.keys(attributes).length,
      });

      assert.deepStrictEqual(attributes, { foo: 'bar' });
      assert.equal(decision, AddAttributeDecision.DROP_UNDEFINED);
    });

    for (const [k, v] of Object.entries(attrTypesDroppedWithWarning)) {
      it(`${k} -> DROP_INVALID`, () => {
        const attributes = { foo: 'bar' };
        const decision = maybeAddAttribute({
          key: 'spam',
          value: v,
          attributes,
          limits: NO_ATTR_LIMITS,
          currentAttributesCount: Object.keys(attributes).length,
        });
        assert.equal(decision, AddAttributeDecision.DROP_INVALID);
      });
    }

    it('DROP_LIMIT_REACHED', () => {
      const attributes = { a: 1, b: 2, c: 3 };
      const decision = maybeAddAttribute({
        key: 'spam',
        value: 'eggs',
        attributes,
        limits: {
          attributeCountLimit: 3,
          attributeValueLengthLimit: Infinity,
        },
        currentAttributesCount: Object.keys(attributes).length,
      });

      assert.deepStrictEqual(attributes, { a: 1, b: 2, c: 3 });
      assert.equal(decision, AddAttributeDecision.DROP_LIMIT_REACHED);
    });

    for (const [k, v] of Object.entries({
      ...attrTypesSimple,
      ...attrTypesExtended,
      ...attrTypesExtendedChangedByClean,
    })) {
      it(`ADD_NEW ${k}`, () => {
        const attributes = { a: 1, b: 2 };
        const decision = maybeAddAttribute({
          key: k,
          value: v,
          attributes,
          limits: {
            attributeCountLimit: 3,
            attributeValueLengthLimit: Infinity,
          },
          currentAttributesCount: Object.keys(attributes).length,
        });

        const expectedV =
          k in attrTypesExtendedChangedByClean
            ? attrTypesExtendedChangedByClean_After[k]
            : v;
        assert.deepStrictEqual(attributes, { a: 1, b: 2, [k]: expectedV });
        assert.equal(decision, AddAttributeDecision.ADD_NEW);
      });
    }

    it('ADD_OVERWRITE_EXISTING', () => {
      const attributes = { a: 1, b: 2 };
      const decision = maybeAddAttribute({
        key: 'b',
        value: 'eggs',
        attributes,
        limits: {
          attributeCountLimit: 3,
          attributeValueLengthLimit: Infinity,
        },
        currentAttributesCount: Object.keys(attributes).length,
      });

      assert.deepStrictEqual(attributes, { a: 1, b: 'eggs' });
      assert.equal(decision, AddAttributeDecision.ADD_OVERWRITE_EXISTING);
    });

    it('applies attributeValueLengthLimit to strings', () => {
      const attributes: Attributes = {};
      const limits = { attributeCountLimit: 10, attributeValueLengthLimit: 3 };
      for (const [key, value] of Object.entries({
        short: 'ab',
        exact: 'abc',
        long: 'abcdef',
        num: 123456,
        bool: true,
      })) {
        const decision = maybeAddAttribute({
          key,
          value,
          attributes,
          limits,
          currentAttributesCount: Object.keys(attributes).length,
        });
        assert.equal(decision, AddAttributeDecision.ADD_NEW);
      }

      assert.deepStrictEqual(attributes, {
        short: 'ab',
        exact: 'abc',
        long: 'abc',
        num: 123456,
        bool: true,
      });
    });

    it('ignores a non-positive attributeValueLengthLimit', () => {
      const attributes: Attributes = {};
      const decision = maybeAddAttribute({
        key: 'str',
        value: 'abcdef',
        attributes,
        limits: { attributeCountLimit: 10, attributeValueLengthLimit: 0 },
        currentAttributesCount: 0,
      });

      assert.deepStrictEqual(attributes, { str: 'abcdef' });
      assert.equal(decision, AddAttributeDecision.ADD_NEW);
    });
  });

  describe('maybeAddSimpleAttribute', () => {
    it('DROP_UNDEFINED', () => {
      const attributes = { foo: 'bar' };
      const decision = maybeAddSimpleAttribute({
        key: 'spam',
        value: undefined,
        attributes,
        limits: NO_ATTR_LIMITS,
        currentAttributesCount: Object.keys(attributes).length,
      });

      assert.deepStrictEqual(attributes, { foo: 'bar' });
      assert.equal(decision, AddAttributeDecision.DROP_UNDEFINED);
    });

    for (const [k, v] of Object.entries({
      ...attrTypesDroppedWithWarning,
      ...attrTypesExtended,
      ...attrTypesExtendedChangedByClean,
    })) {
      it(`${k} -> DROP_INVALID`, () => {
        const attributes = { foo: 'bar' };
        const decision = maybeAddSimpleAttribute({
          key: 'spam',
          value: v,
          attributes,
          limits: NO_ATTR_LIMITS,
          currentAttributesCount: Object.keys(attributes).length,
        });
        assert.equal(decision, AddAttributeDecision.DROP_INVALID);
      });
    }

    it('DROP_LIMIT_REACHED', () => {
      const attributes = { a: 1, b: 2, c: 3 };
      const decision = maybeAddSimpleAttribute({
        key: 'spam',
        value: 'eggs',
        attributes,
        limits: {
          attributeCountLimit: 3,
          attributeValueLengthLimit: Infinity,
        },
        currentAttributesCount: Object.keys(attributes).length,
      });

      assert.deepStrictEqual(attributes, { a: 1, b: 2, c: 3 });
      assert.equal(decision, AddAttributeDecision.DROP_LIMIT_REACHED);
    });

    for (const [k, v] of Object.entries(attrTypesSimple)) {
      it(`ADD_NEW ${k}`, () => {
        const attributes = { a: 1, b: 2 };
        const decision = maybeAddSimpleAttribute({
          key: k,
          value: v,
          attributes,
          limits: {
            attributeCountLimit: 3,
            attributeValueLengthLimit: Infinity,
          },
          currentAttributesCount: Object.keys(attributes).length,
        });

        assert.deepStrictEqual(attributes, { a: 1, b: 2, [k]: v });
        assert.equal(decision, AddAttributeDecision.ADD_NEW);
      });
    }

    it('ADD_OVERWRITE_EXISTING', () => {
      const attributes = { a: 1, b: 2 };
      const decision = maybeAddSimpleAttribute({
        key: 'b',
        value: 'eggs',
        attributes,
        limits: {
          attributeCountLimit: 3,
          attributeValueLengthLimit: Infinity,
        },
        currentAttributesCount: Object.keys(attributes).length,
      });

      assert.deepStrictEqual(attributes, { a: 1, b: 'eggs' });
      assert.equal(decision, AddAttributeDecision.ADD_OVERWRITE_EXISTING);
    });
  });
});
