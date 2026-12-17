/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * OTel JS attributes handling utilities.
 *
 * In earlier OTel spec versions, attributes (e.g. on spans) were restricted
 * to a relatively "simple" set of allowed types:
 * - scalar values: string, number, boolean
 * - homogeneous array of scalar values
 *
 * OTEP 4485 defined a wider, extended, more *complex* set of types, adding:
 * - byte arrays (Uint8Array in JS)
 * - heterogenous arrays
 * - key/value-mappings (`KeyValueList` in proto, a plain `object` in JS)
 *
 * OTel SDKs "MUST" or "MAY" support for attributes, depending.
 * See https://github.com/open-telemetry/opentelemetry-specification/blob/main/oteps/4485-extending-attributes-to-support-complex-values.md#sdk
 *
 * In OTel JS SDK 3.0 and `@opentelemetry/api@1.10.0` support was added
 * for those extended attributes types. The `api` was updated to accept
 * TypeScript type `unknown` for attribute values via:
 *    type AnyValue = unknown;
 *
 * The intent is that users of the `api` can (and will, this is JavaScript)
 * pass whatever types as attribute values. SDK implementations need to handle
 * API users passing in extended attribute types.
 * Two options:
 *
 * 1. Support the "simple" set of types. Use `cleanSimpleAttributes()` and
 *    `maybeAddSimpleAttribute()`. (Or use `sanitizeAttributes()`, kept for
 *    backward compatibility.)
 * 2. Support the extended types. Use `cleanAttributes()`, `isAnyValue()`, and
 *    `maybeAddAttribute()`; and test the SDK implementation with newer
 *    attribute value types.
 */

import type { AnyValue, Attributes } from '@opentelemetry/api';
import { diag } from '@opentelemetry/api';

/**
 * A simpler attribute value with limited supported types.
 * This is the set of types that `Attributes` supported in versions of
 * `@opentelemetry/api` before v1.10.0.
 */
type SimpleAttributeValue =
  | string
  | number
  | boolean
  | Array<null | undefined | string>
  | Array<null | undefined | number>
  | Array<null | undefined | boolean>;

export enum AddAttributeDecision {
  DROP_UNDEFINED = 0,
  DROP_INVALID = 1,
  DROP_LIMIT_REACHED = 2,
  ADD_NEW = 3,
  ADD_OVERWRITE_EXISTING = 4,
}

export type AttributeLimits = {
  attributeCountLimit: number;
  attributeValueLengthLimit: number;
  /**
   * Maximum allowed depth for array and map attribute values.
   * Depth starts at 1 for the top-level attribute value and increments when
   * descending into an array element or map value. An array or map beyond the
   * limit is replaced with an empty value (`null`).
   * Defaults to 64. A negative value or `Infinity` disables depth limiting.
   */
  attributeValueDepthLimit?: number;
};

/**
 * The maximum depth of nested arrays and maps in an attribute value. Depth
 * starts at 1 for the top-level attribute value and increments when descending
 * into array elements or map values. Array or map values deeper than the limit
 * are replaced with an empty value (`null`).
 */
const ATTRIBUTE_VALUE_DEPTH_LIMIT = 64;

// https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/#attribute-limits
const DEFAULT_ATTRIBUTE_LIMITS: AttributeLimits = {
  attributeCountLimit: 128,
  attributeValueLengthLimit: Infinity,
  attributeValueDepthLimit: ATTRIBUTE_VALUE_DEPTH_LIMIT,
};

function resolveDepthLimit(limit?: number): number {
  if (limit === undefined) {
    return ATTRIBUTE_VALUE_DEPTH_LIMIT;
  }
  if (limit < 0 || Number.isNaN(limit)) {
    return Infinity;
  }
  return limit;
}

type MaybeAddAttributeOpts = {
  key: string;
  value: AnyValue;
  attributes: Attributes;
  limits: AttributeLimits;
  currentAttributesCount: number;
};

/**
 * Maybe add the `key`/`val` attribute to the given `attributes`.
 * - "Maybe" because this ensures the `key` is valid (the string is not empty),
 *   the `val` is an accepted spec AnyValue type (see `isAnyValue` below),
 *   and the attribute does not need to be dropped because of a count limit.
 *   Note that the TypeScript `AnyValue` type is *looser* than the spec
 *   `AnyValue`.
 * - This also applies attribute count and value length limits.
 * - This returns an `AddAttributeDecision` enum value indicating whether,
 *   why, and how the attribute was added. This can be relevant for the
 *   caller updating metrics (e.g. `droppedAttributesCount`).
 */
export function maybeAddAttribute(
  opts: MaybeAddAttributeOpts
): AddAttributeDecision {
  const depthLimit = resolveDepthLimit(opts.limits.attributeValueDepthLimit);
  return maybeAddAttributeInternal(
    opts,
    v => isAnyValueWithDepthLimit(v, depthLimit),
    depthLimit
  );
}

/**
 * A version of `maybeAddAttribute` that limits allowed attribute value
 * types to "simple" types (`SimpleAttributeValue`).
 */
export function maybeAddSimpleAttribute(
  opts: MaybeAddAttributeOpts
): AddAttributeDecision {
  const depthLimit = resolveDepthLimit(opts.limits.attributeValueDepthLimit);
  return maybeAddAttributeInternal(opts, isSimpleAttributeValue, depthLimit);
}

function maybeAddAttributeInternal(
  opts: MaybeAddAttributeOpts,
  isValidValue: (value: unknown) => boolean,
  depthLimit: number
): AddAttributeDecision {
  if (opts.value === undefined) {
    // Silently drop undefined values.
    return AddAttributeDecision.DROP_UNDEFINED;
  }

  if (opts.key.length === 0) {
    diag.warn(`Invalid attribute key: ${opts.key}`);
    return AddAttributeDecision.DROP_INVALID;
  }

  const isNewKey = !Object.hasOwn(opts.attributes, opts.key);
  if (
    isNewKey &&
    opts.currentAttributesCount >= opts.limits.attributeCountLimit
  ) {
    return AddAttributeDecision.DROP_LIMIT_REACHED;
  }

  const value = opts.value;
  let attributeValueLengthLimit = opts.limits.attributeValueLengthLimit;
  if (
    attributeValueLengthLimit > 0 &&
    (typeof value === 'number' ||
      typeof value === 'boolean' ||
      (typeof value === 'string' && value.length <= attributeValueLengthLimit))
  ) {
    // Fast path for primitives that need no validation, copy, or truncation.
    opts.attributes[opts.key] = value;
    return isNewKey
      ? AddAttributeDecision.ADD_NEW
      : AddAttributeDecision.ADD_OVERWRITE_EXISTING;
  }

  if (!isValidValue(value)) {
    diag.warn(`Invalid attribute value set for key: ${opts.key}`);
    return AddAttributeDecision.DROP_INVALID;
  }

  if (attributeValueLengthLimit <= 0) {
    diag.warn(
      `Invalid attributeValueLengthLimit: must be positive, got ${attributeValueLengthLimit} (ignoring)`
    );
    attributeValueLengthLimit = Infinity;
  }
  opts.attributes[opts.key] = copyAndTruncAnyValue(
    opts.value,
    attributeValueLengthLimit,
    depthLimit
  );
  if (isNewKey) {
    return AddAttributeDecision.ADD_NEW;
  }
  return AddAttributeDecision.ADD_OVERWRITE_EXISTING;
}

/**
 * Clean a given set of attributes.
 * - `undefined` values, at the top-level and properties of nested objects,
 *   are silently dropped
 * - invalid attribute value types are removed, with a warning
 * - attribute count and value length *limits* are applied
 *
 * The call signature is meant to make it ergonomic for creating SDK things
 * that take `attributes` and `droppedAttributesCount` arguments, e.g.:
 *    this.links({
 *      context: opts.context,
 *      ...cleanAttributes(opts.attributes, attributeLimits)
 *    });
 *
 * If the given `inAttributes` is undefined, then the properties in the
 * return value will be undefined.
 */
export function cleanAttributes(
  inAttributes: unknown,
  limits: AttributeLimits
): {
  attributes?: Attributes;
  droppedAttributesCount?: number;
} {
  const depthLimit = resolveDepthLimit(limits.attributeValueDepthLimit);
  return cleanAttributesInternal(
    inAttributes,
    limits,
    v => isAnyValueWithDepthLimit(v, depthLimit),
    depthLimit
  );
}

/**
 * A version of `cleanAttributes` that limits allowed attribute value types to
 * "simple" types (`SimpleAttributeValue`).
 */
export function cleanSimpleAttributes(
  inAttributes: unknown,
  limits: AttributeLimits
): {
  attributes?: Attributes;
  droppedAttributesCount?: number;
} {
  const depthLimit = resolveDepthLimit(limits.attributeValueDepthLimit);
  return cleanAttributesInternal(
    inAttributes,
    limits,
    isSimpleAttributeValue,
    depthLimit
  );
}

function cleanAttributesInternal(
  inAttributes: unknown,
  limits: AttributeLimits,
  isValidValue: (value: unknown) => boolean,
  depthLimit: number
): {
  attributes?: Attributes;
  droppedAttributesCount?: number;
} {
  if (typeof inAttributes !== 'object' || inAttributes == null) {
    return {};
  }

  const attributes: Attributes = {};
  let droppedAttributesCount = 0;

  let attributeValueLengthLimit = limits.attributeValueLengthLimit;
  if (attributeValueLengthLimit <= 0) {
    diag.warn(
      `Invalid attributeValueLengthLimit: must be positive, got ${attributeValueLengthLimit} (ignoring)`
    );
    attributeValueLengthLimit = Infinity;
  }

  let count = 0;
  const obj = inAttributes as Record<string, unknown>;
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const val = obj[key];
    if (val === undefined) {
      // Silently drop undefined values.
      continue;
    }
    if (count >= limits.attributeCountLimit) {
      droppedAttributesCount++;
      continue;
    }
    if (key.length === 0) {
      diag.warn(`Invalid attribute key: ${key}`);
      droppedAttributesCount++;
      continue;
    }
    if (
      typeof val === 'number' ||
      typeof val === 'boolean' ||
      (typeof val === 'string' && val.length <= attributeValueLengthLimit)
    ) {
      // Fast path for primitives that need no validation, copy, or truncation.
      attributes[key] = val;
      count++;
      continue;
    }
    if (!isValidValue(val)) {
      diag.warn(`Invalid attribute value set for key: ${key}`);
      droppedAttributesCount++;
      continue;
    }
    attributes[key] = copyAndTruncAnyValue(
      val,
      attributeValueLengthLimit,
      depthLimit
    );
    count++;
  }

  return { attributes, droppedAttributesCount };
}

/**
 * Returns true iff the given value is a supported AnyValue per
 * https://opentelemetry.io/docs/specs/otel/common/#anyvalue
 *
 * - Primitives/scalars: string, boolean, number
 *   (Note that this *excludes* BigInt and Symbol)
 * - Byte arrays (Uint8Array, Buffer)
 * - Arrays of AnyValue (heterogeneous arrays allowed)
 * - Maps from string to AnyValue (nested objects)
 * - Empty values (null)
 *
 * Notes:
 * - `undefined` is *not* considered an AnyValue.
 *
 * @param val
 * @returns true if the value is a valid AnyValue, false otherwise
 */
export function isAnyValue(val: unknown): boolean {
  return isAnyValueWithDepthLimit(val, ATTRIBUTE_VALUE_DEPTH_LIMIT);
}

type ValidationFrame =
  { exit: false; obj: object; depth: number } | { exit: true; obj: object };

function isPlainObject(val: object): boolean {
  const obj = val as Record<string, unknown>;
  return obj.constructor === Object || obj.constructor === undefined;
}

function isPrimitiveOrByteArray(val: unknown): boolean | undefined {
  // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/typeof#description
  switch (typeof val) {
    case 'undefined':
    case 'bigint':
    case 'symbol':
    case 'function':
      return false;
    case 'string':
    case 'number':
    case 'boolean':
      return true;
    case 'object':
      if (val === null || val instanceof Uint8Array) {
        return true;
      }
      return undefined;
    default:
      // JavaScript added a new primitive type!?
      // Default to *not* supporting this new type as an AnyValue.
      return false;
  }
}

function pushValidChildOrCheck(
  childVal: unknown,
  childDepth: number,
  depthLimit: number,
  stack: ValidationFrame[]
): boolean {
  if (childVal === undefined) {
    return true;
  }
  const quick = isPrimitiveOrByteArray(childVal);
  if (quick !== undefined) {
    return quick;
  }
  const child = childVal as object;
  if (!Array.isArray(child) && !isPlainObject(child)) {
    return false;
  }
  // Containers nested deeper than the limit are not walked:
  // `copyAndTruncAnyValue` replaces them with an empty value (`null`).
  if (childDepth <= depthLimit) {
    stack.push({ exit: false, obj: child, depth: childDepth });
  }
  return true;
}

function isAnyValueWithDepthLimit(
  val: unknown,
  depthLimit: number
): val is AnyValue {
  const quick = isPrimitiveOrByteArray(val);
  if (quick !== undefined) {
    return quick;
  }

  const root = val as object;
  if (!Array.isArray(root) && !isPlainObject(root)) {
    return false;
  }
  if (1 > depthLimit) {
    return true;
  }

  // Check for circular references. Only the values on the path currently
  // being walked are tracked (via enter/exit frames), so a value that is
  // referenced more than once without forming a cycle remains valid: it still
  // serializes to a finite tree.
  const visited = new WeakSet<object>();
  const stack: ValidationFrame[] = [{ exit: false, obj: root, depth: 1 }];

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.exit) {
      visited.delete(frame.obj);
      continue;
    }

    const { obj, depth } = frame;
    if (visited.has(obj)) {
      // Circular reference detected - reject it
      return false;
    }
    visited.add(obj);
    stack.push({ exit: true, obj });

    const childDepth = depth + 1;
    if (Array.isArray(obj)) {
      for (let i = obj.length - 1; i >= 0; i--) {
        // Special case: `undefined` in an array is allowed because it has
        // meaning (the array index of subsequent items). It gets serialized
        // as an empty value, the same as `null`.
        if (!pushValidChildOrCheck(obj[i], childDepth, depthLimit, stack)) {
          return false;
        }
      }
    } else {
      const rec = obj as Record<string, unknown>;
      const keys = Object.keys(rec);
      for (let i = keys.length - 1; i >= 0; i--) {
        // Allow undefined properties on an object. This allows the pattern of
        // building structured objects with optional fields. The undefined
        // properties will be dropped by `cleanAttributes` and
        // `maybeAddAttribute`.
        if (
          !pushValidChildOrCheck(rec[keys[i]], childDepth, depthLimit, stack)
        ) {
          return false;
        }
      }
    }
  }

  return true;
}

type CopyFrame =
  | { isArray: true; src: AnyValue[]; dst: AnyValue[]; depth: number }
  | {
      isArray: false;
      src: Record<string, AnyValue>;
      dst: Record<string, AnyValue>;
      depth: number;
    };

function isScalarOrByteArray(val: unknown): boolean {
  return typeof val !== 'object' || val === null || val instanceof Uint8Array;
}

function copyAndTruncScalarOrBytes(
  val: AnyValue,
  lengthLimit: number
): AnyValue {
  if (typeof val === 'string') {
    return val.length <= lengthLimit ? val : val.substring(0, lengthLimit);
  }
  if (val instanceof Uint8Array) {
    return val.length <= lengthLimit ? val : val.slice(0, lengthLimit);
  }
  return val;
}

function copyAnyValueChild(
  val: AnyValue,
  lengthLimit: number,
  depthLimit: number,
  depth: number,
  stack: CopyFrame[]
): AnyValue {
  if (isScalarOrByteArray(val)) {
    return copyAndTruncScalarOrBytes(val, lengthLimit);
  }
  if (depth > depthLimit) {
    return null;
  }
  if (Array.isArray(val)) {
    const dst: AnyValue[] = new Array(val.length);
    stack.push({ isArray: true, src: val, dst, depth });
    return dst;
  }
  const dst: Record<string, AnyValue> = {};
  stack.push({
    isArray: false,
    src: val as Record<string, AnyValue>,
    dst,
    depth,
  });
  return dst;
}

/**
 * Attribute value length and depth limiting/truncation per:
 * https://opentelemetry.io/docs/specs/otel/common/#attribute-limits
 *
 * For arrays and objects, this also returns a deep copy to avoid mutating data
 * passed in by calling code. Arrays and objects nested deeper than
 * `depthLimit` are replaced with an empty value (`null`).
 *
 * @param {AnyValue} val - The attribute value. We are assuming this has
 *    already been guarded by `isAnyValueWithDepthLimit` (or
 *    `isSimpleAttributeValue`). This filters out non-plain objects, like
 *    RegExp & Date, and circular references within `depthLimit`.
 * @param {number} lengthLimit - The attribute value length limit.
 * @param {number} depthLimit - The resolved maximum allowed depth for arrays
 *    and maps (defaulting `undefined` to 64 and negative values to `Infinity`
 *    via `resolveDepthLimit` before calling).
 */
function copyAndTruncAnyValue(
  val: AnyValue,
  lengthLimit: number,
  depthLimit: number
): AnyValue {
  // Fast path for primitives, null, undefined, and byte arrays without
  // allocating a traversal stack.
  if (isScalarOrByteArray(val)) {
    return copyAndTruncScalarOrBytes(val, lengthLimit);
  }

  // Arrays and plain objects are the only remaining AnyValue types, and are
  // the only ones the depth limit applies to. A container deeper than the
  // limit is replaced with null (the JavaScript empty value per the spec).
  if (1 > depthLimit) {
    return null;
  }

  const stack: CopyFrame[] = [];
  const root = copyAnyValueChild(val, lengthLimit, depthLimit, 1, stack);

  while (stack.length > 0) {
    const frame = stack.pop()!;
    const childDepth = frame.depth + 1;
    if (frame.isArray) {
      const { src, dst } = frame;
      for (let i = 0; i < src.length; i++) {
        if (i in src) {
          dst[i] = copyAnyValueChild(
            src[i],
            lengthLimit,
            depthLimit,
            childDepth,
            stack
          );
        }
      }
    } else {
      const { src, dst } = frame;
      const keys = Object.keys(src);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const v = src[k];
        // Silently drop undefined properties. They are allowed by isAnyValue()
        // with the expectation they will be dropped here.
        if (v !== undefined) {
          dst[k] = copyAnyValueChild(
            v,
            lengthLimit,
            depthLimit,
            childDepth,
            stack
          );
        }
      }
    }
  }

  return root;
}

/**
 * Clean the given attributes to just those with "simple" attribute types.
 * This remains for backwards compatibility with 2.x.
 *
 * Changes to previous behavior:
 * - a default attribute count limit of 128 is applied
 * - nullish values (except in arrays) are removed
 *
 * @deprecated Use `cleanAttributes` or `cleanSimpleAttributes`.
 */
export function sanitizeAttributes(inAttributes: unknown): Attributes {
  const { attributes } = cleanSimpleAttributes(
    inAttributes,
    DEFAULT_ATTRIBUTE_LIMITS
  );
  return attributes ?? {};
}

/**
 * Return true if the given attribute value is a "simple" attribute value type.
 *
 * Changes to previous behavior: nullish values now return *false*.
 *
 * @deprecated use `isAnyValue`, or `isSimpleAttributeValue`.
 */
export const isAttributeValue = isSimpleAttributeValue;

export function isSimpleAttributeValue(
  val: unknown
): val is SimpleAttributeValue {
  if (Array.isArray(val)) {
    return isHomogeneousAttributeValueArray(val);
  }
  return isValidPrimitiveAttributeValueType(typeof val);
}

function isHomogeneousAttributeValueArray(arr: unknown[]): boolean {
  let type: string | undefined;

  for (const element of arr) {
    // null/undefined elements are allowed
    if (element == null) continue;
    const elementType = typeof element;

    if (elementType === type) {
      continue;
    }

    if (!type) {
      if (isValidPrimitiveAttributeValueType(elementType)) {
        type = elementType;
        continue;
      }
      // encountered an invalid primitive
      return false;
    }

    return false;
  }

  return true;
}

function isValidPrimitiveAttributeValueType(valType: string): boolean {
  switch (valType) {
    case 'number':
    case 'boolean':
    case 'string':
      return true;
  }

  return false;
}
