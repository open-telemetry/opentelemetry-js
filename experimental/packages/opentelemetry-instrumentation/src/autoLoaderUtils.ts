/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import type { TracerProvider, MeterProvider } from '@opentelemetry/api';
import { diag } from '@opentelemetry/api';
import type { Instrumentation } from './types';
import type { LoggerProvider } from '@opentelemetry/api';
import type { ConfigProvider } from '@opentelemetry/api-config';

/**
 * Returns the `enabled` property from an instrumentation's declarative config,
 * or `undefined` when it is unset or not a boolean. Never throws.
 */
function getDeclarativeEnabled(
  configProvider: ConfigProvider,
  instrumentationName: string
): boolean | undefined {
  const propName = `instrumentation/development.js.${instrumentationName}.enabled`;
  let val: unknown;
  try {
    val = configProvider.getInstrumentationConfig(instrumentationName)?.enabled;
  } catch (err) {
    diag.warn(
      `error reading declarative config property "${propName}": ${err}`
    );
    return undefined;
  }
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val !== 'boolean') {
    diag.warn(
      `unexpected type for declarative config property "${propName}": expected "boolean", got "${typeof val}"`
    );
    return undefined;
  }
  return val;
}

/**
 * Enable instrumentations
 * @param instrumentations
 * @param tracerProvider
 * @param meterProvider
 */
export function enableInstrumentations(
  instrumentations: Instrumentation[],
  tracerProvider?: TracerProvider,
  meterProvider?: MeterProvider,
  loggerProvider?: LoggerProvider,
  configProvider?: ConfigProvider
): void {
  for (let i = 0, j = instrumentations.length; i < j; i++) {
    const instrumentation = instrumentations[i];
    if (configProvider && instrumentation.setConfigProvider) {
      // Setting ConfigProvider before others, because theoretically config
      // could impact usage of the other providers, e.g. which metric
      // instruments are setup in `_updateMetricInstruments()`.
      instrumentation.setConfigProvider(configProvider);
    }
    if (tracerProvider) {
      instrumentation.setTracerProvider(tracerProvider);
    }
    if (meterProvider) {
      instrumentation.setMeterProvider(meterProvider);
    }
    if (loggerProvider && instrumentation.setLoggerProvider) {
      instrumentation.setLoggerProvider(loggerProvider);
    }
    // Declarative `enabled: false` wins over the in-code option. `true` needs
    // no handling, because the code below enables every instrumentation.
    if (
      configProvider &&
      getDeclarativeEnabled(
        configProvider,
        instrumentation.instrumentationName
      ) === false
    ) {
      instrumentation.disable();
      continue;
    }
    // instrumentations have been already enabled during creation
    // so enable only if user prevented that by setting enabled to false
    // this is to prevent double enabling but when calling register all
    // instrumentations should be now enabled
    if (!instrumentation.getConfig().enabled) {
      instrumentation.enable();
    }
  }
}

/**
 * Disable instrumentations
 * @param instrumentations
 */
export function disableInstrumentations(
  instrumentations: Instrumentation[]
): void {
  instrumentations.forEach(instrumentation => instrumentation.disable());
}
