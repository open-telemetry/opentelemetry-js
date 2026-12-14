/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type {
  DetectedResource,
  DetectedResourceAttributes,
  ResourceDetectionConfig,
  ResourceDetector,
} from '@opentelemetry/resources';

const isPromiseLike = (val: unknown): val is PromiseLike<unknown> =>
  val !== null &&
  typeof val === 'object' &&
  typeof (val as Partial<PromiseLike<unknown>>).then === 'function';

/**
 * Compile a declarative config `IncludeExclude` pattern into a RegExp.
 *
 * `?` matches any single character (a full Unicode code point) and `*`
 * matches any number of characters (including none). Every other character
 * is matched literally. Matching is anchored and case-sensitive.
 */
function globToRegExp(pattern: string): RegExp {
  const source = Array.from(pattern)
    .map(ch => {
      if (ch === '*') return '[\\s\\S]*';
      if (ch === '?') return '[\\s\\S]';
      return ch.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    })
    .join('');
  return new RegExp(`^${source}$`, 'u');
}

/**
 * Build a predicate for the declarative config `IncludeExclude` type.
 *
 * - No (or an empty) `included` list: every name is included.
 * - `excluded` is applied after `included`, so it wins on overlap.
 */
export function createIncludeExcludeMatcher(
  included?: string[],
  excluded?: string[]
): (name: string) => boolean {
  const includeRes = included?.length ? included.map(globToRegExp) : undefined;
  const excludeRes = excluded?.length ? excluded.map(globToRegExp) : undefined;
  return (name: string) => {
    if (includeRes && !includeRes.some(re => re.test(name))) {
      return false;
    }
    if (excludeRes && excludeRes.some(re => re.test(name))) {
      return false;
    }
    return true;
  };
}

/**
 * Wraps a ResourceDetector so that only attributes whose *name* passes the
 * include/exclude lists are kept.
 *
 * Attribute names are known synchronously, even when a value is still a
 * pending promise, so filtering never waits on async attributes. Promises for
 * dropped attributes get a no-op rejection handler so that a failing detector
 * for an attribute nobody asked for doesn't surface as an unhandled rejection.
 */
export class AttributeFilteringResourceDetector implements ResourceDetector {
  private readonly _detector: ResourceDetector;
  private readonly _matches: (name: string) => boolean;

  constructor(
    detector: ResourceDetector,
    included?: string[],
    excluded?: string[]
  ) {
    this._detector = detector;
    this._matches = createIncludeExcludeMatcher(included, excluded);
  }

  detect(config?: ResourceDetectionConfig): DetectedResource {
    const detected = this._detector.detect(config);
    if (!detected.attributes) {
      return detected;
    }
    const attributes: DetectedResourceAttributes = {};
    for (const [name, value] of Object.entries(detected.attributes)) {
      if (this._matches(name)) {
        attributes[name] = value;
      } else if (isPromiseLike(value)) {
        // Promise.resolve also assimilates promises from other realms.
        Promise.resolve(value).catch(() => {});
      }
    }
    return { ...detected, attributes };
  }
}
