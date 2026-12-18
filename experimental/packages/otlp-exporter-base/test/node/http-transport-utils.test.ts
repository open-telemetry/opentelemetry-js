/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as http from 'http';
import * as assert from 'assert';
import { PassThrough } from 'stream';
import {
  compressAndSend,
  sendWithHttp,
} from '../../src/platform/node/transport/http-transport-utils';
import { VERSION } from '../../src/version';

describe('compressAndSend', function () {
  it('compressAndSend on destroyed request should handle error', function (done) {
    const request = http.request({});
    request.destroy();
    compressAndSend(request, 'gzip', Buffer.from([1, 2, 3]), error => {
      try {
        assert.match(error.message, /socket hang up/);
        done();
      } catch (e) {
        done(e);
      }
    });
  });
});

describe('sendWithHttp', function () {
  let sentUserAgent: string;

  const requestFn: any = (
    url: URL,
    opts: http.RequestOptions,
    cb?: (res: http.IncomingMessage) => void
  ): http.ClientRequest => {
    sentUserAgent = (opts.headers as Record<string, string>)['User-Agent'];
    return http.request(url, opts, cb).destroy();
  };

  beforeEach(function () {
    sentUserAgent = '';
  });

  it('sends a request setting the default user-agent header', async function () {
    await sendWithHttp(
      requestFn,
      'http://localhost:8080',
      {},
      'gzip',
      undefined,
      new http.Agent(),
      Buffer.from([1, 2, 3]),
      100
    );
    assert.strictEqual(
      sentUserAgent,
      `OTel-OTLP-Exporter-JavaScript/${VERSION}`
    );
  });

  it('sends a request prepending the provided user-agent to the default one', async function () {
    await sendWithHttp(
      requestFn,
      'http://localhost:8080',
      {},
      'gzip',
      'Transport-User-Agent/1.2.3',
      new http.Agent(),
      Buffer.from([1, 2, 3]),
      100
    );
    assert.strictEqual(
      sentUserAgent,
      `Transport-User-Agent/1.2.3 OTel-OTLP-Exporter-JavaScript/${VERSION}`
    );
  });

  it('bounds request by timeoutMillis even if socket never connects', async function () {
    const fakeReq = new PassThrough() as unknown as http.ClientRequest;
    let destroyed = false;
    fakeReq.destroy = (() => {
      destroyed = true;
      return fakeReq;
    }) as any;
    fakeReq.setTimeout = (() => fakeReq) as any;

    const hangingRequestFn: any = () => fakeReq;

    const result = await sendWithHttp(
      hangingRequestFn,
      'http://10.255.255.1:4318/v1/traces',
      {},
      'none',
      undefined,
      new http.Agent(),
      Buffer.from([1, 2, 3]),
      25
    );

    assert.strictEqual(destroyed, true);
    assert.strictEqual(result.status, 'retryable');
    if (result.status === 'retryable') {
      assert.strictEqual(result.error?.message, 'Request timed out');
    }
  });

  it('treats timeout while streaming a 200 response body as success', async function () {
    const fakeReq = new PassThrough() as unknown as http.ClientRequest;
    let destroyed = false;
    fakeReq.destroy = (() => {
      destroyed = true;
      return fakeReq;
    }) as any;
    fakeReq.setTimeout = (() => fakeReq) as any;

    const streamingRequestFn: any = (
      _url: URL,
      _options: http.RequestOptions,
      cb: (res: http.IncomingMessage) => void
    ) => {
      const resStream = new PassThrough();
      const fakeRes = resStream as unknown as http.IncomingMessage;
      fakeRes.statusCode = 200;
      process.nextTick(() => {
        cb(fakeRes);
        resStream.write(Buffer.from('partial'));
        // Never ends before timeoutMillis
      });
      return fakeReq;
    };

    const result = await sendWithHttp(
      streamingRequestFn,
      'http://localhost:4318/v1/traces',
      {},
      'none',
      undefined,
      new http.Agent(),
      Buffer.from([1, 2, 3]),
      25
    );

    assert.strictEqual(destroyed, true);
    assert.strictEqual(result.status, 'success');
  });
});
