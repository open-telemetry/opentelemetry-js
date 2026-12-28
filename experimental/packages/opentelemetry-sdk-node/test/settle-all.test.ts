/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as Sinon from 'sinon';
import {
  loggingErrorHandler,
  setGlobalErrorHandler,
} from '@opentelemetry/core';
import { settleAll } from '../src/settle-all';

describe('settleAll', () => {
  let reported: unknown[];
  beforeEach(() => {
    reported = [];
    setGlobalErrorHandler(error => reported.push(error));
  });
  afterEach(() => {
    setGlobalErrorHandler(loggingErrorHandler());
  });

  it('should resolve once every promise has resolved', async () => {
    let finished = false;
    await settleAll([
      () => Promise.resolve(),
      () =>
        new Promise<void>(resolve =>
          setTimeout(() => {
            finished = true;
            resolve();
          })
        ),
    ]);
    assert.strictEqual(finished, true);
  });

  it('should wait for every promise before rejecting', async () => {
    const failure = new Error('failed');
    let finished = false;
    await assert.rejects(
      settleAll([
        () => Promise.reject(failure),
        () =>
          new Promise<void>(resolve =>
            setTimeout(() => {
              finished = true;
              resolve();
            })
          ),
      ]),
      error => error === failure
    );
    assert.strictEqual(finished, true);
  });

  it('should reject with the first failure in call order and report the others', async () => {
    const first = new Error('first');
    const second = new Error('second');
    await assert.rejects(
      settleAll([
        () =>
          new Promise<void>((_resolve, reject) =>
            setTimeout(() => reject(first))
          ),
        () => Promise.reject(second),
      ]),
      error => error === first
    );
    assert.deepStrictEqual(reported, [second]);
  });

  it('should call every function when one throws synchronously', async () => {
    const failure = new Error('failed');
    const other = Sinon.stub().resolves();
    await assert.rejects(
      settleAll([
        () => {
          throw failure;
        },
        other,
      ]),
      error => error === failure
    );
    Sinon.assert.calledOnce(other);
  });
});
