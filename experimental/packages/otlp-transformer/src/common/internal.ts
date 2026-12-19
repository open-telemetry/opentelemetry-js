/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Attributes } from '@opentelemetry/api';
import type {
  IAnyValue,
  IInstrumentationScope,
  IKeyValue,
  Resource,
} from './internal-types';
import type { InstrumentationScope } from '@opentelemetry/core';
import type { Resource as ISdkResource } from '@opentelemetry/resources';
import type { Encoder } from './utils';
import { MAX_ANY_VALUE_DEPTH } from './utils';

export function createResource(
  resource: ISdkResource,
  encoder: Encoder
): Resource {
  const result: Resource = {
    attributes: toAttributes(resource.attributes, encoder),
    // droppedAttributesCount - skipped, we don't track this and 0 is the
    // default
  };

  const schemaUrl = resource.schemaUrl;
  if (schemaUrl && schemaUrl !== '') result.schemaUrl = schemaUrl;

  return result;
}

export function createInstrumentationScope(
  scope: InstrumentationScope & {
    attributes?: Attributes;
    droppedAttributesCount?: number;
  },
  encoder: Encoder
): IInstrumentationScope {
  const result: IInstrumentationScope = {
    name: scope.name,
    version: scope.version,
  };

  if (scope.attributes && Object.keys(scope.attributes).length > 0) {
    result.attributes = toAttributes(scope.attributes, encoder);
  }
  if (scope.droppedAttributesCount) {
    result.droppedAttributesCount = scope.droppedAttributesCount;
  }

  return result;
}

export function toAttributes(
  attributes: Attributes,
  encoder: Encoder
): IKeyValue[] {
  return Object.keys(attributes).map(key =>
    toKeyValue(key, attributes[key], encoder)
  );
}

export function toKeyValue(
  key: string,
  value: unknown,
  encoder: Encoder
): IKeyValue {
  return {
    key: key,
    value: toAnyValue(value, encoder),
  };
}

export function toAnyValue(
  value: unknown,
  encoder: Encoder,
  depth = 1
): IAnyValue {
  const t = typeof value;
  if (t === 'string') return { stringValue: value as string };
  if (t === 'number') {
    if (!Number.isSafeInteger(value)) {
      return { doubleValue: encoder.encodeDouble(value as number) };
    }
    return { intValue: value as number };
  }
  if (t === 'boolean') return { boolValue: value as boolean };
  if (value instanceof Uint8Array)
    return { bytesValue: encoder.encodeUint8Array(value) };
  // Arrays and maps beyond the depth limit become an empty AnyValue to keep
  // the serialized output decodable by receivers with their own nesting
  // limits, and to bound the recursion.
  if (depth > MAX_ANY_VALUE_DEPTH) return {};
  if (Array.isArray(value)) {
    const values: IAnyValue[] = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      values[i] = toAnyValue(value[i], encoder, depth + 1);
    }
    return { arrayValue: { values } };
  }
  if (t === 'object' && value != null) {
    const keys = Object.keys(value);
    const values: IKeyValue[] = new Array(keys.length);
    for (let i = 0; i < keys.length; i++) {
      values[i] = {
        key: keys[i],
        value: toAnyValue(
          (value as Record<string, unknown>)[keys[i]],
          encoder,
          depth + 1
        ),
      };
    }
    return { kvlistValue: { values } };
  }

  return {};
}
