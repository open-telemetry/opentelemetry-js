/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import type * as http from 'http';
import type * as https from 'https';
import * as zlib from 'zlib';
import { Readable } from 'stream';
import type { ExportResponse } from '../../../export-response';
import {
  isExportHTTPErrorRetryable,
  parseRetryAfterToMills,
} from '../../../is-export-retryable';
import { OTLPExporterError } from '../../../types';
import { VERSION } from '../../../version';

const DEFAULT_USER_AGENT = `OTel-OTLP-Exporter-JavaScript/${VERSION}`;

/**
 * Maximum response body size (4 MB) that the HTTP transport will read.
 * If the server sends more data the connection is destroyed and the export
 * is treated as a non-retryable error regardless of status code.
 */
export const MAX_RESPONSE_BODY_SIZE = 4 * 1024 * 1024;

/**
 * Sends data using http
 * @param request
 * @param url
 * @param headers
 * @param compression
 * @param userAgent
 * @param agent
 * @param data
 * @param timeoutMillis
 */
export function sendWithHttp(
  request: typeof https.request | typeof http.request,
  url: string,
  headers: Record<string, string>,
  compression: 'gzip' | 'none',
  userAgent: string | undefined,
  agent: http.Agent | https.Agent,
  data: Uint8Array,
  timeoutMillis: number
): Promise<ExportResponse> {
  return new Promise<ExportResponse>(resolve => {
    const parsedUrl = new URL(url);

    if (userAgent) {
      headers['User-Agent'] = `${userAgent} ${DEFAULT_USER_AGENT}`;
    } else {
      headers['User-Agent'] = DEFAULT_USER_AGENT;
    }

    const options: http.RequestOptions | https.RequestOptions = {
      method: 'POST',
      headers,
      agent,
    };

    let responseSucceeded = false;

    const req = request(parsedUrl, options, (res: http.IncomingMessage) => {
      if (res.statusCode && res.statusCode <= 299) {
        responseSucceeded = true;
      }
      const responseData: Buffer[] = [];
      let responseSize = 0;
      res.on('data', (chunk: Buffer) => {
        responseSize += chunk.length;
        if (responseSize > MAX_RESPONSE_BODY_SIZE) {
          const sizeError = new Error(
            `OTLP export response body exceeded size limit of ${MAX_RESPONSE_BODY_SIZE} bytes`
          );
          // Oversized responses are treated as non-retryable errors
          // regardless of status code.
          // Resolve before destroying: res.destroy() tears down the socket which
          // triggers ECONNRESET on req.on('error'), so, resolving first makes that
          // a no-op. res.on('error') does not fire because destroy() is called
          // without an error argument.
          finish({ status: 'failure', error: sizeError });
          res.destroy();
          return;
        }
        responseData.push(chunk);
      });

      res.on('end', () => {
        if (res.statusCode && res.statusCode <= 299) {
          finish({
            status: 'success',
            data: Buffer.concat(responseData),
          });
        } else if (
          res.statusCode &&
          isExportHTTPErrorRetryable(res.statusCode)
        ) {
          finish({
            status: 'retryable',
            retryInMillis: parseRetryAfterToMills(res.headers['retry-after']),
          });
        } else {
          const error = new OTLPExporterError(
            res.statusMessage,
            res.statusCode,
            Buffer.concat(responseData).toString()
          );
          finish({
            status: 'failure',
            error,
          });
        }
      });

      res.on('error', (error: Error) => {
        // Note: 'end' may still be emitted after 'error' on the same response object, since we're resolving a promise,
        // the first call to finish() will determine the final state.
        if (res.statusCode && res.statusCode <= 299) {
          // If the response is successful but an error occurs while reading the response,
          // we consider it a success since the data has been sent successfully.
          finish({
            status: 'success',
          });
        } else if (
          res.statusCode &&
          isExportHTTPErrorRetryable(res.statusCode)
        ) {
          finish({
            status: 'retryable',
            error: error,
            retryInMillis: parseRetryAfterToMills(res.headers['retry-after']),
          });
        } else {
          finish({
            status: 'failure',
            error,
          });
        }
      });
    });

    let settled = false;
    const onTimeout = () => {
      req.destroy();
      if (responseSucceeded) {
        finish({
          status: 'success',
        });
      } else {
        finish({
          status: 'retryable',
          error: new Error('Request timed out'),
        });
      }
    };
    const timer = setTimeout(onTimeout, timeoutMillis);

    const finish = (result: ExportResponse) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    req.setTimeout(timeoutMillis, onTimeout);

    req.on('error', (error: Error) => {
      if (isHttpTransportNetworkErrorRetryable(error)) {
        finish({
          status: 'retryable',
          error,
        });
      } else {
        finish({
          status: 'failure',
          error,
        });
      }
    });

    compressAndSend(req, compression, data, (error: Error) => {
      finish({
        status: 'failure',
        error,
      });
    });
  });
}

export function compressAndSend(
  req: http.ClientRequest,
  compression: 'gzip' | 'none',
  data: Uint8Array,
  onError: (error: Error) => void
) {
  let dataStream = readableFromUint8Array(data);

  if (compression === 'gzip') {
    req.setHeader('Content-Encoding', 'gzip');
    dataStream = dataStream
      .on('error', onError)
      .pipe(zlib.createGzip())
      .on('error', onError);
  }

  dataStream.pipe(req).on('error', onError);
}

function readableFromUint8Array(buff: string | Uint8Array): Readable {
  const readable = new Readable();
  readable.push(buff);
  readable.push(null);

  return readable;
}

function isHttpTransportNetworkErrorRetryable(error: Error): boolean {
  const RETRYABLE_NETWORK_ERROR_CODES = new Set([
    'ECONNRESET',
    'ECONNREFUSED',
    'EPIPE',
    'ETIMEDOUT',
    'EAI_AGAIN',
    'ENOTFOUND',
    'ENETUNREACH',
    'EHOSTUNREACH',
  ]);

  if ('code' in error && typeof error.code === 'string') {
    return RETRYABLE_NETWORK_ERROR_CODES.has(error.code);
  }

  return false;
}
