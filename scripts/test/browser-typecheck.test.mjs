/**
 * Tests for the browser type-check.
 *
 * Run with `npm run test:scripts`.
 */

import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  checkBrowserProgram,
  forbiddenLocation,
  forbiddenReason,
} from '../lib/browser-typecheck.mjs';

const TOP = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');

describe('forbiddenReason', function () {
  const allowed = [
    '/repo/packages/opentelemetry-core/src/index.ts',
    '/repo/packages/opentelemetry-core/src/platform/browser/index.ts',
    '/repo/node_modules/typescript/lib/lib.dom.d.ts',
    '/repo/node_modules/zone.js/dist/zone.js.d.ts',
    '/repo/node_modules/@types/webpack-env/index.d.ts',
  ];
  for (const fileName of allowed) {
    it(`allows ${fileName}`, function () {
      assert.strictEqual(forbiddenReason(fileName), undefined);
    });
  }

  const forbidden = [
    ['/repo/node_modules/@types/node/index.d.ts', /Node\.js types/],
    ['/repo/node_modules/@types/node/ts5.6/index.d.ts', /Node\.js types/],
    ['/repo/packages/opentelemetry-core/dist/index.d.mts', /"paths" pattern/],
    ['/repo/packages/sdk-trace/src/platform/node/index.ts', /Node\.js-only/],
    ['C:\\repo\\packages\\sdk-trace\\dist\\index.d.mts', /"paths" pattern/],
  ];
  for (const [fileName, reason] of forbidden) {
    it(`forbids ${fileName}`, function () {
      assert.match(forbiddenReason(fileName) ?? '', reason);
    });
  }
});

describe('forbiddenLocation', function () {
  const cases = [
    [
      '/repo/node_modules/@types/node/ts5.6/index.d.ts',
      '/repo/node_modules/@types/node',
    ],
    [
      '/repo/packages/core/dist/platform/node/index.d.mts',
      '/repo/packages/core/dist',
    ],
    [
      'C:\\repo\\packages\\core\\dist\\index.d.mts',
      'C:/repo/packages/core/dist',
    ],
    [
      '/repo/packages/core/src/platform/node/index.ts',
      '/repo/packages/core/src/platform/node/index.ts',
    ],
  ];
  for (const [fileName, expected] of cases) {
    it(`reports ${fileName} as ${expected}`, function () {
      assert.strictEqual(forbiddenLocation(fileName), expected);
    });
  }
});

describe('checkBrowserProgram', function () {
  // Type-checking pulls in the DOM lib, which takes a few seconds cold.
  this.timeout(60_000);

  let dir;
  beforeEach(function () {
    // The compiler reports real paths; macOS tmpdir is behind a symlink.
    dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'browser-typecheck-'))
    );
  });
  afterEach(function () {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Write files into a fixture project, then check it with the root browser config. */
  function check(files, root = dir) {
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), content);
    }
    const tsconfig = path.join(root, 'tsconfig.json');
    fs.writeFileSync(
      tsconfig,
      JSON.stringify({
        extends: path.join(TOP, 'tsconfig.browser.json'),
        // The fixture lives outside the repo, so point type lookups back at it.
        compilerOptions: { typeRoots: [path.join(TOP, 'node_modules/@types')] },
        include: ['src/**/*.ts'],
        exclude: ['**/platform/node/**'],
      })
    );
    const { diagnostics, forbidden } = checkBrowserProgram(tsconfig);
    return {
      codes: diagnostics.map(d => d.code),
      forbidden: forbidden.map(f => f.location),
    };
  }

  it('passes browser code', function () {
    assert.deepStrictEqual(
      check({ 'src/index.ts': 'export const t = document.title;\n' }),
      { codes: [], forbidden: [] }
    );
  });

  it('reports Node.js globals', function () {
    const { codes } = check({
      'src/index.ts': "export const b = Buffer.from('x');\n",
    });
    assert.deepStrictEqual(codes, [2591]);
  });

  it('reports only the error for a config whose base is missing', function () {
    fs.writeFileSync(
      path.join(dir, 'tsconfig.json'),
      '{ "extends": "./missing.json" }'
    );
    const { diagnostics } = checkBrowserProgram(
      path.join(dir, 'tsconfig.json')
    );
    // TS5083: cannot read the base; TS18003: so no inputs. Nothing is type-checked.
    assert.deepStrictEqual(
      diagnostics.map(d => d.code),
      [5083, 18003]
    );
  });

  it('reports an include that matches nothing', function () {
    // TS18003: no inputs were found.
    assert.deepStrictEqual(check({}).codes, [18003]);
  });

  it('reports a missing config file', function () {
    const { diagnostics } = checkBrowserProgram(path.join(dir, 'nope.json'));
    assert.deepStrictEqual(
      diagnostics.map(d => d.code),
      [5083]
    );
  });

  it('forbids built workspace types', function () {
    const { codes, forbidden } = check({
      'src/index.ts': "export { x } from '../pkg/dist/index';\n",
      'pkg/dist/index.d.ts': "export { y as x } from './y';\n",
      'pkg/dist/y.d.ts': 'export declare const y: string;\n',
    });
    assert.deepStrictEqual(codes, []);
    assert.deepStrictEqual(forbidden, ['pkg/dist']);
  });

  it('forbids a Node.js-only module even when it type-checks', function () {
    const { codes, forbidden } = check({
      'src/index.ts': "export { x } from './platform/node/x';\n",
      'src/platform/node/x.ts': "export const x = 'node';\n",
    });
    assert.deepStrictEqual(codes, []);
    assert.deepStrictEqual(forbidden, ['src/platform/node/x.ts']);
  });

  it('forbids anything that pulls in Node.js types', function () {
    const { codes, forbidden } = check({
      'src/index.ts':
        '/// <reference types="node" />\nexport const b = Buffer.from(\'x\');\n',
    });
    // Buffer type-checks once Node.js types are loaded; only the guard catches it.
    assert.deepStrictEqual(codes, []);
    assert.deepStrictEqual(forbidden, [
      path
        .relative(dir, path.join(TOP, 'node_modules/@types/node'))
        .split(path.sep)
        .join('/'),
    ]);
  });

  it('ignores directory names above the project', function () {
    const root = path.join(dir, 'dist', 'platform', 'node', 'checkout');
    assert.deepStrictEqual(
      check({ 'src/index.ts': 'export const t = document.title;\n' }, root),
      { codes: [], forbidden: [] }
    );
  });
});
