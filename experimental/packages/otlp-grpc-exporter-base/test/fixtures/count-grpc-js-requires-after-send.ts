/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import type { ChannelCredentials, Metadata } from '@grpc/grpc-js';
import { Module } from 'module';
import { createOtlpGrpcExporterMetrics } from '../../src/otlp-grpc-export-delegate';
import {
  createEmptyMetadata,
  createInsecureCredentials,
  createSslCredentials,
  GrpcExporterTransport,
} from '../../src/grpc-exporter-transport';

let grpcJsRequires = 0;
const originalRequire = Module.prototype.require;
Module.prototype.require = function (this: NodeJS.Module, id: string) {
  if (id === '@grpc/grpc-js') {
    grpcJsRequires++;
  }
  return originalRequire.call(this, id);
} as typeof Module.prototype.require;

function counted<T>(fn: () => T): [T, number] {
  const before = grpcJsRequires;
  const value = fn();
  return [value, grpcJsRequires - before];
}

async function main() {
  let metadataRequires = -1;
  let insecureRequires = -1;
  let sslRequires = -1;

  const transport = new GrpcExporterTransport({
    address: 'localhost:1',
    compression: 'none',
    grpcPath: '/test/Export',
    grpcName: 'TestService',
    metadata: () => {
      const [metadata, requires]: [Metadata, number] =
        counted(createEmptyMetadata);
      metadataRequires = requires;
      return metadata;
    },
    credentials: () => {
      const [credentials, insecure]: [ChannelCredentials, number] = counted(
        createInsecureCredentials
      );
      insecureRequires = insecure;
      [, sslRequires] = counted(() => createSslCredentials());
      return credentials;
    },
  });
  await transport.send(new Uint8Array([1]), 100);
  transport.shutdown();

  const finishExport = createOtlpGrpcExporterMetrics(
    'test_grpc_exporter',
    { name: 'log', countItems: () => 1 },
    'localhost:1234',
    undefined
  ).startExport({});
  const [, statusRequires] = counted(() =>
    finishExport(Object.assign(new Error('unavailable'), { code: 14 }))
  );

  process.stdout.write(
    [metadataRequires, insecureRequires, sslRequires, statusRequires].join(' ')
  );
}

void main();
