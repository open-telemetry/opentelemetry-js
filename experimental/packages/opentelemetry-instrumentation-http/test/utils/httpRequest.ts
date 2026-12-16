/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as http from 'http';
import type { URL } from 'url';

type GetResult = Promise<{
  data: string;
  statusCode: number | undefined;
  resHeaders: http.IncomingHttpHeaders;
  reqHeaders: http.OutgoingHttpHeaders;
  method: string | undefined;
  address?: string;
  clientRemotePort?: number;
  clientRemoteAddress?: string;
  req: http.OutgoingMessage;
  res: http.IncomingMessage;
}>;

function get(input: string | URL, options?: http.RequestOptions): GetResult;
function get(input: http.RequestOptions): GetResult;
function get(input: any, options?: any): GetResult {
  return new Promise((resolve, reject) => {
    // eslint-disable-next-line prefer-const
    let req: http.ClientRequest;

    // Only settle on request *close* event.
    // This ensures that callers cannot race the instrumentation, which does
    // not guarantee having completed a span until the request 'close' event.
    let settle: [Function, unknown] | undefined;
    const resolveOnClose = (result: any) => { if (!settle) settle = [resolve, result]; };
    const rejectOnClose = (err: any) => { if (!settle) settle = [reject, err]; };

    function onGetResponseCb(resp: http.IncomingMessage): void {
      const res = resp as unknown as http.IncomingMessage & {
        req: http.IncomingMessage;
      };
      let data = '';
      resp.on('data', chunk => {
        data += chunk;
      });
      resp.on('end', () => {
        resolveOnClose({
          data,
          statusCode: res.statusCode,
          reqHeaders: req.getHeaders ? req.getHeaders() : (req as any)._headers,
          resHeaders: res.headers,
          method: res.req.method,
          address: req.socket?.remoteAddress,
          clientRemotePort: res.req.socket?.localPort,
          clientRemoteAddress: res.req.socket?.localAddress,
          req,
          res,
        });
      });
      resp.on('error', err => {
        rejectOnClose(err);
      });
    }
    req =
      options != null
        ? http.get(input, options, onGetResponseCb)
        : http.get(input, onGetResponseCb);
    req.on('error', err => {
      rejectOnClose(err);
    });
    req.on('timeout', () => {
      const err = new Error('timeout');
      req.emit('error', err);
      rejectOnClose(err);
    });
    req.on('close', () => {
      if (!settle) {
        throw new Error('internal error: neither resolveOnClose, nor rejectOnClose were called');
      }
      settle[0](settle[1]);
    });
    return req;
  });
}

export const httpRequest = {
  get,
};
