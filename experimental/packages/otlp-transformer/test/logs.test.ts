/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import type { HrTime } from '@opentelemetry/api';
import { TraceFlags } from '@opentelemetry/api';
import type { InstrumentationScope } from '@opentelemetry/core';
import type { Resource } from '@opentelemetry/resources';
import { resourceFromAttributes } from '@opentelemetry/resources';
import * as assert from 'assert';
import type { ReadableLogRecord } from '@opentelemetry/sdk-logs';
import { SeverityNumber } from '@opentelemetry/api';
import type { Encoder } from '../src/common/utils';
import {
  JSON_ENCODER,
  MAX_JSON_RESPONSE_SIZE,
  PROTOBUF_ENCODER,
} from '../src/common/utils';
import { toBase64 } from './utils';
import * as signals from '../test/generated/signals';
import type { IExportLogsServiceRequest } from '../src/logs/internal-types';
import { ESeverityNumber } from '../src/logs/internal-types';
import { createExportLogsServiceRequest } from '../src/logs/internal';
import { ProtobufLogsSerializer } from '../src/logs/protobuf';
import { JsonLogsSerializer } from '../src/logs/json';
import { ProtobufWriter } from '../src/common/protobuf/protobuf-writer';

type InstrumentationScopeWithAttributes = InstrumentationScope & {
  attributes?: Record<string, unknown>;
  droppedAttributesCount?: number;
};

function createExpectedLogJson(encoder: Encoder): IExportLogsServiceRequest {
  const timeUnixNano = encoder.encodeHrTime([1680253513, 123241635]);
  const observedTimeUnixNano = encoder.encodeHrTime([1683526948, 965142784]);

  const traceId = encoder.encodeSpanContext('00000000000000000000000000000001');
  const spanId = encoder.encodeSpanContext('0000000000000002');

  // Encode Uint8Array test bytes
  const testBytes = new Uint8Array([1, 2, 3, 4, 5]);
  const bytesValue = encoder.encodeUint8Array(testBytes);

  return {
    resourceLogs: [
      {
        resource: {
          attributes: [
            {
              key: 'resource-attribute',
              value: { stringValue: 'some attribute value' },
            },
          ],
        },
        schemaUrl: undefined,
        scopeLogs: [
          {
            scope: {
              name: 'scope_name_1',
              version: '0.1.0',
              attributes: [
                {
                  key: 'scope-attribute',
                  value: { stringValue: 'scope attribute value' },
                },
                {
                  key: 'scope-array',
                  value: {
                    arrayValue: {
                      values: [{ stringValue: 'prod' }, { boolValue: true }],
                    },
                  },
                },
              ],
              droppedAttributesCount: 1,
            },
            logRecords: [
              {
                timeUnixNano,
                observedTimeUnixNano,
                severityNumber: ESeverityNumber.SEVERITY_NUMBER_ERROR,
                severityText: 'error',
                body: { stringValue: 'some_log_body' },
                eventName: 'some.event.name',

                attributes: [
                  {
                    key: 'some-attribute',
                    value: { stringValue: 'some attribute value' },
                  },
                  {
                    key: 'bytes-attribute',
                    value: { bytesValue: bytesValue },
                  },
                  {
                    key: 'double-attribute',
                    value: { doubleValue: 1.23 },
                  },
                ],
                droppedAttributesCount: undefined,
                flags: 1,
                traceId: traceId,
                spanId: spanId,
              },
            ],
            schemaUrl: 'http://url.to.schema',
          },
        ],
      },
    ],
  };
}

function createExpectedLogProtobuf() {
  const traceId = toBase64('00000000000000000000000000000001');
  const spanId = toBase64('0000000000000002');

  // Base64 encoding of Uint8Array([1, 2, 3, 4, 5])
  // Note: protobuf serializer encodes as binary. However, when decoding, with protobuf.js
  // we use `bytes: String`, as otherwise the type will be different for Node.js (Buffer) and Browser (Uint8Array)
  // which makes assertions overly complex.
  const bytesValue = 'AQIDBAU=';

  return {
    resourceLogs: [
      {
        resource: {
          attributes: [
            {
              key: 'resource-attribute',
              value: { stringValue: 'some attribute value' },
            },
          ],
        },
        scopeLogs: [
          {
            scope: {
              name: 'scope_name_1',
              version: '0.1.0',
              attributes: [
                {
                  key: 'scope-attribute',
                  value: { stringValue: 'scope attribute value' },
                },
                {
                  key: 'scope-array',
                  value: {
                    arrayValue: {
                      values: [{ stringValue: 'prod' }, { boolValue: true }],
                    },
                  },
                },
              ],
              droppedAttributesCount: 1,
            },
            logRecords: [
              {
                timeUnixNano: 1680253513123241700,
                observedTimeUnixNano: 1683526948965142800,
                severityNumber: ESeverityNumber.SEVERITY_NUMBER_ERROR,
                severityText: 'error',
                body: { stringValue: 'some_log_body' },
                eventName: 'some.event.name',
                attributes: [
                  {
                    key: 'some-attribute',
                    value: { stringValue: 'some attribute value' },
                  },
                  {
                    key: 'bytes-attribute',
                    value: { bytesValue: bytesValue },
                  },
                  {
                    key: 'double-attribute',
                    value: { doubleValue: 1.23 },
                  },
                ],
                flags: 1,
                traceId: traceId,
                spanId: spanId,
              },
            ],
            schemaUrl: 'http://url.to.schema',
          },
        ],
      },
    ],
  };
}

const DEFAULT_LOG_FRAGMENT: Omit<
  ReadableLogRecord,
  'resource' | 'instrumentationScope'
> = {
  hrTime: [1680253513, 123241635] as HrTime,
  hrTimeObserved: [1683526948, 965142784] as HrTime,
  attributes: {
    'some-attribute': 'some attribute value',
    'bytes-attribute': new Uint8Array([1, 2, 3, 4, 5]),
    'double-attribute': 1.23,
  },
  droppedAttributesCount: 0,
  severityNumber: SeverityNumber.ERROR,
  severityText: 'error',
  body: 'some_log_body',
  eventName: 'some.event.name',
  spanContext: {
    spanId: '0000000000000002',
    traceFlags: TraceFlags.SAMPLED,
    traceId: '00000000000000000000000000000001',
  },
} as const;

describe('Logs', () => {
  let resource_1: Resource;
  let resource_2: Resource;
  let scope_1: InstrumentationScopeWithAttributes;
  let scope_2: InstrumentationScopeWithAttributes;

  /*
  The following log_X_Y_Z should follow the pattern
    - X is the resource
    - Y is the scope
    - Z is the log fragment
   */

  // using `resource_1`, `scope_1`, `log_fragment_1`
  let log_1_1_1: ReadableLogRecord;
  // using `resource_1`, `scope_1`, `log_fragment_2`
  let log_1_1_2: ReadableLogRecord;
  // using `resource_1`, `scope_2`, `log_fragment_1`
  let log_1_2_1: ReadableLogRecord;
  // using `resource_2`, `scope_1`, `log_fragment_1`
  let log_2_1_1: ReadableLogRecord;

  function createReadableLogRecord(
    resource: Resource,
    scope: InstrumentationScopeWithAttributes,
    logFragment: Omit<ReadableLogRecord, 'resource' | 'instrumentationScope'>
  ): ReadableLogRecord {
    return {
      ...logFragment,
      resource: resource,
      instrumentationScope: scope,
    } as ReadableLogRecord;
  }

  beforeEach(() => {
    resource_1 = resourceFromAttributes({
      'resource-attribute': 'some attribute value',
    });
    resource_2 = resourceFromAttributes({
      'resource-attribute': 'another attribute value',
    });
    scope_1 = {
      name: 'scope_name_1',
      version: '0.1.0',
      schemaUrl: 'http://url.to.schema',
      attributes: {
        'scope-attribute': 'scope attribute value',
        'scope-array': ['prod', true],
      },
      droppedAttributesCount: 1,
    };
    scope_2 = {
      name: 'scope_name_2',
    };

    const log_fragment_1 = DEFAULT_LOG_FRAGMENT;
    const log_fragment_2 = {
      hrTime: [1680253797, 687038506] as HrTime,
      hrTimeObserved: [1680253797, 687038506] as HrTime,
      attributes: {
        'another-attribute': 'another attribute value',
      },
      droppedAttributesCount: 0,
    };

    log_1_1_1 = createReadableLogRecord(resource_1, scope_1, log_fragment_1);
    log_1_1_2 = createReadableLogRecord(resource_1, scope_1, log_fragment_2);
    log_1_2_1 = createReadableLogRecord(resource_1, scope_2, log_fragment_1);
    log_2_1_1 = createReadableLogRecord(resource_2, scope_1, log_fragment_1);
  });

  describe('createExportLogsServiceRequest', () => {
    it('returns null on an empty list', () => {
      assert.deepStrictEqual(createExportLogsServiceRequest([], JSON_ENCODER), {
        resourceLogs: [],
      });
    });

    it('serializes a log record with useHex = true', () => {
      const exportRequest = createExportLogsServiceRequest(
        [log_1_1_1],
        JSON_ENCODER
      );
      assert.ok(exportRequest);
      assert.deepStrictEqual(
        exportRequest,
        createExpectedLogJson(JSON_ENCODER)
      );
    });

    it('serializes a log record with useHex = false', () => {
      const exportRequest = createExportLogsServiceRequest(
        [log_1_1_1],
        PROTOBUF_ENCODER
      );
      assert.ok(exportRequest);
      assert.deepStrictEqual(
        exportRequest,
        createExpectedLogJson(PROTOBUF_ENCODER)
      );
    });

    it('aggregates multiple logs with same resource and same scope', () => {
      const exportRequest = createExportLogsServiceRequest(
        [log_1_1_1, log_1_1_2],
        PROTOBUF_ENCODER
      );
      assert.ok(exportRequest);
      assert.strictEqual(exportRequest.resourceLogs?.length, 1);
      assert.strictEqual(exportRequest.resourceLogs?.[0].scopeLogs.length, 1);
      assert.strictEqual(
        exportRequest.resourceLogs?.[0].scopeLogs?.[0].logRecords?.length,
        2
      );
    });

    it('aggregates multiple logs with same resource and different scopes', () => {
      const exportRequest = createExportLogsServiceRequest(
        [log_1_1_1, log_1_2_1],
        PROTOBUF_ENCODER
      );
      assert.ok(exportRequest);
      assert.strictEqual(exportRequest.resourceLogs?.length, 1);
      assert.strictEqual(exportRequest.resourceLogs?.[0].scopeLogs.length, 2);
    });

    it('separates logs with different attributes into different scope groups', () => {
      const logWithDifferentScopeAttributes = createReadableLogRecord(
        resource_1,
        {
          ...scope_1,
          attributes: {
            'scope-attribute': 'another scope attribute value',
          },
        },
        DEFAULT_LOG_FRAGMENT
      );

      const exportRequest = createExportLogsServiceRequest(
        [log_1_1_1, logWithDifferentScopeAttributes],
        PROTOBUF_ENCODER
      );

      assert.ok(exportRequest);
      assert.strictEqual(exportRequest.resourceLogs?.length, 1);
      assert.strictEqual(exportRequest.resourceLogs?.[0].scopeLogs.length, 2);
    });

    it('keeps different scope objects separate even if their data matches', () => {
      const logWithEquivalentScope = createReadableLogRecord(
        resource_1,
        {
          ...scope_1,
          attributes: {
            'scope-attribute': 'scope attribute value',
            'scope-array': ['prod', true],
          },
        },
        DEFAULT_LOG_FRAGMENT
      );

      const exportRequest = createExportLogsServiceRequest(
        [log_1_1_1, logWithEquivalentScope],
        PROTOBUF_ENCODER
      );

      assert.ok(exportRequest);
      assert.strictEqual(exportRequest.resourceLogs?.length, 1);
      assert.strictEqual(exportRequest.resourceLogs?.[0].scopeLogs.length, 2);
    });

    it('aggregates multiple logs with different resources', () => {
      const exportRequest = createExportLogsServiceRequest(
        [log_1_1_1, log_2_1_1],
        PROTOBUF_ENCODER
      );
      assert.ok(exportRequest);
      assert.strictEqual(exportRequest.resourceLogs?.length, 2);
    });

    it('supports schema URL on resource', () => {
      const resourceWithSchema = resourceFromAttributes(
        {},
        { schemaUrl: 'https://opentelemetry.test/schemas/1.2.3' }
      );

      const logWithSchema = createReadableLogRecord(
        resourceWithSchema,
        scope_1,
        DEFAULT_LOG_FRAGMENT
      );

      const exportRequest = createExportLogsServiceRequest(
        [logWithSchema],
        JSON_ENCODER
      );

      assert.ok(exportRequest);
      assert.strictEqual(exportRequest.resourceLogs?.length, 1);
      assert.strictEqual(
        exportRequest.resourceLogs?.[0].schemaUrl,
        'https://opentelemetry.test/schemas/1.2.3'
      );
    });

    it('encodes Uint8Array to base64 when used with JSON_ENCODER', () => {
      const exportRequest = createExportLogsServiceRequest(
        [log_1_1_1],
        JSON_ENCODER
      );
      assert.ok(exportRequest);
      const bytesAttr =
        exportRequest.resourceLogs?.[0].scopeLogs[0].logRecords?.[0].attributes?.find(
          attr => attr.key === 'bytes-attribute'
        );
      assert.ok(bytesAttr, 'bytes-attribute not found');
      // JSON_ENCODER should encode Uint8Array as base64 string in bytesValue
      assert.strictEqual(bytesAttr.value.bytesValue, 'AQIDBAU=');
      assert.strictEqual(bytesAttr.value.stringValue, undefined);
    });

    it('exports scope attributes on scope logs', () => {
      const exportRequest = createExportLogsServiceRequest(
        [log_1_1_1],
        JSON_ENCODER
      );

      assert.ok(exportRequest);
      assert.deepStrictEqual(
        exportRequest.resourceLogs?.[0].scopeLogs[0].scope?.attributes,
        [
          {
            key: 'scope-attribute',
            value: { stringValue: 'scope attribute value' },
          },
          {
            key: 'scope-array',
            value: {
              arrayValue: {
                values: [{ stringValue: 'prod' }, { boolValue: true }],
              },
            },
          },
        ]
      );
      assert.strictEqual(
        exportRequest.resourceLogs?.[0].scopeLogs[0].scope
          ?.droppedAttributesCount,
        1
      );
    });
  });

  describe('ProtobufLogsSerializer', function () {
    it('serializes an export request', function () {
      const serialized = ProtobufLogsSerializer.serializeRequest([log_1_1_1]);
      assert.ok(serialized, 'serialized response is undefined');
      const decoded =
        signals.opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest.decode(
          serialized
        );

      const expected = createExpectedLogProtobuf();
      const decodedObj =
        signals.opentelemetry.proto.collector.logs.v1.ExportLogsServiceRequest.toObject(
          decoded,
          {
            // This incurs some precision loss that's taken into account in createExpectedLogsProtobuf()
            // Using String here will incur the same precision loss on browser only, using Number to prevent having to
            // have different assertions for browser and Node.js
            longs: Number,
            // Convert to String (Base64) as otherwise the type will be different for Node.js (Buffer) and Browser (Uint8Array)
            // and this fails assertions.
            bytes: String,
          }
        );

      assert.deepStrictEqual(decodedObj, expected);
    });

    it('omits fields that hold their default value', function () {
      const serialized = ProtobufLogsSerializer.serializeRequest([log_1_1_1])!;
      // The reference encoder omits default values and writes fields in field
      // number order, so a re-encoded request has the same bytes.
      const { ExportLogsServiceRequest } =
        signals.opentelemetry.proto.collector.logs.v1;
      const reencoded = ExportLogsServiceRequest.encode(
        ExportLogsServiceRequest.decode(serialized)
      ).finish();
      assert.deepStrictEqual(Array.from(serialized), Array.from(reencoded));
    });

    it('deserializes a response', () => {
      const protobufSerializedResponse =
        signals.opentelemetry.proto.collector.logs.v1.ExportLogsServiceResponse.encode(
          {
            partialSuccess: {
              errorMessage: 'foo',
              rejectedLogRecords: 1,
            },
          }
        ).finish();

      const deserializedResponse = ProtobufLogsSerializer.deserializeResponse(
        protobufSerializedResponse
      );

      assert.ok(
        deserializedResponse.partialSuccess,
        'partialSuccess not present in the deserialized message'
      );
      assert.equal(deserializedResponse.partialSuccess.errorMessage, 'foo');
      assert.equal(
        Number(deserializedResponse.partialSuccess.rejectedLogRecords),
        1
      );
    });

    it('does not throw when deserializing an empty response', function () {
      assert.doesNotThrow(() =>
        ProtobufLogsSerializer.deserializeResponse(new Uint8Array([]))
      );
    });

    it('does not throw when encountering unexpected wiretypes during deserialization', function () {
      const writer = new ProtobufWriter(50);
      // Construct an ExportLogsServiceResponse where the embedded
      // ExportLogsPartialSuccess has fields encoded with incorrect wire types.
      // ExportLogsServiceResponse { 1: partial_success (length-delimited) }
      // ExportLogsPartialSuccess expects:
      //   1: rejected_log_records (varint)
      //   2: error_message (length-delimited string)

      // first pretend the field number 1 is a varint (type 0, correct format expects a length delimited field)
      writer.writeTag(1, 0);
      writer.writeVarint(3);

      // also pretend we have an extra field that we don't know yet what to do with
      writer.writeTag(99, 0);
      writer.writeVarint(42);

      // now write field 1 again, but this time as length-delimited, as expected.
      writer.writeTag(1, 2);
      const lengthVarintPosition = writer.startLengthDelimited();
      const innerStartPos = writer.pos;
      // instead of putting the correct data here, we put unexpected wire-types for each field, ensuring it's handled gracefully.
      // Write field 1 but with wire type 2 (length-delimited) and a string (correct format expects a varint)
      writer.writeTag(1, 2);
      writer.writeString('not-a-number');
      // Write field 2 but with wire type 0 (varint) instead of length-delimited (corrent format expects a string, which is length delimited)
      writer.writeTag(2, 0);
      writer.writeVarint(12345);
      // Write field 99, which is completely unknown to us; pretend it's a varint (type 0)
      writer.writeTag(99, 0);
      writer.writeVarint(42);

      // finish up
      writer.finishLengthDelimited(
        lengthVarintPosition,
        writer.pos - innerStartPos
      );

      // Ensure deserialization does not throw when encountering these
      // unexpected wire types.
      assert.doesNotThrow(() =>
        ProtobufLogsSerializer.deserializeResponse(writer.finish())
      );
    });
  });

  describe('JsonLogsSerializer', function () {
    it('serializes an export request', () => {
      // stringify, then parse to remove undefined keys in the expected JSON
      const expected = JSON.parse(
        JSON.stringify(createExpectedLogJson(JSON_ENCODER))
      );
      const serialized = JsonLogsSerializer.serializeRequest([log_1_1_1]);

      const decoder = new TextDecoder();
      const actual = JSON.parse(decoder.decode(serialized));

      assert.deepStrictEqual(actual, expected);
    });

    it('deserializes a response', () => {
      const expectedResponse = {
        partialSuccess: {
          errorMessage: 'foo',
          rejectedLogRecords: 1,
        },
      };
      const encoder = new TextEncoder();
      const encodedResponse = encoder.encode(JSON.stringify(expectedResponse));

      const deserializedResponse =
        JsonLogsSerializer.deserializeResponse(encodedResponse);

      assert.ok(
        deserializedResponse.partialSuccess,
        'partialSuccess not present in the deserialized message'
      );
      assert.equal(deserializedResponse.partialSuccess.errorMessage, 'foo');
      assert.equal(
        Number(deserializedResponse.partialSuccess.rejectedLogRecords),
        1
      );
    });

    it('deserializes a malformed response', () => {
      const malformedResponse =
        '{ "partialSuccess": { "errorMessage": foo, "rejectedLogRecords": 1, }';
      const encoder = new TextEncoder();
      const encodedResponse = encoder.encode(malformedResponse);
      const deserializedResponse =
        JsonLogsSerializer.deserializeResponse(encodedResponse);

      assert.deepEqual(
        deserializedResponse,
        {},
        'Malformed response should result in an empty object being returned'
      );
    });

    it('does not throw when deserializing an empty response', () => {
      assert.doesNotThrow(() =>
        JsonLogsSerializer.deserializeResponse(new Uint8Array([]))
      );
    });

    it('deserializes a response at the size limit', () => {
      const overhead = JSON.stringify({
        partialSuccess: { errorMessage: '' },
      }).length;
      const expectedResponse = {
        partialSuccess: {
          errorMessage: 'a'.repeat(MAX_JSON_RESPONSE_SIZE - overhead),
        },
      };
      const encoder = new TextEncoder();
      const encodedResponse = encoder.encode(JSON.stringify(expectedResponse));
      assert.strictEqual(encodedResponse.length, MAX_JSON_RESPONSE_SIZE);

      assert.deepStrictEqual(
        JsonLogsSerializer.deserializeResponse(encodedResponse),
        expectedResponse
      );
    });

    it('does not parse a response above the size limit', () => {
      // well-formed, so that its size is the only reason to ignore it
      const oversizedResponse = {
        partialSuccess: {
          errorMessage: 'a'.repeat(MAX_JSON_RESPONSE_SIZE),
        },
      };
      const encoder = new TextEncoder();
      const encodedResponse = encoder.encode(JSON.stringify(oversizedResponse));

      assert.deepStrictEqual(
        JsonLogsSerializer.deserializeResponse(encodedResponse),
        {},
        'Oversized response should result in an empty object being returned'
      );
    });

    it('preserves scope droppedAttributesCount when scope attributes are empty', () => {
      const record = createReadableLogRecord(
        resource_1,
        {
          name: 'scope_empty_attrs',
          version: '0.1.0',
          attributes: {},
          droppedAttributesCount: 4,
        },
        DEFAULT_LOG_FRAGMENT
      );
      const serialized = JsonLogsSerializer.serializeRequest([record]);
      const actual = JSON.parse(new TextDecoder().decode(serialized));
      const scopeLog = actual.resourceLogs[0].scopeLogs[0];
      assert.deepStrictEqual(scopeLog.scope, {
        name: 'scope_empty_attrs',
        version: '0.1.0',
        droppedAttributesCount: 4,
      });
    });
  });
});
