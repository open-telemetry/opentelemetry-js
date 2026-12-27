/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { IExporterTransport } from '../../../exporter-transport';
import type { ExportResponse } from '../../../export-response';
import { context, diag } from '@opentelemetry/api';
import { suppressTracing } from '@opentelemetry/core';
import {
  isExportHTTPErrorRetryable,
  parseRetryAfterToMills,
} from '../../../is-export-retryable';
import type { HeadersFactory } from '../../../configuration/otlp-http-configuration';

/**
 * Maximum total body size for concurrent keepalive requests.
 * Browsers enforce a 64KiB cumulative limit across all pending keepalive requests.
 * We use 60KB to leave headroom for headers.
 * @see https://github.com/whatwg/fetch/issues/679
 * @see https://blog.huli.tw/2025/01/06/en/navigator-sendbeacon-64kib-and-source-code/
 */
const MAX_KEEPALIVE_BODY_SIZE = 60 * 1024;

/**
 * Maximum concurrent keepalive requests.
 * Chrome enforces 9 concurrent keepalive fetch requests per renderer process.
 * @see https://github.com/whatwg/fetch/issues/679
 * Quote: "If the renderer process is processing more than 9 requests with keepalive set, we reject a new request"
 */
const MAX_KEEPALIVE_REQUESTS = 9;

/**
 * Track cumulative body size charged against the keepalive budget.
 * This is necessary because the 64KiB limit is cumulative, not per-request.
 * Charged from request start until the response body drains, which is later
 * than the request completing: that is when the browser gives the quota back.
 */
let pendingBodySize = 0;

/**
 * Track number of requests holding keepalive budget, on the same terms as
 * {@link pendingBodySize}.
 */
let pendingKeepaliveCount = 0;

const SUPPORTED_COMPRESSIONS = [
  'gzip',
] as const satisfies readonly CompressionFormat[];
type SupportedCompression = (typeof SUPPORTED_COMPRESSIONS)[number];

export interface FetchTransportParameters {
  url: string;
  headers: HeadersFactory;
  compression: 'gzip' | 'none';
}

class FetchTransport implements IExporterTransport {
  private _parameters: FetchTransportParameters;
  private _compression: SupportedCompression | 'none';
  private _compressedBodyByData = new WeakMap<Uint8Array, Uint8Array>();

  constructor(parameters: FetchTransportParameters) {
    this._parameters = parameters;
    const { compression } = parameters;
    if (compression === 'none' || isSupportedCompression(compression)) {
      this._compression = compression;
    } else {
      diag.warn(
        `compression '${String(compression)}' is not supported, sending exports uncompressed`
      );
      this._compression = 'none';
    }
  }

  async send(data: Uint8Array, timeoutMillis: number): Promise<ExportResponse> {
    // Captured before the first `await`, which a synchronous context manager
    // would not survive.
    const suppressedContext = suppressTracing(context.active());

    const abortController = new AbortController();
    const deadline = performance.now() + timeoutMillis;
    const abortTimer = setTimeout(() => abortController.abort(), timeoutMillis);

    // Compressed first so that the keepalive budget counts the bytes sent.
    const compressed =
      this._compression === 'none'
        ? undefined
        : await this._compress(data, this._compression, abortController.signal);
    const body = compressed ?? data;

    // Fetch API may be wrapped by an instrumentation like `@opentelemetry/instrumentation-fetch`.
    // In that case the instrumentation would create a new Span for this request,
    // creating an indirect endless loop Export -> Span -> Export.
    // `__original` lets the call bypass one wrapper; the suppressed context
    // below covers a `fetch` that was wrapped more than once.
    let fetchApi = globalThis.fetch;
    // @ts-expect-error -- fetch could be wrapped
    if (typeof fetchApi.__original === 'function') {
      // @ts-expect-error -- fetch could be wrapped
      fetchApi = fetchApi.__original;
    }

    const requestSize = body.byteLength;

    // Determine if we can use keepalive based on cumulative browser limits.
    // We must check BEFORE adding to pending totals to avoid exceeding limits.
    const wouldExceedSize =
      pendingBodySize + requestSize > MAX_KEEPALIVE_BODY_SIZE;
    const wouldExceedCount = pendingKeepaliveCount >= MAX_KEEPALIVE_REQUESTS;
    const useKeepalive = !wouldExceedSize && !wouldExceedCount;

    if (useKeepalive) {
      pendingBodySize += requestSize;
      pendingKeepaliveCount++;
    } else {
      const reason = wouldExceedSize ? 'size limit' : 'count limit';
      diag.debug(
        `keepalive disabled: ${(requestSize / 1024).toFixed(1)}KB payload, ${pendingKeepaliveCount} pending (${reason})`
      );
    }

    // Idempotent so that a double call cannot drive the counters negative,
    // which would defeat the cap check above for every later request.
    let released = false;
    const release = () => {
      if (released) {
        return;
      }
      released = true;
      if (useKeepalive) {
        pendingBodySize -= requestSize;
        pendingKeepaliveCount--;
      }
      clearTimeout(abortTimer);
    };
    let drainOwnsCleanup = false;

    try {
      const url = new URL(this._parameters.url);
      // Resolve headers before entering the suppressed fetch context.
      const headers = new Headers(await this._parameters.headers());
      if (compressed) {
        headers.set('Content-Encoding', this._compression);
      }
      // The timer runs as a task, so it cannot fire while compression and the
      // headers factory settle through microtasks alone.
      if (performance.now() >= deadline) {
        abortController.abort();
      }
      const response = await context.with(suppressedContext, () =>
        fetchApi(url.href, {
          method: 'POST',
          headers,
          body,
          signal: abortController.signal,
          keepalive: useKeepalive,
          // `location.origin` reports the URL's origin even when the document's
          // origin is opaque ("null", e.g. a sandboxed iframe), where a
          // same-origin request is rejected; `globalThis.origin` does not.
          mode: globalThis.location
            ? globalThis.origin === url.origin
              ? 'same-origin'
              : 'cors'
            : 'no-cors',
        })
      );

      // Not awaited: the status already decides the export outcome, and a
      // collector that stalls mid-body must not hold up the caller.
      const drained = drainResponseBody(response);
      // Timer stays armed through the drain: an abort errors the body, so a
      // stalled drain still settles rather than holding the budget forever.
      // Released on rejection too, though the drain swallows its errors today:
      // a missed release would hold the keepalive budget for the page's life.
      void drained.then(release, release);
      // Set before any return, or `finally` frees the budget before it drains.
      drainOwnsCleanup = true;

      if (response.status >= 200 && response.status <= 299) {
        diag.debug(`export response success (status: ${response.status})`);
        return { status: 'success' };
      } else if (isExportHTTPErrorRetryable(response.status)) {
        diag.warn(`export response retryable (status: ${response.status})`);
        const retryAfter = response.headers.get('Retry-After');
        const retryInMillis = parseRetryAfterToMills(retryAfter);
        return { status: 'retryable', retryInMillis };
      }
      diag.error(`export response failure (status: ${response.status})`);
      return {
        status: 'failure',
        error: new Error(
          `Fetch request failed with non-retryable status ${response.status}`
        ),
      };
    } catch (error) {
      if (isFetchNetworkErrorRetryable(error)) {
        diag.warn(`export request retryable (network error: ${error})`);
        return {
          status: 'retryable',
          error: new Error('Fetch request encountered a network error', {
            cause: error,
          }),
        };
      }
      diag.error(`export request failure (error: ${error})`);
      return {
        status: 'failure',
        error: new Error('Fetch request errored', { cause: error }),
      };
    } finally {
      // Cleanup here only for a failure before the response arrived; past that
      // point the drain owns it.
      if (!drainOwnsCleanup) {
        release();
      }
    }
  }

  shutdown() {
    // Intentionally left empty, nothing to do.
  }

  private async _compress(
    data: Uint8Array,
    format: CompressionFormat,
    signal: AbortSignal
  ): Promise<Uint8Array | undefined> {
    const cached = this._compressedBodyByData.get(data);
    if (cached) {
      return cached;
    }
    try {
      const compressed = await compressWithCompressionStream(
        data,
        format,
        signal
      );
      this._compressedBodyByData.set(data, compressed);
      return compressed;
    } catch (error) {
      // Not warned on timeout: `fetch` rejects on the aborted signal, so nothing
      // is sent.
      if (!signal.aborted) {
        diag.warn(
          `${format} compression failed, sending export uncompressed: ${error}`
        );
      }
      return undefined;
    }
  }
}

/**
 * Creates an exporter transport that uses `fetch` to send the data
 * @param parameters applied to each request made by transport
 */
export function createFetchTransport(
  parameters: FetchTransportParameters
): IExporterTransport {
  return new FetchTransport(parameters);
}

function isFetchNetworkErrorRetryable(error: unknown): boolean {
  return error instanceof TypeError && !error.cause;
}

/**
 * Reads the response body to its end and discards it.
 *
 * Chromium gives the request's share of the keepalive quota back only once the
 * response body has been read to the end, and it skips the buffering consumer
 * that would otherwise drain the body on its own when the response carries a
 * `Cache-Control: no-store` header, which collectors commonly send. Leaving the
 * body unread then leaks the quota until the document goes away and every
 * following keepalive export stays pending forever. Cancelling the body is the
 * client-abort path and releases the quota far more slowly than reading it to
 * the end, so the body is read rather than cancelled.
 *
 * Never rejects. Its settlement, not its outcome, is what releases the
 * request's keepalive budget, so a caller that ignores it leaks that budget
 * for the life of the document.
 *
 * @see https://fetch.spec.whatwg.org/#fetch-processresponseendofbody
 * @see https://issues.chromium.org/issues/546438373
 */
async function drainResponseBody(response: Response): Promise<void> {
  try {
    // Empty and opaque responses have no body to read.
    const body = response.body;
    if (body == null) {
      return;
    }

    // Throws when the body is already locked to another reader, which happens
    // when the same response is handed to more than one export.
    const reader = body.getReader();
    try {
      // Chunks are dropped as they arrive: the payload is not used, and
      // buffering it - with `response.arrayBuffer()` for instance - would keep
      // a response of arbitrary size in memory.
      let chunk = await reader.read();
      while (!chunk.done) {
        chunk = await reader.read();
      }
    } finally {
      // The reader keeps the body locked until it is released, which would
      // make a later export handed the same response fail to acquire a reader
      // and skip the drain.
      reader.releaseLock();
    }
  } catch (error) {
    // The export outcome is decided by the response status, a body that cannot
    // be read must not change it.
    diag.debug(`error reading export response body: ${error}`);
  }
}

/**
 * Whether `value` is an OTLP compression this runtime can apply with
 * `CompressionStream`.
 */
function isSupportedCompression(value: string): value is SupportedCompression {
  return (
    SUPPORTED_COMPRESSIONS.some(compression => compression === value) &&
    isCompressionStreamFormatSupported(value as SupportedCompression)
  );
}

/**
 * Whether the runtime can compress `format` with `CompressionStream`, which is
 * missing in older runtimes and throws for an unsupported format.
 */
function isCompressionStreamFormatSupported(
  format: CompressionFormat
): boolean {
  try {
    new globalThis.CompressionStream(format);
    return true;
  } catch {
    return false;
  }
}

async function compressWithCompressionStream(
  data: Uint8Array,
  format: CompressionFormat,
  signal: AbortSignal
): Promise<Uint8Array> {
  // Read with `pipeTo`: `Response.arrayBuffer()` waits for a task in some
  // engines, which never runs once the page unloads.
  const chunks: Uint8Array[] = [];
  await new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  })
    .pipeThrough(new globalThis.CompressionStream(format))
    .pipeTo(
      new WritableStream({
        write(chunk) {
          chunks.push(chunk);
        },
      }),
      { signal }
    );
  // Bytes, not a `Blob`: Chromium asks another process for a `Blob`'s size
  // before sending, and navigation during that wait cancels a non-keepalive
  // request.
  const body = new Uint8Array(
    chunks.reduce((length, chunk) => length + chunk.byteLength, 0)
  );
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}
