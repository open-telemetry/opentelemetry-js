/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

// Public benchmark: reading every entry from a baggage, as propagators do on
// each inject.

const Benchmark = require('benchmark');
const { propagation } = require('../../../dist/index.cjs');

const baggage3 = propagation.createBaggage({
  'user.id': { value: 'user-12345' },
  tenant: { value: 'acme' },
  'session.id': { value: 'sess-abc' },
});
const entries20 = {};
for (let i = 0; i < 20; i++) {
  entries20[`key${i}`] = { value: `value${i}` };
}
const baggage20 = propagation.createBaggage(entries20);

const suite = new Benchmark.Suite();

// Accumulate results so V8 can't dead-code-eliminate the calls.
let sink = 0;

suite.on('cycle', event => {
  console.log(String(event.target));
});

suite.add('Baggage.getAllEntries (3 entries)', function () {
  sink += baggage3.getAllEntries().length;
});

suite.add('Baggage.getAllEntries (20 entries)', function () {
  sink += baggage20.getAllEntries().length;
});

suite.run();
