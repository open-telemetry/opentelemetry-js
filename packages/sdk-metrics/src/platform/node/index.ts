/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import type { CollectionRound } from '../../state/MetricCollector';

// A standalone MeterProvider need not have a global ContextManager.
export const callbackStorage = new AsyncLocalStorage<CollectionRound>();
