/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as eagerDeps from '../src/deps/eager';
import * as lazyDeps from '../src/deps/lazy';

// The CommonJS build resolves #deps to lazy.ts and the ESM build to eager.ts.
// Each eager loader takes its return type from lazy.ts, so the compiler checks
// the members; these tests check that the two files expose the same loaders
// and that each loader hands back the same values in both variants.
describe('#deps variants', () => {
  it('export the same loaders', () => {
    assert.deepStrictEqual(
      Object.keys(eagerDeps).sort(),
      Object.keys(lazyDeps).sort()
    );
  });

  for (const name of Object.keys(lazyDeps) as Array<keyof typeof lazyDeps>) {
    it(`${name} returns the same members from both variants`, () => {
      const fromLazy = lazyDeps[name]() as unknown as Record<string, unknown>;
      const fromEager = eagerDeps[name]() as unknown as Record<string, unknown>;
      for (const member of Object.keys(fromEager)) {
        assert.notStrictEqual(fromEager[member], undefined, member);
        assert.strictEqual(fromEager[member], fromLazy[member], member);
      }
    });
  }
});
