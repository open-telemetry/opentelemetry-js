/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

const Benchmark = require('benchmark');
const { TracerProvider } = require('../../../dist/index.cjs');

const tracerProvider = new TracerProvider();
const tracer = tracerProvider.getTracer('test');

const suite = new Benchmark.Suite('setAttribute performance');

suite.on('cycle', event => {
  console.log(String(event.target));
});

// Generate attribute keys for different test sizes
function generateAttributeKeys(count) {
  const keys = [];
  for (let i = 0; i < count; i++) {
    keys.push(`attribute_key_${i.toString().padStart(4, '0')}`);
  }
  return keys;
}

const keys10 = generateAttributeKeys(10);
const keys50 = generateAttributeKeys(50);
const keys100 = generateAttributeKeys(100);
const keys128 = generateAttributeKeys(128);

// Test with 10 attributes
suite.add('setAttribute (10 attributes)', function () {
  const span = tracer.startSpan('span');
  for (let i = 0; i < keys10.length; i++) {
    span.setAttribute(keys10[i], 'test_value');
  }
  span.end();
});

// Test with 50 attributes
suite.add('setAttribute (50 attributes)', function () {
  const span = tracer.startSpan('span');
  for (let i = 0; i < keys50.length; i++) {
    span.setAttribute(keys50[i], 'test_value');
  }
  span.end();
});

// Test with 100 attributes
suite.add('setAttribute (100 attributes)', function () {
  const span = tracer.startSpan('span');
  for (let i = 0; i < keys100.length; i++) {
    span.setAttribute(keys100[i], 'test_value');
  }
  span.end();
});

// Test with 128 attributes (default limit)
suite.add('setAttribute (128 attributes - at limit)', function () {
  const span = tracer.startSpan('span');
  for (let i = 0; i < keys128.length; i++) {
    span.setAttribute(keys128[i], 'test_value');
  }
  span.end();
});

// Test setAttribute with overwriting existing keys (no Object.keys growth)
suite.add('setAttribute (100 overwrites of same key)', function () {
  const span = tracer.startSpan('span');
  for (let i = 0; i < 100; i++) {
    span.setAttribute('same_key', 'test_value_' + i);
  }
  span.end();
});

// Test setAttributes in bulk vs individual setAttribute
const attrs100 = {};
for (let i = 0; i < keys100.length; i++) {
  attrs100[keys100[i]] = 'test_value';
}

suite.add('setAttributes bulk (100 attributes)', function () {
  const span = tracer.startSpan('span');
  span.setAttributes(attrs100);
  span.end();
});

suite.run({ async: false });
