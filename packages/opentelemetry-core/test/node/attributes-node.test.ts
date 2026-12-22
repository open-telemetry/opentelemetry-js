/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { setFlagsFromString } from 'v8';
import { runInNewContext } from 'vm';
import {
  cleanAttributes,
  isAnyValue,
  isSimpleAttributeValue,
} from '../../src/common/attributes';

const NO_ATTR_LIMITS = {
  attributeCountLimit: Infinity,
  attributeValueLengthLimit: Infinity,
};

describe('Buffer attributes', () => {
  const buf = Buffer.from('hello');

  assert.equal(isAnyValue(buf), true);

  assert.equal(isSimpleAttributeValue(buf), false);

  const cleaned = cleanAttributes({ buf }, NO_ATTR_LIMITS);
  assert.deepStrictEqual(cleaned.attributes, { buf });
  assert.equal(cleaned.droppedAttributesCount, 0);

  const cleaned2 = cleanAttributes(
    {
      buf: Buffer.from('hello'), // truncate
      recursive: [
        {
          buf: Buffer.from('hello'), // truncate
        },
      ],
    },
    {
      attributeCountLimit: Infinity,
      attributeValueLengthLimit: 3,
    }
  );

  assert.deepEqual(cleaned2.attributes, {
    buf: Buffer.from('hel'),
    recursive: [
      {
        buf: Buffer.from('hel'),
      },
    ],
  });
  assert.equal(cleaned2.droppedAttributesCount, 0);
});

describe('memory retained by truncated attributes', () => {
  const limits = {
    attributeCountLimit: Infinity,
    attributeValueLengthLimit: 1024,
  };

  it('copies a truncated Buffer out of the original', () => {
    const { attributes } = cleanAttributes(
      { buf: Buffer.alloc(1024 * 1024, 'x') },
      limits
    );

    const buf = attributes?.buf as Buffer;
    assert.ok(Buffer.isBuffer(buf));
    assert.deepStrictEqual(buf, Buffer.alloc(1024, 'x'));
    // A view of the original would report the size of the original here.
    assert.strictEqual(buf.buffer.byteLength, 1024);
  });

  it('does not keep the original of a truncated string alive', () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const originalSize = 32 * 1024 * 1024;

    // In a function of its own, so that no local or temporary of this test still
    // refers to the original. `JSON.stringify` makes the original one flat
    // string, as a request body would be, and not the rope that `repeat` builds.
    const clean = () =>
      cleanAttributes(
        { str: JSON.stringify('x'.repeat(originalSize)) },
        limits
      );

    gc();
    const before = process.memoryUsage().heapUsed;
    const { attributes } = clean();
    gc();
    const retained = process.memoryUsage().heapUsed - before;

    assert.strictEqual(attributes?.str, '"' + 'x'.repeat(1023));
    assert.ok(retained < originalSize / 2, `retained ${retained} bytes`);
  });
});
