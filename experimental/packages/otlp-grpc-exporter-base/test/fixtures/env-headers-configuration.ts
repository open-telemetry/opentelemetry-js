/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import { getOtlpGrpcConfigurationFromEnv } from '../../src/configuration/otlp-grpc-env-configuration';
import { loadedGrpcJsFiles } from './loaded-grpc-js-files';

process.env.OTEL_EXPORTER_OTLP_HEADERS = 'a=b';
process.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS = 'c=d';

const config = getOtlpGrpcConfigurationFromEnv('TRACES');
const loadedByConfiguration = loadedGrpcJsFiles();
const headers = config.metadata?.().getMap();

process.stdout.write(`${loadedByConfiguration} ${JSON.stringify(headers)}`);
