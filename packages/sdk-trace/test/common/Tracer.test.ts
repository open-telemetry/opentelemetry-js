/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */
import type {
  Attributes,
  Context,
  Link,
  SpanContext,
  TraceState,
} from '@opentelemetry/api';
import {
  context,
  createContextKey,
  createTraceState,
  INVALID_TRACEID,
  ROOT_CONTEXT,
  SpanKind,
  trace,
  TraceFlags,
} from '@opentelemetry/api';
import type { InstrumentationScope } from '@opentelemetry/core';
import { cleanAttributes, suppressTracing } from '@opentelemetry/core';
import * as assert from 'assert';
import type { Sampler, Span, SpanLimits, SpanProcessor } from '../../src';
import { AlwaysOffSampler, AlwaysOnSampler, SamplingDecision } from '../../src';
import { TracerProvider } from '../../src';
import { TestStackContextManager } from './export/TestStackContextManager';
import * as sinon from 'sinon';
import { invalidAttributes, validAttributes } from './util';
import { Tracer } from '../../src/Tracer';

function getTestTracerImpl(
  sampler?: Sampler,
  spanProcessors?: SpanProcessor[]
): Tracer {
  const tracerProvider = new TracerProvider({ sampler, spanProcessors });
  return tracerProvider.getTracer('default', '0.0.1') as Tracer;
}

function getTestTracerWithSpanLimits(spanLimits: SpanLimits): Tracer {
  const tracerProvider = new TracerProvider({ spanLimits });
  return tracerProvider.getTracer('default', '0.0.1') as Tracer;
}

const NO_ATTR_LIMITS = {
  attributeCountLimit: Infinity,
  attributeValueLengthLimit: Infinity,
};

describe('Tracer', () => {
  class TestSampler implements Sampler {
    private readonly traceState?: TraceState;

    constructor(traceState?: TraceState) {
      this.traceState = traceState;
    }

    shouldSample(
      _context: Context,
      _traceId: string,
      _spanName: string,
      _spanKind: SpanKind,
      attributes: Attributes,
      links: Link[]
    ) {
      // The attributes object should be valid.
      const { attributes: cleanedAttrs } = cleanAttributes(
        attributes,
        NO_ATTR_LIMITS
      );
      assert.deepStrictEqual(cleanedAttrs, attributes);
      links.forEach(link => {
        const { attributes: cleanedLinkAttrs } = cleanAttributes(
          link.attributes,
          NO_ATTR_LIMITS
        );
        assert.deepStrictEqual(cleanedLinkAttrs, link.attributes);
      });
      return {
        decision: SamplingDecision.RECORD_AND_SAMPLED,
        attributes: {
          testAttribute: 'foobar',
          // invalid attributes should be sanitized.
          ...invalidAttributes,
        } as unknown as Attributes,
        traceState: this.traceState,
      };
    }
  }

  class DummySpanProcessor implements SpanProcessor {
    forceFlush() {
      return Promise.resolve();
    }
    onStart() {}
    onEnd() {}
    shutdown() {
      return Promise.resolve();
    }
  }

  beforeEach(() => {
    const contextManager = new TestStackContextManager().enable();
    context.setGlobalContextManager(contextManager);
  });

  afterEach(() => {
    context.disable();
  });

  it('should create a Tracer instance', () => {
    const tracer = getTestTracerImpl();
    assert.ok(tracer instanceof Tracer);
  });

  it('should use an ParentBasedSampler by default', () => {
    const tracer = getTestTracerImpl();
    assert.strictEqual(
      tracer['_sampler'].toString(),
      'ParentBased{root=AlwaysOnSampler, remoteParentSampled=AlwaysOnSampler, remoteParentNotSampled=AlwaysOffSampler, localParentSampled=AlwaysOnSampler, localParentNotSampled=AlwaysOffSampler}'
    );
  });

  it('should respect NO_RECORD sampling result', () => {
    const tracer = getTestTracerImpl(new AlwaysOffSampler());
    const span = tracer.startSpan('span1');
    assert.ok(!span.isRecording());
    span.end();
  });

  it('should respect RECORD_AND_SAMPLE sampling result', () => {
    const tracer = getTestTracerImpl(new AlwaysOnSampler());
    const span = tracer.startSpan('span2');
    assert.ok(span.isRecording());
    span.end();
  });

  it('should start a span with attributes in sampling result', () => {
    const tracer = getTestTracerImpl(new TestSampler());
    const span = tracer.startSpan('span3');
    assert.strictEqual((span as Span).attributes.testAttribute, 'foobar');
    span.end();
  });

  it('should start a span with traceState in sampling result', () => {
    const traceState = createTraceState();
    const tracer = getTestTracerImpl(new TestSampler(traceState));
    const span = tracer.startSpan('stateSpan');
    assert.strictEqual(span.spanContext().traceState, traceState);
  });

  it('should have an instrumentationScope', () => {
    const tracer = getTestTracerImpl();

    const lib: InstrumentationScope = tracer.instrumentationScope;

    assert.strictEqual(lib.name, 'default');
    assert.strictEqual(lib.version, '0.0.1');
  });

  describe('when suppressTracing true', () => {
    const context = suppressTracing(ROOT_CONTEXT);

    it('should return cached no-op span ', done => {
      const tracer = getTestTracerImpl(new TestSampler());

      const span = tracer.startSpan('span3', undefined, context);

      assert.ok(!span.isRecording());
      span.end();

      done();
    });
  });

  it('should use traceId, spanId and traceState from parent', () => {
    const traceState = createTraceState();
    const parent: SpanContext = {
      traceId: '00112233445566778899001122334455',
      spanId: '0011223344556677',
      traceFlags: TraceFlags.SAMPLED,
      traceState,
    };
    const tracer = getTestTracerImpl();
    const span = tracer.startSpan(
      'aSpan',
      undefined,
      trace.setSpanContext(ROOT_CONTEXT, parent)
    );
    assert.strictEqual((span as Span).parentSpanContext?.spanId, parent.spanId);
    assert.strictEqual(span.spanContext().traceId, parent.traceId);
    assert.strictEqual(span.spanContext().traceState, traceState);
  });

  it('should not use spanId from invalid parent', () => {
    const parent: SpanContext = {
      traceId: INVALID_TRACEID,
      spanId: '0011223344556677',
      traceFlags: TraceFlags.SAMPLED,
    };
    const tracer = getTestTracerImpl();
    const span = tracer.startSpan(
      'aSpan',
      undefined,
      trace.setSpanContext(ROOT_CONTEXT, parent)
    );
    assert.strictEqual((span as Span).parentSpanContext?.spanId, undefined);
  });

  it('should pass the same context to sampler and spanprocessor', () => {
    const parent: SpanContext = {
      traceId: '00112233445566778899001122334455',
      spanId: '0011223344556677',
      traceFlags: TraceFlags.SAMPLED,
    };
    const context = trace.setSpanContext(ROOT_CONTEXT, parent);

    const sp: SpanProcessor = new DummySpanProcessor();
    const onStartSpy = sinon.spy(sp, 'onStart');
    const sampler: Sampler = new AlwaysOnSampler();
    const shouldSampleSpy = sinon.spy(sampler, 'shouldSample');
    const tracer = getTestTracerImpl(sampler, [sp]);
    const span = tracer.startSpan('a', {}, context) as Span;
    assert.strictEqual(span.parentSpanContext?.spanId, parent.spanId);
    sinon.assert.calledOnceWithExactly(
      shouldSampleSpy,
      context,
      parent.traceId,
      'a',
      SpanKind.INTERNAL,
      {},
      []
    );
    sinon.assert.calledOnceWithExactly(onStartSpy, span, context);
  });

  it('should pass the same context to sampler and spanprocessor if options.root is true', () => {
    const parent: SpanContext = {
      traceId: '00112233445566778899001122334455',
      spanId: '0011223344556677',
      traceFlags: TraceFlags.SAMPLED,
    };
    const context = trace.setSpanContext(ROOT_CONTEXT, parent);

    const sp: SpanProcessor = new DummySpanProcessor();
    const onStartSpy = sinon.spy(sp, 'onStart');
    const sampler: Sampler = new AlwaysOnSampler();
    const shouldSampleSpy = sinon.spy(sampler, 'shouldSample');
    const tracer = getTestTracerImpl(sampler, [sp]);
    const span = tracer.startSpan('a', { root: true }, context) as Span;
    assert.strictEqual(span.parentSpanContext?.spanId, undefined);
    sinon.assert.calledOnce(shouldSampleSpy);
    sinon.assert.calledOnce(onStartSpy);
    const samplerContext = shouldSampleSpy.firstCall.args[0];
    const processorContext = onStartSpy.firstCall.args[1];
    assert.strictEqual(samplerContext, processorContext);
    assert.strictEqual(trace.getSpan(samplerContext), undefined);
  });

  it('should start an active span with name and function args', () => {
    const tracer = getTestTracerImpl(new TestSampler());
    const spy = sinon.spy(tracer, 'startSpan');

    assert.strictEqual(
      tracer.startActiveSpan('my-span', span => {
        try {
          assert.ok(spy.calledWith('my-span'));
          assert.strictEqual(trace.getSpan(context.active()), span);
          return 1;
        } finally {
          span.end();
        }
      }),
      1
    );
  });

  it('should start an active span with name, options and function args', () => {
    const tracer = getTestTracerImpl(new TestSampler());

    const spy = sinon.spy(tracer, 'startSpan');

    assert.strictEqual(
      tracer.startActiveSpan(
        'my-span',
        { attributes: { foo: 'bar' } },
        span => {
          try {
            assert.ok(
              spy.calledWith('my-span', { attributes: { foo: 'bar' } })
            );
            assert.strictEqual(trace.getSpan(context.active()), span);
            return 1;
          } finally {
            span.end();
          }
        }
      ),
      1
    );
  });

  it('should start an active span with name, options, context and function args', () => {
    const tracer = getTestTracerImpl(new TestSampler());

    const ctxKey = createContextKey('foo');

    const ctx = context.active().setValue(ctxKey, 'bar');

    const spy = sinon.spy(tracer, 'startSpan');

    assert.strictEqual(
      tracer.startActiveSpan(
        'my-span',
        { attributes: { foo: 'bar' } },
        ctx,
        span => {
          try {
            assert.ok(
              spy.calledWith('my-span', { attributes: { foo: 'bar' } }, ctx)
            );
            assert.strictEqual(trace.getSpan(context.active()), span);
            assert.strictEqual(ctx.getValue(ctxKey), 'bar');
            return 1;
          } finally {
            span.end();
          }
        }
      ),
      1
    );
  });

  it('should sample with valid attributes', () => {
    const tracer = getTestTracerImpl(new TestSampler());

    const attributes = {
      ...validAttributes,
      ...invalidAttributes,
    } as unknown as Attributes;
    const links = [
      {
        context: {
          traceId: 'b3cda95b652f4a1592b449d5929fda1b',
          spanId: '6e0c63257de34c92',
          traceFlags: TraceFlags.SAMPLED,
        },
        attributes: { ...attributes },
      },
    ];
    // TestSampler should validate the attributes and links.
    const span = tracer.startSpan('my-span', { attributes, links }) as Span;
    span.end();

    assert.deepStrictEqual(span.attributes, {
      ...validAttributes,
      testAttribute: 'foobar',
    });
    assert.strictEqual(span.links.length, 1);
    assert.deepStrictEqual(span.links[0].attributes, validAttributes);
  });

  describe('attributeValueDepthLimit', () => {
    it('should apply the depth limit to span attributes', () => {
      const tracer = getTestTracerWithSpanLimits({
        attributeValueDepthLimit: 2,
      });
      const span = tracer.startSpan('my-span', {
        attributes: {
          // Depth 1 (array) -> depth 2 (map) -> depth 3 (array): replaced.
          nested: [{ tooDeep: [1, 2] }, 'kept'],
          scalar: 'x',
        },
      }) as Span;

      assert.deepStrictEqual(span.attributes, {
        nested: [{ tooDeep: null }, 'kept'],
        scalar: 'x',
      });
    });

    it('should apply the depth limit to span event attributes', () => {
      // Span event attributes are limited to "simple" value types, so the only
      // container they can hold is a flat array at depth 1.
      const tracer = getTestTracerWithSpanLimits({
        attributeValueDepthLimit: 0,
      });
      const span = tracer.startSpan('my-span') as Span;
      span.addEvent('my-event', { list: ['a', 'b'], scalar: 'kept' });

      assert.deepStrictEqual(span.events[0].attributes, {
        list: null,
        scalar: 'kept',
      });
    });

    it('should apply the depth limit to span link attributes', () => {
      const tracer = getTestTracerWithSpanLimits({
        attributeValueDepthLimit: 1,
      });
      const span = tracer.startSpan('my-span', {
        links: [
          {
            context: {
              traceId: 'b3cda95b652f4a1592b449d5929fda1b',
              spanId: '6e0c63257de34c92',
              traceFlags: TraceFlags.SAMPLED,
            },
            attributes: { nested: [[1, 2]] },
          },
        ],
      }) as Span;

      assert.deepStrictEqual(span.links[0].attributes, { nested: [null] });
    });

    it('should not apply a depth limit when the limit is negative', () => {
      const tracer = getTestTracerWithSpanLimits({
        attributeValueDepthLimit: -1,
      });
      const deep = { a: [{ b: [{ c: 'd' }] }] };
      const span = tracer.startSpan('my-span', {
        attributes: { deep },
      }) as Span;

      assert.deepStrictEqual(span.attributes, { deep });
    });

    function nestArrays(levels: number, leaf?: unknown): any {
      let val = leaf;
      for (let i = 0; i < levels; i++) {
        val = val === undefined ? [] : [val];
      }
      return val;
    }

    function descendArrays(val: any, levels: number): unknown {
      for (let i = 0; i < levels; i++) {
        val = val[0];
      }
      return val;
    }

    it('should apply the default depth limit of 64 to deeply nested initial span attributes without overflowing the stack', () => {
      const tracer = getTestTracerImpl();
      const deep = nestArrays(200_000);
      const span = tracer.startSpan('my-span', {
        attributes: { deep, other: 'kept' },
      }) as Span;

      assert.strictEqual(span.attributes.other, 'kept');
      assert.strictEqual(descendArrays(span.attributes.deep, 64), null);
    });

    it('should support a custom attributeValueDepthLimit greater than 64 on initial span attributes', () => {
      const tracer = getTestTracerWithSpanLimits({
        attributeValueDepthLimit: 70,
      });
      const within = nestArrays(70, 'leaf');
      const beyond = nestArrays(71, 'leaf');
      const span = tracer.startSpan('my-span', {
        attributes: { within, beyond },
      }) as Span;

      assert.deepStrictEqual(span.attributes.within, within);
      assert.strictEqual(descendArrays(span.attributes.beyond, 70), null);
    });

    it('should allow very deep initial span attributes when attributeValueDepthLimit is negative', () => {
      const tracer = getTestTracerWithSpanLimits({
        attributeValueDepthLimit: -1,
      });
      const deep = nestArrays(25_000, 'leaf');
      const span = tracer.startSpan('my-span', {
        attributes: { deep },
      }) as Span;

      assert.strictEqual(descendArrays(span.attributes.deep, 25_000), 'leaf');
    });
  });
});
