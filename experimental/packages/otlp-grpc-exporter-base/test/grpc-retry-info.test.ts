/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { Metadata, status } from '@grpc/grpc-js';
import { extractRetryInfo, isGrpcErrorRetryable } from '../src/grpc-retry-info';
import {
  createRetryInfoMetadata,
  encodeAny,
  encodeDuration,
  encodeLengthDelimited,
  encodeRetryInfo,
  encodeStatusWithDetails,
  encodeTag,
  encodeVarint,
} from './grpc-retry-info-helpers';

describe('grpc-retry-info', function () {
  describe('isGrpcErrorRetryable', function () {
    const retryableCodes: Array<[string, number]> = [
      ['CANCELLED', status.CANCELLED],
      ['DEADLINE_EXCEEDED', status.DEADLINE_EXCEEDED],
      ['ABORTED', status.ABORTED],
      ['OUT_OF_RANGE', status.OUT_OF_RANGE],
      ['UNAVAILABLE', status.UNAVAILABLE],
      ['DATA_LOSS', status.DATA_LOSS],
    ];

    for (const [name, code] of retryableCodes) {
      it(`returns true for ${name} (${code})`, function () {
        assert.strictEqual(isGrpcErrorRetryable(code), true);
      });
    }

    const nonRetryableCodes: Array<[string, number]> = [
      ['OK', status.OK],
      ['UNKNOWN', status.UNKNOWN],
      ['INVALID_ARGUMENT', status.INVALID_ARGUMENT],
      ['NOT_FOUND', status.NOT_FOUND],
      ['ALREADY_EXISTS', status.ALREADY_EXISTS],
      ['PERMISSION_DENIED', status.PERMISSION_DENIED],
      ['RESOURCE_EXHAUSTED', status.RESOURCE_EXHAUSTED],
      ['FAILED_PRECONDITION', status.FAILED_PRECONDITION],
      ['UNIMPLEMENTED', status.UNIMPLEMENTED],
      ['INTERNAL', status.INTERNAL],
      ['UNAUTHENTICATED', status.UNAUTHENTICATED],
    ];

    for (const [name, code] of nonRetryableCodes) {
      it(`returns false for ${name} (${code})`, function () {
        assert.strictEqual(isGrpcErrorRetryable(code), false);
      });
    }
  });

  describe('extractRetryInfo', function () {
    it('returns undefined when metadata is undefined or empty', function () {
      assert.strictEqual(extractRetryInfo(undefined), undefined);
      assert.strictEqual(extractRetryInfo(new Metadata()), undefined);
    });

    it('returns undefined when grpc-status-details-bin is empty', function () {
      const metadata = new Metadata();
      metadata.set('grpc-status-details-bin', Buffer.alloc(0));
      assert.strictEqual(extractRetryInfo(metadata), undefined);
    });

    it('extracts seconds-only retry_delay', function () {
      const metadata = createRetryInfoMetadata(status.RESOURCE_EXHAUSTED, 2);
      assert.deepStrictEqual(extractRetryInfo(metadata), {
        retryInMillis: 2000,
      });
    });

    it('extracts seconds and nanos retry_delay', function () {
      const metadata = createRetryInfoMetadata(
        status.RESOURCE_EXHAUSTED,
        1,
        500_000_000
      );
      assert.deepStrictEqual(extractRetryInfo(metadata), {
        retryInMillis: 1500,
      });
    });

    it('rounds sub-millisecond nanos up to 1ms', function () {
      const metadata = createRetryInfoMetadata(
        status.RESOURCE_EXHAUSTED,
        0,
        500_000
      );
      assert.deepStrictEqual(extractRetryInfo(metadata), {
        retryInMillis: 1,
      });
    });

    it('returns RetryInfo with undefined retryInMillis when retry_delay is zero or omitted', function () {
      const zeroMeta = createRetryInfoMetadata(status.RESOURCE_EXHAUSTED, 0, 0);
      assert.deepStrictEqual(extractRetryInfo(zeroMeta), {
        retryInMillis: undefined,
      });

      const emptyMeta = createRetryInfoMetadata(status.RESOURCE_EXHAUSTED);
      assert.deepStrictEqual(extractRetryInfo(emptyMeta), {});
    });

    it('ignores negative durations while still recognizing RetryInfo presence', function () {
      const negSeconds = createRetryInfoMetadata(status.RESOURCE_EXHAUSTED, -1);
      assert.deepStrictEqual(extractRetryInfo(negSeconds), {
        retryInMillis: undefined,
      });

      const negNanos = createRetryInfoMetadata(
        status.RESOURCE_EXHAUSTED,
        0,
        -100
      );
      assert.deepStrictEqual(extractRetryInfo(negNanos), {
        retryInMillis: undefined,
      });
    });

    it('clamps very large seconds to Number.MAX_SAFE_INTEGER', function () {
      const metadata = createRetryInfoMetadata(
        status.RESOURCE_EXHAUSTED,
        10_000_000_000_000n
      );
      assert.deepStrictEqual(extractRetryInfo(metadata), {
        retryInMillis: Number.MAX_SAFE_INTEGER,
      });
    });

    it('finds RetryInfo after other Any details in Status', function () {
      const otherDetail = encodeAny(
        'type.googleapis.com/google.rpc.ErrorInfo',
        Buffer.from([0x0a, 0x04, 0x74, 0x65, 0x73, 0x74])
      );
      const retryDetail = encodeAny(
        'type.googleapis.com/google.rpc.RetryInfo',
        encodeRetryInfo(encodeDuration(3, 250_000_000))
      );
      const statusBuf = encodeStatusWithDetails(
        status.RESOURCE_EXHAUSTED,
        'throttled',
        [otherDetail, retryDetail]
      );
      const metadata = new Metadata();
      metadata.set('grpc-status-details-bin', statusBuf);

      assert.deepStrictEqual(extractRetryInfo(metadata), {
        retryInMillis: 3250,
      });
    });

    it('returns undefined when Status has only non-RetryInfo details', function () {
      const otherDetail = encodeAny(
        'type.googleapis.com/google.rpc.ErrorInfo',
        Buffer.from([0x0a, 0x04, 0x74, 0x65, 0x73, 0x74])
      );
      const statusBuf = encodeStatusWithDetails(
        status.RESOURCE_EXHAUSTED,
        'quota exceeded',
        [otherDetail]
      );
      const metadata = new Metadata();
      metadata.set('grpc-status-details-bin', statusBuf);

      assert.strictEqual(extractRetryInfo(metadata), undefined);
    });

    it('skips unknown wire types (64-bit and 32-bit fixed) cleanly', function () {
      const retryDetail = encodeAny(
        'type.googleapis.com/google.rpc.RetryInfo',
        encodeRetryInfo(encodeDuration(1))
      );
      const buf = Buffer.concat([
        Buffer.from(encodeTag(10, 1)), // unknown 64-bit fixed
        Buffer.alloc(8),
        Buffer.from(encodeTag(11, 5)), // unknown 32-bit fixed
        Buffer.alloc(4),
        encodeLengthDelimited(3, retryDetail),
      ]);
      const metadata = new Metadata();
      metadata.set('grpc-status-details-bin', buf);

      assert.deepStrictEqual(extractRetryInfo(metadata), {
        retryInMillis: 1000,
      });
    });

    it('extracts RetryInfo from a plain Uint8Array (non-Buffer)', function () {
      const retryDetail = encodeAny(
        'type.googleapis.com/google.rpc.RetryInfo',
        encodeRetryInfo(encodeDuration(2, 250_000_000))
      );
      const statusBuf = encodeStatusWithDetails(
        status.RESOURCE_EXHAUSTED,
        'throttled',
        [retryDetail]
      );
      const plainUint8Array = new Uint8Array(
        statusBuf.buffer.slice(
          statusBuf.byteOffset,
          statusBuf.byteOffset + statusBuf.byteLength
        )
      );
      assert.strictEqual(Buffer.isBuffer(plainUint8Array), false);
      const metadata = {
        get: (key: string) =>
          key === 'grpc-status-details-bin' ? [plainUint8Array] : [],
      } as unknown as Metadata;

      assert.deepStrictEqual(extractRetryInfo(metadata), {
        retryInMillis: 2250,
      });
    });

    it('returns undefined for malformed or truncated buffers without throwing', function () {
      const malformedCases = [
        Buffer.from([0x00]), // all-zero / field-0 tag
        Buffer.from([0x00, 0x00, 0x00]), // repeated all-zero bytes
        Buffer.from([0x02]), // field number 0 with wire type 2
        Buffer.from(encodeVarint(0x1_0000_0000n)), // tag exceeding 32-bit range
        Buffer.from([0x80, 0x80, 0x80]), // unterminated varint
        Buffer.from([0x1a, 0x20, 0x01, 0x02]), // truncated length-delimited
        Buffer.from([0x0b]), // unsupported wire type 3 (start group)
        Buffer.from([0x09, 0x01, 0x02]), // truncated 64-bit fixed
        Buffer.from([0x0d, 0x01]), // truncated 32-bit fixed
      ];

      for (const buf of malformedCases) {
        const metadata = new Metadata();
        metadata.set('grpc-status-details-bin', buf);
        assert.strictEqual(extractRetryInfo(metadata), undefined);
      }
    });
  });
});
