/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { Metadata } from '@grpc/grpc-js';

export function encodeVarint(value: bigint): number[] {
  const bytes: number[] = [];
  let v = BigInt.asUintN(64, value);
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return bytes;
}

export function encodeTag(fieldNumber: number, wireType: number): number[] {
  return encodeVarint(BigInt((fieldNumber << 3) | wireType));
}

export function encodeLengthDelimited(
  fieldNumber: number,
  data: Uint8Array
): Uint8Array {
  return Buffer.concat([
    Buffer.from(encodeTag(fieldNumber, 2)),
    Buffer.from(encodeVarint(BigInt(data.length))),
    data,
  ]);
}

export function encodeDuration(
  seconds?: number | bigint,
  nanos?: number
): Uint8Array {
  const parts: Uint8Array[] = [];
  if (seconds !== undefined) {
    parts.push(
      Buffer.from(encodeTag(1, 0)),
      Buffer.from(encodeVarint(BigInt(seconds)))
    );
  }
  if (nanos !== undefined) {
    parts.push(
      Buffer.from(encodeTag(2, 0)),
      Buffer.from(encodeVarint(BigInt(nanos)))
    );
  }
  return Buffer.concat(parts);
}

export function encodeRetryInfo(duration?: Uint8Array): Uint8Array {
  if (duration === undefined) {
    return Buffer.alloc(0);
  }
  return encodeLengthDelimited(1, duration);
}

export function encodeAny(typeUrl: string, value?: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [
    encodeLengthDelimited(1, Buffer.from(typeUrl, 'utf8')),
  ];
  if (value !== undefined) {
    parts.push(encodeLengthDelimited(2, value));
  }
  return Buffer.concat(parts);
}

export function encodeStatusWithDetails(
  code: number,
  message: string,
  details: Uint8Array[]
): Buffer {
  const parts: Uint8Array[] = [
    Buffer.from(encodeTag(1, 0)),
    Buffer.from(encodeVarint(BigInt(code))),
    encodeLengthDelimited(2, Buffer.from(message, 'utf8')),
    ...details.map(d => encodeLengthDelimited(3, d)),
  ];
  return Buffer.concat(parts);
}

export function createRetryInfoMetadata(
  code: number,
  seconds?: number | bigint,
  nanos?: number
): Metadata {
  const metadata = new Metadata();
  const duration =
    seconds !== undefined || nanos !== undefined
      ? encodeDuration(seconds, nanos)
      : undefined;
  const retryInfo = encodeRetryInfo(duration);
  const any = encodeAny('type.googleapis.com/google.rpc.RetryInfo', retryInfo);
  const statusBuf = encodeStatusWithDetails(code, 'retryable error', [any]);
  metadata.set('grpc-status-details-bin', statusBuf);
  return metadata;
}
