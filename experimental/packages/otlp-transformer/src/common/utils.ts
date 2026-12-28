/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Fixed64, LongBits } from './internal-types';
import type { HrTime } from '@opentelemetry/api';
import { hrTimeToNanoseconds } from '@opentelemetry/core';
import { hexToBinary } from './hex-to-binary';
import { encodeBase64 } from '#platform';

export function hrTimeToNanos(hrTime: HrTime): bigint {
  const NANOSECONDS = BigInt(1_000_000_000);
  return (
    BigInt(Math.trunc(hrTime[0])) * NANOSECONDS + BigInt(Math.trunc(hrTime[1]))
  );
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
 * Maximum size (64 KiB) of an OTLP/JSON export response that will be parsed.
 * An export response carries at most a partial success (a count and a message),
 * but `JSON.parse()` builds every value of the document it is given, known
 * field or not, and that value can take many times the memory of its text.
 * Larger responses are not parsed and are treated as an empty response.
 */
export const MAX_JSON_RESPONSE_SIZE = 64 * 1024;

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
