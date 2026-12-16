/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { HttpInstrumentation } from '../../';
import type { AddressInfo } from 'net';
import * as sinon from 'sinon';
import { httpRequest } from '../utils/httpRequest';

const instrumentation = new HttpInstrumentation();
instrumentation.enable();
instrumentation.disable();

import * as http from 'http';
import type { TracerProvider } from '@opentelemetry/api';
import { trace, INVALID_SPAN_CONTEXT } from '@opentelemetry/api';

describe('HttpInstrumentation', () => {
  let server: http.Server;
  let serverPort = 0;

  describe('disable()', () => {
    let provider: TracerProvider;
    let startSpanStub: sinon.SinonStub;

    before(() => {
      provider = {
        getTracer: () => {
          startSpanStub = sinon
            .stub()
            .returns(trace.wrapSpanContext(INVALID_SPAN_CONTEXT));
          return { startSpan: startSpanStub } as any;
        },
      };
      instrumentation.enable();
      instrumentation.setTracerProvider(provider);

      server = http.createServer((request, response) => {
        response.end('Test Server Response');
      });

      server.listen(serverPort);
      server.once('listening', () => {
        serverPort = (server.address() as AddressInfo).port;
      });
    });

    afterEach(() => {
      sinon.restore();
    });

    after(() => {
      server.close();
    });

    describe('unpatch()', () => {
      it('should not call provider methods for creating span', async () => {
        instrumentation.disable();

        const testPath = '/incoming/unpatch/';
        const options = { host: 'localhost', path: testPath, port: serverPort };

        await httpRequest.get(options).then(() => {
          sinon.assert.notCalled(startSpanStub);
        });
      });
    });
  });
});
