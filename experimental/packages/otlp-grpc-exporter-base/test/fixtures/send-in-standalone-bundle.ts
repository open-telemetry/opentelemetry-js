/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  createEmptyMetadata,
  createInsecureCredentials,
  GrpcExporterTransport,
} from '../../src/grpc-exporter-transport';

async function main() {
  const transport = new GrpcExporterTransport({
    address: 'localhost:1',
    compression: 'none',
    grpcPath: '/test/Export',
    grpcName: 'TestService',
    metadata: createEmptyMetadata,
    credentials: createInsecureCredentials,
  });
  const response = await transport.send(new Uint8Array([1]), 100);
  transport.shutdown();

  const code =
    response.status === 'failure'
      ? (response.error as { code?: unknown } | undefined)?.code
      : undefined;
  process.stdout.write(JSON.stringify({ status: response.status, code }));
}

void main();
