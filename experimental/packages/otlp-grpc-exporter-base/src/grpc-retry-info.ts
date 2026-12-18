/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

// NOTE: do not change these type imports to actual imports. Doing so WILL break `@opentelemetry/instrumentation-http`,
// as they'd be imported before the http/https modules can be wrapped.
import type { Metadata } from '@grpc/grpc-js';

// Values taken from '@grpc/grpc-js' status enum so that we don't need to require/import it.
export const GRPC_CANCELLED = 1;
export const GRPC_DEADLINE_EXCEEDED = 4;
export const GRPC_RESOURCE_EXHAUSTED = 8;
export const GRPC_ABORTED = 10;
export const GRPC_OUT_OF_RANGE = 11;
export const GRPC_UNAVAILABLE = 14;
export const GRPC_DATA_LOSS = 15;

const RETRYABLE_GRPC_STATUS_CODES = new Set<number>([
  GRPC_CANCELLED,
  GRPC_DEADLINE_EXCEEDED,
  GRPC_ABORTED,
  GRPC_OUT_OF_RANGE,
  GRPC_UNAVAILABLE,
  GRPC_DATA_LOSS,
]);

const GRPC_STATUS_DETAILS_BIN = 'grpc-status-details-bin';
const RETRY_INFO_TYPE_URL = 'type.googleapis.com/google.rpc.RetryInfo';
const MAX_SAFE_SECONDS = BigInt(Math.floor(Number.MAX_SAFE_INTEGER / 1000));

export interface RetryInfo {
  retryInMillis?: number;
}

/**
 * Returns true if the given gRPC status code is unconditionally retryable
 * according to the OTLP/gRPC specification.
 *
 * Note: `RESOURCE_EXHAUSTED` (8) is conditionally retryable only when
 * `google.rpc.RetryInfo` is present in the response metadata.
 */
export function isGrpcErrorRetryable(code: number): boolean {
  return RETRYABLE_GRPC_STATUS_CODES.has(code);
}

/**
 * Extracts `google.rpc.RetryInfo` from the `grpc-status-details-bin` trailing
 * metadata if present. Returns `undefined` when no `RetryInfo` detail is found
 * or when the metadata cannot be decoded.
 */
export function extractRetryInfo(metadata?: Metadata): RetryInfo | undefined {
  const values = metadata?.get?.(GRPC_STATUS_DETAILS_BIN);
  if (!values || values.length === 0) {
    return undefined;
  }

  const raw = values[0];
  if (!(raw instanceof Uint8Array) || raw.length === 0) {
    return undefined;
  }

  try {
    return decodeRetryInfoFromStatus(raw);
  } catch {
    return undefined;
  }
}

/**
 * Minimal protobuf wire reader for decoding `google.rpc.Status` ->
 * `google.protobuf.Any` -> `google.rpc.RetryInfo` -> `google.protobuf.Duration`.
 */
class WireReader {
  pos = 0;
  private readonly _buf: Uint8Array;

  constructor(buf: Uint8Array) {
    this._buf = buf;
  }

  isAtEnd(): boolean {
    return this.pos >= this._buf.length;
  }

  readTag(): { fieldNumber: number; wireType: number } {
    const rawBig = this.readVarintBigInt();
    if (rawBig === 0n || rawBig > 0xffffffffn) {
      throw new Error('Invalid protobuf tag');
    }
    const raw = Number(rawBig);
    const fieldNumber = raw >>> 3;
    if (fieldNumber === 0) {
      throw new Error('Invalid protobuf tag');
    }
    return { fieldNumber, wireType: raw & 0x7 };
  }

  readVarintBigInt(): bigint {
    let result = 0n;
    let shift = 0n;
    let bytesRead = 0;
    while (this.pos < this._buf.length && bytesRead < 10) {
      const b = this._buf[this.pos++];
      bytesRead++;
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) {
        return result;
      }
      shift += 7n;
    }
    throw new Error('Invalid or truncated varint');
  }

  readBytes(): Uint8Array {
    const lenBig = this.readVarintBigInt();
    if (lenBig < 0n || lenBig > BigInt(this._buf.length - this.pos)) {
      throw new Error('Truncated length-delimited field');
    }
    const len = Number(lenBig);
    const slice = this._buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  skip(wireType: number): void {
    switch (wireType) {
      case 0: // varint
        this.readVarintBigInt();
        break;
      case 1: // 64-bit fixed
        if (this.pos + 8 > this._buf.length) {
          throw new Error('Truncated 64-bit fixed field');
        }
        this.pos += 8;
        break;
      case 2: // length-delimited
        this.readBytes();
        break;
      case 5: // 32-bit fixed
        if (this.pos + 4 > this._buf.length) {
          throw new Error('Truncated 32-bit fixed field');
        }
        this.pos += 4;
        break;
      default:
        throw new Error(`Unsupported wire type ${wireType}`);
    }
  }
}

const textDecoder = new TextDecoder();

/**
 * Decodes `google.rpc.Status` (field 3 = repeated `google.protobuf.Any details`).
 */
function decodeRetryInfoFromStatus(buf: Uint8Array): RetryInfo | undefined {
  const reader = new WireReader(buf);
  while (!reader.isAtEnd()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 3 && wireType === 2) {
      const anyBytes = reader.readBytes();
      const retryInfo = decodeRetryInfoFromAny(anyBytes);
      if (retryInfo !== undefined) {
        return retryInfo;
      }
    } else {
      reader.skip(wireType);
    }
  }
  return undefined;
}

/**
 * Decodes `google.protobuf.Any` (field 1 = string type_url, field 2 = bytes value).
 */
function decodeRetryInfoFromAny(buf: Uint8Array): RetryInfo | undefined {
  const reader = new WireReader(buf);
  let typeUrl = '';
  let value: Uint8Array | undefined;

  while (!reader.isAtEnd()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === 2) {
      typeUrl = textDecoder.decode(reader.readBytes());
    } else if (fieldNumber === 2 && wireType === 2) {
      value = reader.readBytes();
    } else {
      reader.skip(wireType);
    }
  }

  if (typeUrl !== RETRY_INFO_TYPE_URL) {
    return undefined;
  }

  if (value === undefined || value.length === 0) {
    return {};
  }

  return decodeRetryInfo(value);
}

/**
 * Decodes `google.rpc.RetryInfo` (field 1 = `google.protobuf.Duration retry_delay`).
 */
function decodeRetryInfo(buf: Uint8Array): RetryInfo {
  const reader = new WireReader(buf);
  let retryInMillis: number | undefined;

  while (!reader.isAtEnd()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === 2) {
      retryInMillis = decodeDurationMillis(reader.readBytes());
    } else {
      reader.skip(wireType);
    }
  }

  return { retryInMillis };
}

/**
 * Decodes `google.protobuf.Duration` (field 1 = int64 seconds, field 2 = int32 nanos)
 * into milliseconds, or `undefined` when the duration is zero or negative.
 */
function decodeDurationMillis(buf: Uint8Array): number | undefined {
  const reader = new WireReader(buf);
  let seconds = 0n;
  let nanos = 0;

  while (!reader.isAtEnd()) {
    const { fieldNumber, wireType } = reader.readTag();
    if (fieldNumber === 1 && wireType === 0) {
      seconds = BigInt.asIntN(64, reader.readVarintBigInt());
    } else if (fieldNumber === 2 && wireType === 0) {
      nanos = Number(BigInt.asIntN(32, reader.readVarintBigInt()));
    } else {
      reader.skip(wireType);
    }
  }

  if (seconds < 0n || nanos < 0) {
    return undefined;
  }

  if (seconds === 0n && nanos === 0) {
    return undefined;
  }

  if (seconds >= MAX_SAFE_SECONDS) {
    return Number.MAX_SAFE_INTEGER;
  }

  return Math.min(
    Number(seconds) * 1000 + Math.ceil(nanos / 1_000_000),
    Number.MAX_SAFE_INTEGER
  );
}
