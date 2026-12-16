/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Span } from '@opentelemetry/api';
import { context, SpanKind, propagation } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from '@opentelemetry/sdk-trace';
import * as assert from 'assert';
import { HttpInstrumentation } from '../../';
import { assertSpan } from '../utils/assertSpan';
import { DummyPropagation } from '../utils/DummyPropagation';

const instrumentation = new HttpInstrumentation();
instrumentation.enable();
instrumentation.disable();

import * as fs from 'fs';
import type * as net from 'net';
import * as https from 'https';
import type * as http from 'http';
import * as superagent from 'superagent';
import * as axios from 'axios';

const memoryExporter = new InMemorySpanExporter();
const customAttributeFunction = (span: Span): void => {
  span.setAttribute('span kind', SpanKind.CLIENT);
};

describe('Packages', () => {
  let server: https.Server;
  let serverOrigin: string;

  beforeEach(done => {
    memoryExporter.reset();
    context.setGlobalContextManager(
      new AsyncLocalStorageContextManager().enable()
    );

    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    server = https.createServer(
      {
        key: fs.readFileSync('test/fixtures/server-key.pem'),
        cert: fs.readFileSync('test/fixtures/server-cert.pem'),
      },
      (_request, response) => {
        response.end('Test Server Response');
      }
    );
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      serverOrigin = `https://${addr.address}:${addr.port}`;
      done();
    });
  });

  afterEach(() => {
    server.close();
    context.disable();
  });

  describe('get', () => {
    const provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: memoryExporter })],
    });
    instrumentation.setTracerProvider(provider);
    beforeEach(() => {
      memoryExporter.reset();
    });

    before(() => {
      propagation.setGlobalPropagator(new DummyPropagation());
      instrumentation.setConfig({
        applyCustomAttributesOnSpan: customAttributeFunction,
      });
      instrumentation.enable();
    });

    after(() => {
      propagation.disable();
      instrumentation.disable();
    });

    let resHeaders: http.IncomingHttpHeaders;
    [
      { name: 'axios', httpPackage: axios }, //keep first
      { name: 'superagent', httpPackage: superagent },
    ].forEach(({ name, httpPackage }) => {
      it(`should create a span for GET requests and add propagation headers by using ${name} package`, async () => {
        const urlparsed = new URL(`${serverOrigin}/search?q=axios`);
        const result = await httpPackage.get(urlparsed.href);
        if (!resHeaders) {
          const res = result as axios.AxiosResponse<unknown>;
          resHeaders = res.headers as any;
        }

        const spans = memoryExporter.getFinishedSpans();
        assert.strictEqual(spans.length, 2);
        const span = spans[1]; // client span
        const validations = {
          hostname: urlparsed.hostname,
          httpStatusCode: 200,
          httpMethod: 'GET',
          pathname: urlparsed.pathname,
          path: urlparsed.pathname + urlparsed.search,
          resHeaders,
          component: 'https',
        };

        assert.strictEqual(span.name, 'GET');

        switch (name) {
          case 'axios':
            assert.ok(
              result.request.getHeader(DummyPropagation.TRACE_CONTEXT_KEY)
            );
            assert.ok(
              result.request.getHeader(DummyPropagation.SPAN_CONTEXT_KEY)
            );
            break;
          case 'superagent':
            break;
          default:
            break;
        }
        assert.strictEqual(span.attributes['span kind'], SpanKind.CLIENT);
        assertSpan(span, SpanKind.CLIENT, validations);
      });
    });
  });
});
