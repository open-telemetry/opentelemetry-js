/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Interface for handling error
 */
export class OTLPExporterError extends Error {
  readonly code?: number;
  override readonly name: string = 'OTLPExporterError';
  readonly data?: string;

  constructor(message?: string, code?: number, data?: string) {
    super(message);
    this.data = data;
    this.code = code;
  }
}

/**
 * Error for an export request whose serialized size exceeds `maxRequestSize`.
 */
export class RequestTooLargeError extends OTLPExporterError {
  override readonly name: string = 'RequestTooLargeError';
  readonly requestSize: number;
  readonly maxRequestSize: number;

  constructor(requestSize: number, maxRequestSize: number) {
    super(
      `Export request of ${requestSize} bytes exceeds maxRequestSize of ${maxRequestSize} bytes`
    );
    this.requestSize = requestSize;
    this.maxRequestSize = maxRequestSize;
  }
}

/**
 * Interface for handling export service errors
 */
export interface ExportServiceError {
  name: string;
  code: number;
  details: string;
  metadata: { [key: string]: unknown };
  message: string;
  stack: string;
}
