/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as vm from 'vm';
import type { ResourceDetector } from '@opentelemetry/resources';
import {
  AttributeFilteringResourceDetector,
  createIncludeExcludeMatcher,
} from '../src/resource-attribute-filter';

describe('createIncludeExcludeMatcher', function () {
  it('keeps everything when no lists are given', function () {
    const m = createIncludeExcludeMatcher();
    assert.strictEqual(m('host.name'), true);
    assert.strictEqual(m(''), true);
  });

  it('treats empty lists like omitted lists', function () {
    const m = createIncludeExcludeMatcher([], []);
    assert.strictEqual(m('host.name'), true);
  });

  it('matches exact names only', function () {
    const m = createIncludeExcludeMatcher(['host.name']);
    assert.strictEqual(m('host.name'), true);
    assert.strictEqual(m('host.names'), false);
    assert.strictEqual(m('xhost.name'), false);
    // "." is literal, not a regex wildcard
    assert.strictEqual(m('hostxname'), false);
  });

  it('supports * for any run of characters, including none', function () {
    const m = createIncludeExcludeMatcher(['process.*']);
    assert.strictEqual(m('process.pid'), true);
    assert.strictEqual(m('process.'), true);
    assert.strictEqual(m('process'), false);
    assert.strictEqual(m('xprocess.pid'), false);
    assert.strictEqual(createIncludeExcludeMatcher(['*'])('anything'), true);
    assert.strictEqual(createIncludeExcludeMatcher(['a*b*c'])('aXXbYYc'), true);
  });

  it('supports ? for exactly one character', function () {
    const m = createIncludeExcludeMatcher(['os.t?pe']);
    assert.strictEqual(m('os.type'), true);
    assert.strictEqual(m('os.tpe'), false);
    assert.strictEqual(m('os.tyype'), false);
  });

  it('treats ? as one Unicode code point', function () {
    const m = createIncludeExcludeMatcher(['custom.?']);
    assert.strictEqual(m('custom.a'), true);
    assert.strictEqual(m('custom.\u{1F600}'), true);
    assert.strictEqual(m('custom.ab'), false);
  });

  it('matches non-ASCII and hyphenated names literally', function () {
    const m = createIncludeExcludeMatcher(['my-attr', 'caf\u00e9.*']);
    assert.strictEqual(m('my-attr'), true);
    assert.strictEqual(m('my_attr'), false);
    assert.strictEqual(m('caf\u00e9.name'), true);
  });

  it('is case-sensitive', function () {
    const m = createIncludeExcludeMatcher(['Host.*']);
    assert.strictEqual(m('Host.name'), true);
    assert.strictEqual(m('host.name'), false);
  });

  it('treats regex metacharacters literally', function () {
    const m = createIncludeExcludeMatcher(['a+b', '(x)', '[y]', 'p|q', 'c\\d']);
    assert.strictEqual(m('a+b'), true);
    assert.strictEqual(m('aab'), false);
    assert.strictEqual(m('(x)'), true);
    assert.strictEqual(m('x'), false);
    assert.strictEqual(m('[y]'), true);
    assert.strictEqual(m('y'), false);
    assert.strictEqual(m('p|q'), true);
    assert.strictEqual(m('p'), false);
    assert.strictEqual(m('c\\d'), true);
  });

  it('applies excluded after included', function () {
    const m = createIncludeExcludeMatcher(['host.*'], ['host.name']);
    assert.strictEqual(m('host.arch'), true);
    assert.strictEqual(m('host.name'), false);
    assert.strictEqual(m('os.type'), false);
  });

  it('excluded alone keeps everything else', function () {
    const m = createIncludeExcludeMatcher(undefined, ['process.command*']);
    assert.strictEqual(m('process.command'), false);
    assert.strictEqual(m('process.command_args'), false);
    assert.strictEqual(m('process.pid'), true);
  });
});

describe('AttributeFilteringResourceDetector', function () {
  const detectorOf = (
    attributes: ReturnType<ResourceDetector['detect']>['attributes']
  ): ResourceDetector => ({ detect: () => ({ attributes }) });

  const inner = () =>
    detectorOf({
      'host.name': 'my-host',
      'host.arch': Promise.resolve('arm64'),
      'process.pid': 42,
      'process.command': Promise.resolve('node'),
    });

  const resolve = async (d: ResourceDetector) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(d.detect().attributes ?? {})) {
      out[k] = await v;
    }
    return out;
  };

  it('passes everything through with no lists', async function () {
    const d = new AttributeFilteringResourceDetector(inner());
    assert.deepStrictEqual(await resolve(d), {
      'host.name': 'my-host',
      'host.arch': 'arm64',
      'process.pid': 42,
      'process.command': 'node',
    });
  });

  it('include only', async function () {
    const d = new AttributeFilteringResourceDetector(inner(), ['host.*']);
    assert.deepStrictEqual(await resolve(d), {
      'host.name': 'my-host',
      'host.arch': 'arm64',
    });
  });

  it('exclude only', async function () {
    const d = new AttributeFilteringResourceDetector(inner(), undefined, [
      'host.name',
      'process.command*',
    ]);
    assert.deepStrictEqual(await resolve(d), {
      'host.arch': 'arm64',
      'process.pid': 42,
    });
  });

  it('include and exclude, exclude wins on overlap', async function () {
    const d = new AttributeFilteringResourceDetector(
      inner(),
      ['host.*', 'process.pid'],
      ['host.arch']
    );
    assert.deepStrictEqual(await resolve(d), {
      'host.name': 'my-host',
      'process.pid': 42,
    });
  });

  it('no match leaves an empty attribute set', async function () {
    const d = new AttributeFilteringResourceDetector(inner(), ['nope.*']);
    assert.deepStrictEqual(await resolve(d), {});
  });

  it('keeps async attributes as promises', function () {
    const d = new AttributeFilteringResourceDetector(inner(), ['host.arch']);
    const attrs = d.detect().attributes!;
    assert.ok(attrs['host.arch'] instanceof Promise);
  });

  it('filters by name without waiting for a pending promise', function () {
    const pending = new Promise<string>(() => {});
    const d = new AttributeFilteringResourceDetector(
      detectorOf({ 'a.b': pending, 'c.d': 'x' }),
      undefined,
      ['a.*']
    );
    assert.deepStrictEqual(d.detect().attributes, { 'c.d': 'x' });
  });

  it('does not leak an unhandled rejection from a dropped attribute', async function () {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const d = new AttributeFilteringResourceDetector(
        detectorOf({ drop: Promise.reject(new Error('boom')), keep: 1 }),
        ['keep']
      );
      d.detect();
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.deepStrictEqual(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('does not leak a rejection from a dropped cross-realm promise', async function () {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
      const foreign = vm.runInNewContext(
        "Promise.reject(new Error('boom'))"
      ) as Promise<string>;
      assert.strictEqual(foreign instanceof Promise, false);
      const d = new AttributeFilteringResourceDetector(
        detectorOf({ drop: foreign, keep: 1 }),
        ['keep']
      );
      d.detect();
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.deepStrictEqual(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('handles a detector with no attributes', function () {
    const d = new AttributeFilteringResourceDetector(detectorOf(undefined), [
      'x',
    ]);
    assert.deepStrictEqual(d.detect(), { attributes: undefined });
  });

  it('forwards the detection config to the wrapped detector', function () {
    let seen: unknown;
    const d = new AttributeFilteringResourceDetector({
      detect: cfg => {
        seen = cfg;
        return { attributes: {} };
      },
    });
    const cfg = { detectors: [] };
    d.detect(cfg);
    assert.strictEqual(seen, cfg);
  });
});
