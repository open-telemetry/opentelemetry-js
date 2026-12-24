/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { diag } from '@opentelemetry/api';
import type { Session } from './types/Session';
import type { SessionStore } from './types/SessionStore';

const SESSION_STORAGE_KEY = 'opentelemetry-session';

// Storage can be full or blocked by the browser, and merely reading
// `localStorage` throws in a sandboxed frame. The session id is read while spans
// start, so none of this may reach the caller.
export class LocalStorageSessionStore implements SessionStore {
  save(session: Session): Promise<void> {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
      }
    } catch (error) {
      diag.debug(`could not save the session: ${error}`);
    }
    return Promise.resolve();
  }

  get(): Promise<Session | null> {
    try {
      if (typeof localStorage !== 'undefined') {
        const sessionData = localStorage.getItem(SESSION_STORAGE_KEY);
        if (sessionData) {
          return Promise.resolve(JSON.parse(sessionData) as Session);
        }
      }
    } catch (error) {
      diag.debug(`could not read the stored session: ${error}`);
    }
    return Promise.resolve(null);
  }
}
