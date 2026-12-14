/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import { readDeclarativeConfig } from '../../src';
import type { ConfigProvider } from '@opentelemetry/api-config';
import type { ConfigPropertiesReader } from '../../src';

interface TestCfg {
  serverName?: string;
  requireParent?: boolean;
  maxLen?: number;
  ports?: number[];
  flags?: boolean[];
  headersToSpanAttributes?: {
    client?: { requestHeaders?: string[]; responseHeaders?: string[] };
    server?: { requestHeaders?: string[]; responseHeaders?: string[] };
  };
  limits?: { maxLen?: number };
  routes?: { path?: string; port?: number }[];
  severityMapping?: Record<string, string>;
}

describe('readDeclarativeConfig', function () {
  let warnings: string[];
  const diag = {
    verbose: () => {},
    debug: () => {},
    info: () => {},
    warn: (m: string) => warnings.push(m),
    error: () => {},
  };

  // A provider over in-memory blocks. `own` is keyed by instrumentation name.
  function provider(
    own: Record<string, Record<string, unknown>> = {},
    general: Record<string, unknown> = {}
  ): ConfigProvider {
    return {
      getInstrumentationConfig: (name: string) => own[name] ?? {},
      getGeneralInstrumentationConfig: () => general,
      getInstrumentationConfigRoot: () => ({ js: own, general }),
    };
  }

  beforeEach(function () {
    warnings = [];
  });

  it('maps own-block keys onto config fields', function () {
    const config = readDeclarativeConfig({
      configProvider: provider({
        '@otel/test': { server_name: 'srv', require_parent: true },
      }),
      instrumentationName: '@otel/test',
      reader: (own): Partial<TestCfg> => ({
        serverName: own.getString('server_name'),
        requireParent: own.getBoolean('require_parent'),
      }),
      diag,
    });
    assert.deepStrictEqual(config, { serverName: 'srv', requireParent: true });
    assert.deepStrictEqual(warnings, []);
  });

  it('omits keys absent from the config', function () {
    const config = readDeclarativeConfig({
      configProvider: provider({ '@otel/test': {} }),
      instrumentationName: '@otel/test',
      reader: (own): Partial<TestCfg> => ({
        serverName: own.getString('server_name'),
      }),
      diag,
    });
    assert.deepStrictEqual(config, {});
    assert.deepStrictEqual(warnings, []);
  });

  it('warns and skips on a type mismatch', function () {
    const config = readDeclarativeConfig({
      configProvider: provider({ '@otel/test': { server_name: 42 } }),
      instrumentationName: '@otel/test',
      reader: (own): Partial<TestCfg> => ({
        serverName: own.getString('server_name'),
      }),
      diag,
    });
    assert.deepStrictEqual(config, {});
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /expected "string", got "number"/);
  });

  it('reads a dotted source path into a nested field', function () {
    const config = readDeclarativeConfig({
      configProvider: provider(
        {},
        { http: { client: { request_captured_headers: ['a', 'b'] } } }
      ),
      instrumentationName: '@otel/test',
      reader: (_own, general): Partial<TestCfg> => ({
        headersToSpanAttributes: {
          client: {
            requestHeaders: general.getStringArray(
              'http.client.request_captured_headers'
            ),
          },
        },
      }),
      diag,
    });
    assert.deepStrictEqual(config, {
      headersToSpanAttributes: { client: { requestHeaders: ['a', 'b'] } },
    });
    assert.deepStrictEqual(warnings, []);
  });

  it('warns about own-block keys the reader did not read', function () {
    readDeclarativeConfig({
      configProvider: provider({
        '@otel/test': { server_name: 'srv', typo_key: 1 },
      }),
      instrumentationName: '@otel/test',
      reader: (own): Partial<TestCfg> => ({
        serverName: own.getString('server_name'),
      }),
      diag,
    });
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /unhandled.*typo_key/);
  });

  it('treats an explicit null as unset, without warning', function () {
    const config = readDeclarativeConfig({
      configProvider: provider({
        '@otel/test': { server_name: null, require_parent: null },
      }),
      instrumentationName: '@otel/test',
      reader: (own): Partial<TestCfg> => ({
        serverName: own.getString('server_name'),
        requireParent: own.getBoolean('require_parent'),
      }),
      diag,
    });
    assert.deepStrictEqual(config, {});
    assert.deepStrictEqual(warnings, []);
  });

  it('treats an explicit null in the general block as unset', function () {
    const config = readDeclarativeConfig({
      configProvider: provider(
        {},
        { http: { client: { request_captured_headers: null } } }
      ),
      instrumentationName: '@otel/test',
      reader: (_own, general): Partial<TestCfg> => ({
        headersToSpanAttributes: {
          client: {
            requestHeaders: general.getStringArray(
              'http.client.request_captured_headers'
            ),
          },
        },
      }),
      diag,
    });
    assert.deepStrictEqual(config, {});
    assert.deepStrictEqual(warnings, []);
  });

  it('does not report general-block keys outside its declared domains', function () {
    readDeclarativeConfig({
      configProvider: provider(
        {},
        {
          http: { client: { request_captured_headers: ['a'] } },
          db: { statement_sanitizer: true },
        }
      ),
      instrumentationName: '@otel/test',
      generalDomains: ['http'],
      reader: (_own, general): Partial<TestCfg> => ({
        headersToSpanAttributes: {
          client: {
            requestHeaders: general.getStringArray(
              'http.client.request_captured_headers'
            ),
          },
        },
      }),
      diag,
    });
    assert.deepStrictEqual(warnings, []);
  });

  it('reports unmapped keys inside its declared general domains', function () {
    readDeclarativeConfig({
      configProvider: provider(
        {},
        {
          http: { client: { known_methods: ['GET'] } },
          db: { statement_sanitizer: true },
        }
      ),
      instrumentationName: '@otel/test',
      generalDomains: ['http'],
      reader: (): Partial<TestCfg> => ({}),
      diag,
    });
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /unhandled.*http\.client\.known_methods/);
    assert.doesNotMatch(warnings[0], /statement_sanitizer/);
  });

  it('reports no general-block keys when no domains are declared', function () {
    readDeclarativeConfig({
      configProvider: provider({}, { db: { statement_sanitizer: true } }),
      instrumentationName: '@otel/test',
      reader: (): Partial<TestCfg> => ({}),
      diag,
    });
    assert.deepStrictEqual(warnings, []);
  });

  it('maps number, number[] and boolean[] properties', function () {
    const config = readDeclarativeConfig({
      configProvider: provider({
        '@otel/test': {
          max_len: 128,
          ports: [80, 443],
          flags: [true, false],
        },
      }),
      instrumentationName: '@otel/test',
      reader: (own): Partial<TestCfg> => ({
        maxLen: own.getNumber('max_len'),
        ports: own.getNumberArray('ports'),
        flags: own.getBooleanArray('flags'),
      }),
      diag,
    });
    assert.deepStrictEqual(config, {
      maxLen: 128,
      ports: [80, 443],
      flags: [true, false],
    });
    assert.deepStrictEqual(warnings, []);
  });

  it('rejects NaN for number properties', function () {
    const config = readDeclarativeConfig({
      configProvider: provider({ '@otel/test': { max_len: NaN } }),
      instrumentationName: '@otel/test',
      reader: (own): Partial<TestCfg> => ({
        maxLen: own.getNumber('max_len'),
      }),
      diag,
    });
    assert.deepStrictEqual(config, {});
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /expected "number", got "number"/);
  });

  it('warns when an array element has the wrong type', function () {
    const config = readDeclarativeConfig({
      configProvider: provider({
        '@otel/test': { ports: [80, '443'], flags: [true, 1] },
      }),
      instrumentationName: '@otel/test',
      reader: (own): Partial<TestCfg> => ({
        ports: own.getNumberArray('ports'),
        flags: own.getBooleanArray('flags'),
      }),
      diag,
    });
    assert.deepStrictEqual(config, {});
    assert.strictEqual(warnings.length, 2);
    assert.match(warnings[0], /expected array of numbers/);
    assert.match(warnings[1], /expected array of booleans/);
  });

  it('keeps sibling branches of the current config when merging nested fields', function () {
    const config = readDeclarativeConfig({
      configProvider: provider(
        {},
        { http: { client: { request_captured_headers: ['from-yaml'] } } }
      ),
      instrumentationName: '@otel/test',
      reader: (_own, general): Partial<TestCfg> => ({
        headersToSpanAttributes: {
          client: {
            requestHeaders: general.getStringArray(
              'http.client.request_captured_headers'
            ),
          },
        },
      }),
      currentConfig: {
        headersToSpanAttributes: {
          client: { responseHeaders: ['in-code-resp'] },
          server: { requestHeaders: ['in-code-server'] },
        },
      },
      diag,
    });
    assert.deepStrictEqual(config, {
      headersToSpanAttributes: {
        client: {
          responseHeaders: ['in-code-resp'],
          requestHeaders: ['from-yaml'],
        },
        server: { requestHeaders: ['in-code-server'] },
      },
    });
  });

  it('does not mutate the current config while merging', function () {
    const currentConfig = {
      headersToSpanAttributes: { server: { requestHeaders: ['keep'] } },
    };
    readDeclarativeConfig({
      configProvider: provider(
        {},
        { http: { client: { request_captured_headers: ['a'] } } }
      ),
      instrumentationName: '@otel/test',
      reader: (_own, general): Partial<TestCfg> => ({
        headersToSpanAttributes: {
          client: {
            requestHeaders: general.getStringArray(
              'http.client.request_captured_headers'
            ),
          },
        },
      }),
      currentConfig,
      diag,
    });
    assert.deepStrictEqual(currentConfig, {
      headersToSpanAttributes: { server: { requestHeaders: ['keep'] } },
    });
  });

  it('catches a throwing reader and warns, without applying config', function () {
    const config = readDeclarativeConfig({
      configProvider: provider({ '@otel/test': { server_name: 'srv' } }),
      instrumentationName: '@otel/test',
      reader: (): Partial<TestCfg> => {
        throw new Error('boom');
      },
      diag,
    });
    assert.deepStrictEqual(config, {});
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], /error reading declarative config.*boom/);
  });

  describe('getStructured', function () {
    it('reads a nested mapping', function () {
      const config = readDeclarativeConfig({
        configProvider: provider({
          '@otel/test': { limits: { max_len: 8 } },
        }),
        instrumentationName: '@otel/test',
        reader: (own): Partial<TestCfg> => ({
          limits: { maxLen: own.getStructured('limits')?.getNumber('max_len') },
        }),
        diag,
      });
      assert.deepStrictEqual(config, { limits: { maxLen: 8 } });
      assert.deepStrictEqual(warnings, []);
    });

    it('returns undefined for a missing or null mapping, without warning', function () {
      let missing: ConfigPropertiesReader | undefined;
      let nulled: ConfigPropertiesReader | undefined;
      readDeclarativeConfig({
        configProvider: provider({ '@otel/test': { limits: null } }),
        instrumentationName: '@otel/test',
        reader: (own): Partial<TestCfg> => {
          missing = own.getStructured('nope');
          nulled = own.getStructured('limits');
          return {};
        },
        diag,
      });
      assert.strictEqual(missing, undefined);
      assert.strictEqual(nulled, undefined);
      assert.deepStrictEqual(warnings, []);
    });

    it('warns and returns undefined when the property is not a mapping', function () {
      const results: unknown[] = [];
      readDeclarativeConfig({
        configProvider: provider({
          '@otel/test': { a: 'x', b: [{ c: 1 }] },
        }),
        instrumentationName: '@otel/test',
        reader: (own): Partial<TestCfg> => {
          results.push(own.getStructured('a'), own.getStructured('b'));
          return {};
        },
        diag,
      });
      assert.deepStrictEqual(results, [undefined, undefined]);
      assert.match(
        warnings[0],
        /"instrumentation\/development\.js\.@otel\/test\.a": expected mapping/
      );
      assert.match(
        warnings[1],
        /"instrumentation\/development\.js\.@otel\/test\.b": expected mapping/
      );
    });

    it('reports unread keys inside a nested mapping with their full path', function () {
      readDeclarativeConfig({
        configProvider: provider({
          '@otel/test': { limits: { max_len: 8, max_lne: 9 } },
        }),
        instrumentationName: '@otel/test',
        reader: (own): Partial<TestCfg> => ({
          limits: { maxLen: own.getStructured('limits')?.getNumber('max_len') },
        }),
        diag,
      });
      assert.deepStrictEqual(warnings, [
        'unhandled declarative configuration properties: ["instrumentation/development.js.@otel/test.limits.max_lne"]',
      ]);
    });

    it('reads a mapping in the general block', function () {
      const config = readDeclarativeConfig({
        configProvider: provider(
          {},
          { http: { client: { request_captured_headers: ['a'] } } }
        ),
        instrumentationName: '@otel/test',
        generalDomains: ['http'],
        reader: (_own, general): Partial<TestCfg> => ({
          headersToSpanAttributes: {
            client: {
              requestHeaders: general
                .getStructured('http.client')
                ?.getStringArray('request_captured_headers'),
            },
          },
        }),
        diag,
      });
      assert.deepStrictEqual(config, {
        headersToSpanAttributes: { client: { requestHeaders: ['a'] } },
      });
      assert.deepStrictEqual(warnings, []);
    });
  });

  describe('getStructuredList', function () {
    it('reads a list of mappings', function () {
      const config = readDeclarativeConfig({
        configProvider: provider({
          '@otel/test': {
            routes: [{ path: '/a', port: 80 }, { path: '/b' }],
          },
        }),
        instrumentationName: '@otel/test',
        reader: (own): Partial<TestCfg> => ({
          routes: own.getStructuredList('routes')?.map(r => ({
            path: r.getString('path'),
            port: r.getNumber('port'),
          })),
        }),
        diag,
      });
      assert.deepStrictEqual(config, {
        routes: [
          { path: '/a', port: 80 },
          { path: '/b', port: undefined },
        ],
      });
      assert.deepStrictEqual(warnings, []);
    });

    it('returns an empty array for an empty list', function () {
      let routes: ConfigPropertiesReader[] | undefined;
      readDeclarativeConfig({
        configProvider: provider({ '@otel/test': { routes: [] } }),
        instrumentationName: '@otel/test',
        reader: (own): Partial<TestCfg> => {
          routes = own.getStructuredList('routes');
          return {};
        },
        diag,
      });
      assert.deepStrictEqual(routes, []);
      assert.deepStrictEqual(warnings, []);
    });

    it('returns undefined for a missing or null list, without warning', function () {
      const results: unknown[] = [];
      readDeclarativeConfig({
        configProvider: provider({ '@otel/test': { routes: null } }),
        instrumentationName: '@otel/test',
        reader: (own): Partial<TestCfg> => {
          results.push(
            own.getStructuredList('routes'),
            own.getStructuredList('nope')
          );
          return {};
        },
        diag,
      });
      assert.deepStrictEqual(results, [undefined, undefined]);
      assert.deepStrictEqual(warnings, []);
    });

    it('warns and returns undefined unless every item is a mapping', function () {
      const results: unknown[] = [];
      readDeclarativeConfig({
        configProvider: provider({
          '@otel/test': {
            a: { path: '/a' },
            b: ['/a'],
            c: [{ path: '/a' }, null],
          },
        }),
        instrumentationName: '@otel/test',
        reader: (own): Partial<TestCfg> => {
          results.push(
            own.getStructuredList('a'),
            own.getStructuredList('b'),
            own.getStructuredList('c')
          );
          return {};
        },
        diag,
      });
      assert.deepStrictEqual(results, [undefined, undefined, undefined]);
      const typeWarnings = warnings.filter(w =>
        w.startsWith('unexpected type')
      );
      assert.strictEqual(typeWarnings.length, 3);
      for (const w of typeWarnings) {
        assert.match(w, /expected list of mappings/);
      }
    });

    it('reports unread keys inside list items with an index', function () {
      readDeclarativeConfig({
        configProvider: provider({
          '@otel/test': {
            routes: [{ path: '/a' }, { path: '/b', prot: 80 }],
          },
        }),
        instrumentationName: '@otel/test',
        reader: (own): Partial<TestCfg> => ({
          routes: own
            .getStructuredList('routes')
            ?.map(r => ({ path: r.getString('path') })),
        }),
        diag,
      });
      assert.deepStrictEqual(warnings, [
        'unhandled declarative configuration properties: ["instrumentation/development.js.@otel/test.routes[1].prot"]',
      ]);
    });

    it('reports every item key when the list is not read', function () {
      readDeclarativeConfig({
        configProvider: provider({
          '@otel/test': { routes: [{ path: '/a' }, { path: '/b' }] },
        }),
        instrumentationName: '@otel/test',
        reader: (): Partial<TestCfg> => ({}),
        diag,
      });
      assert.deepStrictEqual(warnings, [
        'unhandled declarative configuration properties: ["instrumentation/development.js.@otel/test.routes[0].path","instrumentation/development.js.@otel/test.routes[1].path"]',
      ]);
    });

    it('reports an unread empty list or scalar list by its own path', function () {
      readDeclarativeConfig({
        configProvider: provider({
          '@otel/test': { empty: [], ports: [80] },
        }),
        instrumentationName: '@otel/test',
        reader: (): Partial<TestCfg> => ({}),
        diag,
      });
      assert.deepStrictEqual(warnings, [
        'unhandled declarative configuration properties: ["instrumentation/development.js.@otel/test.empty","instrumentation/development.js.@otel/test.ports"]',
      ]);
    });
  });

  describe('getPropertyKeys', function () {
    it('returns the keys present on the node', function () {
      let keys: string[] | undefined;
      let nestedKeys: string[] | undefined;
      readDeclarativeConfig({
        configProvider: provider({
          '@otel/test': { a: 1, b: null, c: { d: 1 } },
        }),
        instrumentationName: '@otel/test',
        reader: (own): Partial<TestCfg> => {
          keys = own.getPropertyKeys();
          nestedKeys = own.getStructured('c')?.getPropertyKeys();
          return {};
        },
        diag,
      });
      assert.deepStrictEqual(keys, ['a', 'b', 'c']);
      assert.deepStrictEqual(nestedKeys, ['d']);
    });

    it('marks nothing as read', function () {
      readDeclarativeConfig({
        configProvider: provider({ '@otel/test': { a: 1 } }),
        instrumentationName: '@otel/test',
        reader: (own): Partial<TestCfg> => {
          own.getPropertyKeys();
          return {};
        },
        diag,
      });
      assert.deepStrictEqual(warnings, [
        'unhandled declarative configuration properties: ["instrumentation/development.js.@otel/test.a"]',
      ]);
    });
  });

  describe('winston-shaped severity mapping', function () {
    const name = '@opentelemetry/instrumentation-winston';

    it('reads a list of mappings', function () {
      // severity_mapping:
      //   - level: verbose
      //     severity: debug
      //   - level: silly
      //     severty: trace
      const config = readDeclarativeConfig({
        configProvider: provider({
          [name]: {
            severity_mapping: [
              { level: 'verbose', severity: 'debug' },
              { level: 'silly', severty: 'trace' },
            ],
          },
        }),
        instrumentationName: name,
        reader: (own): Partial<TestCfg> => {
          const entries = own.getStructuredList('severity_mapping');
          if (!entries) return {};
          const severityMapping: Record<string, string> = {};
          for (const entry of entries) {
            const level = entry.getString('level');
            const severity = entry.getString('severity');
            if (level !== undefined && severity !== undefined) {
              severityMapping[level] = severity;
            }
          }
          return { severityMapping };
        },
        diag,
      });
      assert.deepStrictEqual(config, {
        severityMapping: { verbose: 'debug' },
      });
      assert.deepStrictEqual(warnings, [
        `unhandled declarative configuration properties: ["instrumentation/development.js.${name}.severity_mapping[1].severty"]`,
      ]);
    });

    it('reads a mapping with arbitrary keys', function () {
      // severity_mapping:
      //   verbose: debug
      //   silly: 7
      const config = readDeclarativeConfig({
        configProvider: provider({
          [name]: { severity_mapping: { verbose: 'debug', silly: 7 } },
        }),
        instrumentationName: name,
        reader: (own): Partial<TestCfg> => {
          const mapping = own.getStructured('severity_mapping');
          if (!mapping) return {};
          const severityMapping: Record<string, string> = {};
          for (const level of mapping.getPropertyKeys()) {
            const severity = mapping.getString(level);
            if (severity !== undefined) {
              severityMapping[level] = severity;
            }
          }
          return { severityMapping };
        },
        diag,
      });
      assert.deepStrictEqual(config, {
        severityMapping: { verbose: 'debug' },
      });
      assert.deepStrictEqual(warnings, [
        `unexpected type for declarative config property "instrumentation/development.js.${name}.severity_mapping.silly": expected "string", got "number"`,
      ]);
    });
  });

  it('returns an empty object when nothing is declared', function () {
    const config = readDeclarativeConfig({
      configProvider: provider({}, {}),
      instrumentationName: '@otel/test',
      reader: (own): Partial<TestCfg> => ({
        serverName: own.getString('server_name'),
      }),
      diag,
    });
    assert.deepStrictEqual(config, {});
    assert.deepStrictEqual(warnings, []);
  });
});
