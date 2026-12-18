/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Fixed64, LongBits } from './internal-types';
import type { HrTime } from '@opentelemetry/api';
import { hrTimeToNanoseconds } from '@opentelemetry/core';
import { hexToBinary } from './hex-to-binary';
import { encodeBase64 } from '#platform';

/**
 * Converts an HrTime to nanoseconds since the epoch, as held by an OTLP
 * timestamp (fixed64).
 *
 * A time that is not finite or before the epoch becomes 0, which OTLP defines as
 * unknown, and a time after the fixed64 range becomes the maximum of that range.
 */
export function hrTimeToNanos(hrTime: HrTime): bigint {
  const seconds = Math.trunc(hrTime[0]);
  const subsecondNanos = Math.trunc(hrTime[1]);
  if (!Number.isFinite(seconds) || !Number.isFinite(subsecondNanos)) {
    return BigInt(0);
  }

  const NANOSECONDS = BigInt(1_000_000_000);
  const nanos = BigInt(seconds) * NANOSECONDS + BigInt(subsecondNanos);
  if (BigInt.asUintN(64, nanos) === nanos) {
    return nanos;
  }
  // Clamp to the fixed64 range, [0, 2^64 - 1].
  return nanos < BigInt(0) ? BigInt(0) : BigInt.asUintN(64, BigInt(-1));
}

export function toLongBits(value: bigint): LongBits {
  const low = Number(BigInt.asUintN(32, value));
  const high = Number(BigInt.asUintN(32, value >> BigInt(32)));
  return { low, high };
}

export function encodeAsLongBits(hrTime: HrTime): LongBits {
  const nanos = hrTimeToNanos(hrTime);
  return toLongBits(nanos);
}

export function encodeAsString(hrTime: HrTime): string {
  const nanos = hrTimeToNanos(hrTime);
  return nanos.toString();
}

const encodeTimestamp =
  typeof BigInt !== 'undefined' ? encodeAsString : hrTimeToNanoseconds;

export type HrTimeEncodeFunction = (hrTime: HrTime) => Fixed64;
export type SpanContextEncodeFunction = (
  spanContext: string
) => string | Uint8Array;
export type OptionalSpanContextEncodeFunction = (
  spanContext: string | undefined
) => string | Uint8Array | undefined;
export type Uint8ArrayEncodeFunction = (
  value: Uint8Array
) => string | Uint8Array;
export type DoubleEncodeFunction = (value: number) => number | string;

export interface Encoder {
  encodeHrTime: HrTimeEncodeFunction;
  encodeSpanContext: SpanContextEncodeFunction;
  encodeOptionalSpanContext: OptionalSpanContextEncodeFunction;
  encodeUint8Array: Uint8ArrayEncodeFunction;
  encodeDouble: DoubleEncodeFunction;
}

function identity<T>(value: T): T {
  return value;
}

/**
 * The ProtoJSON mapping represents NaN, Infinity and -Infinity as the strings
 * "NaN", "Infinity" and "-Infinity". JSON.stringify() would write them as
 * null, which is not a valid double and makes receivers reject the request.
 */
function encodeDoubleAsJson(value: number): number | string {
  return Number.isFinite(value) ? value : String(value);
}

function optionalHexToBinary(str: string | undefined): Uint8Array | undefined {
  if (str === undefined) return undefined;
  return hexToBinary(str);
}

/**
 * Encoder for protobuf format.
 * Uses { high, low } timestamps and binary for span/trace IDs, leaves Uint8Array attributes as-is.
 */
export const PROTOBUF_ENCODER: Encoder = {
  encodeHrTime: encodeAsLongBits,
  encodeSpanContext: hexToBinary,
  encodeOptionalSpanContext: optionalHexToBinary,
  encodeUint8Array: identity,
  encodeDouble: identity,
};

/**
 * Encoder for JSON format.
 * Uses string timestamps, hex for span/trace IDs, base64 for Uint8Array, and
 * strings for non-finite doubles.
 */
export const JSON_ENCODER: Encoder = {
  encodeHrTime: encodeTimestamp,
  encodeSpanContext: identity,
  encodeOptionalSpanContext: identity,
  encodeUint8Array: encodeBase64,
  encodeDouble: encodeDoubleAsJson,
};

/**
 * Maximum depth of nested arrays and maps the OTLP serializers will descend
 * into. Depth 1 is the top-level value. Nested levels beyond this are
 * serialized as an empty AnyValue.
 *
 * An OTLP protobuf map level adds 3 nested messages, and a logs export
 * carries 5 messages above the attribute value. protobufjs decodes up to
 * 100 by default, so a value of depth 30 serializes to 30 * 3 + 5 = 95
 * nested messages — within that limit with headroom.
 */
export const MAX_ANY_VALUE_DEPTH = 30;
