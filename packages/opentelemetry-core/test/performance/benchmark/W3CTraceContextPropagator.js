/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

const Benchmark = require('benchmark');
const { ROOT_CONTEXT, defaultTextMapGetter } = require('@opentelemetry/api');
const { W3CTraceContextPropagator } = require('../../../dist/index.cjs');

const propagator = new W3CTraceContextPropagator();
const traceparent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';

const suite = new Benchmark.Suite();

// Accumulate results so V8 can't dead-code-eliminate the calls.
let sink = 0;

suite.on('cycle', event => {
  console.log(String(event.target));
});

suite.add('W3CTraceContextPropagator.extract traceparent', function () {
  const ctx = propagator.extract(
    ROOT_CONTEXT,
    { traceparent },
    defaultTextMapGetter
  );
  sink += ctx === ROOT_CONTEXT ? 0 : 1;
});

suite.add(
  'W3CTraceContextPropagator.extract traceparent + tracestate',
  function () {
    const ctx = propagator.extract(
      ROOT_CONTEXT,
      { traceparent, tracestate: 'vendor1=abc,vendor2=def' },
      defaultTextMapGetter
    );
    sink += ctx === ROOT_CONTEXT ? 0 : 1;
  }
);

suite.add('W3CTraceContextPropagator.extract future version', function () {
  const ctx = propagator.extract(
    ROOT_CONTEXT,
    { traceparent: `cc-${traceparent.slice(3)}-future` },
    defaultTextMapGetter
  );
  sink += ctx === ROOT_CONTEXT ? 0 : 1;
});

suite.run();
