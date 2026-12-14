/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as assert from 'assert';
import * as sinon from 'sinon';
import { RandomIdGenerator } from '../../src';

const idGenerator = new RandomIdGenerator();

describe('randomTraceId', () => {
  let traceId1: string, traceId2: string;
  beforeEach(() => {
    traceId1 = idGenerator.generateTraceId();
    traceId2 = idGenerator.generateTraceId();
  });

  it('returns 32 character hex strings', () => {
    assert.ok(traceId1.match(/[a-f0-9]{32}/));
    assert.ok(!traceId1.match(/^0+$/));
  });

  it('returns different ids on each call', () => {
    assert.notDeepStrictEqual(traceId1, traceId2);
  });
});

describe('randomSpanId', () => {
  let spanId1: string, spanId2: string;
  beforeEach(() => {
    spanId1 = idGenerator.generateSpanId();
    spanId2 = idGenerator.generateSpanId();
  });

  it('returns 16 character hex strings', () => {
    assert.ok(spanId1.match(/[a-f0-9]{16}/));
    assert.ok(!spanId1.match(/^0+$/));
  });

  it('returns different ids on each call', () => {
    assert.notDeepStrictEqual(spanId1, spanId2);
  });
});

describe('RandomIdGenerator members', () => {
  it('declares generateTraceId and generateSpanId as prototype methods', () => {
    const gen = new RandomIdGenerator();
    assert.ok(!Object.prototype.hasOwnProperty.call(gen, 'generateTraceId'));
    assert.ok(!Object.prototype.hasOwnProperty.call(gen, 'generateSpanId'));
  });

  it('uses a subclass method override', () => {
    class MethodOverride extends RandomIdGenerator {
      override generateTraceId(): string {
        return 'method';
      }
    }
    assert.strictEqual(new MethodOverride().generateTraceId(), 'method');
  });

  it('uses a subclass property override', () => {
    class PropertyOverride extends RandomIdGenerator {
      override generateTraceId = (): string => 'property';
    }
    assert.strictEqual(new PropertyOverride().generateTraceId(), 'property');
  });

  it('generates valid ids when called detached from the instance', () => {
    const { generateTraceId, generateSpanId } = new RandomIdGenerator();
    assert.match(generateTraceId(), /^[a-f0-9]{32}$/);
    assert.match(generateSpanId(), /^[a-f0-9]{16}$/);
  });
});

describe('RandomIdGenerator all-zero guard', () => {
  afterEach(() => {
    sinon.restore();
  });

  it('sets the last byte to 1 when all random bytes are 0 for trace ID', () => {
    sinon.stub(Math, 'random').returns(0);
    assert.strictEqual(
      idGenerator.generateTraceId(),
      '00000000000000000000000000000001'
    );
  });

  it('sets the last byte to 1 when all random bytes are 0 for span ID', () => {
    sinon.stub(Math, 'random').returns(0);
    assert.strictEqual(idGenerator.generateSpanId(), '0000000000000001');
  });

  it('sets the last byte to 1 for a zero span ID after a nonzero trace ID', () => {
    const randomStub = sinon.stub(Math, 'random');
    randomStub.returns(0.5);
    const traceId = idGenerator.generateTraceId();
    assert.notStrictEqual(traceId, '00000000000000000000000000000000');

    randomStub.returns(0);
    assert.strictEqual(idGenerator.generateSpanId(), '0000000000000001');
  });
});
