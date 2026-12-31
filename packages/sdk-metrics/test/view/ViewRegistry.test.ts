/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import * as assert from 'assert';
import * as sinon from 'sinon';
import { diag } from '@opentelemetry/api';
import { AggregationType, InstrumentType } from '../../src';
import type { IAttributesProcessor, ViewMatchingMode } from '../../src';
import {
  createAllowListAttributesProcessor,
  createDenyListAttributesProcessor,
  createNoopAttributesProcessor,
} from '../../src/view/AttributesProcessor';
import {
  DEFAULT_AGGREGATION,
  DROP_AGGREGATION,
  ExplicitBucketHistogramAggregation,
  LAST_VALUE_AGGREGATION,
  SUM_AGGREGATION,
} from '../../src/view/Aggregation';
import { ViewRegistry } from '../../src/view/ViewRegistry';
import {
  defaultInstrumentationScope,
  defaultInstrumentDescriptor,
} from '../util';
import { View } from '../../src/view/View';
import { SimpleFixedSizeExemplarReservoir } from '../../src/exemplar/SimpleFixedSizeExemplarReservoir';

describe('ViewRegistry', () => {
  afterEach(() => {
    sinon.restore();
  });
  describe('findViews', () => {
    describe('InstrumentSelector', () => {
      it('should match view with instrument name', () => {
        const registry = new ViewRegistry();
        registry.addView(new View({ name: 'foo', instrumentName: 'foo' }));
        registry.addView(new View({ name: 'bar', instrumentName: 'bar' }));

        {
          const views = registry.findViews(
            {
              ...defaultInstrumentDescriptor,
              name: 'foo',
            },
            defaultInstrumentationScope
          );

          assert.strictEqual(views.length, 1);
          assert.strictEqual(views[0].name, 'foo');
        }

        {
          const views = registry.findViews(
            {
              ...defaultInstrumentDescriptor,
              name: 'bar',
            },
            defaultInstrumentationScope
          );

          assert.strictEqual(views.length, 1);
          assert.strictEqual(views[0].name, 'bar');
        }
      });

      it('should match view with instrument type', () => {
        const registry = new ViewRegistry();
        registry.addView(
          new View({
            name: 'counter',
            instrumentName: 'default_metric',
            instrumentType: InstrumentType.COUNTER,
          })
        );
        registry.addView(
          new View({
            name: 'histogram',
            instrumentName: 'default_metric',
            instrumentType: InstrumentType.HISTOGRAM,
          })
        );

        {
          const views = registry.findViews(
            {
              ...defaultInstrumentDescriptor,
              type: InstrumentType.COUNTER,
            },
            defaultInstrumentationScope
          );

          assert.strictEqual(views.length, 1);
          assert.strictEqual(views[0].name, 'counter');
        }

        {
          const views = registry.findViews(
            {
              ...defaultInstrumentDescriptor,
              type: InstrumentType.HISTOGRAM,
            },
            defaultInstrumentationScope
          );

          assert.strictEqual(views.length, 1);
          assert.strictEqual(views[0].name, 'histogram');
        }
      });

      it('should match view with instrument unit', () => {
        const registry = new ViewRegistry();
        registry.addView(
          new View({
            name: 'ms_view',
            instrumentName: 'default_metric',
            instrumentUnit: 'ms',
          })
        );
        registry.addView(
          new View({
            name: 's_view',
            instrumentName: 'default_metric',
            instrumentUnit: 's',
          })
        );

        {
          const views = registry.findViews(
            {
              ...defaultInstrumentDescriptor,
              unit: 'ms',
            },
            defaultInstrumentationScope
          );

          assert.strictEqual(views.length, 1);
          assert.strictEqual(views[0].name, 'ms_view');
        }

        {
          const views = registry.findViews(
            {
              ...defaultInstrumentDescriptor,
              unit: 's',
            },
            defaultInstrumentationScope
          );

          assert.strictEqual(views.length, 1);
          assert.strictEqual(views[0].name, 's_view');
        }
      });
    });

    describe('MeterSelector', () => {
      it('should match view with meter name', () => {
        const registry = new ViewRegistry();
        registry.addView(
          new View({
            name: 'foo',
            instrumentName: 'default_metric',
            meterName: 'foo',
          })
        );
        registry.addView(
          new View({
            name: 'bar',
            instrumentName: 'default_metric',
            meterName: 'bar',
          })
        );

        {
          const views = registry.findViews(defaultInstrumentDescriptor, {
            ...defaultInstrumentationScope,
            name: 'foo',
          });

          assert.strictEqual(views.length, 1);
          assert.strictEqual(views[0].name, 'foo');
        }

        {
          const views = registry.findViews(defaultInstrumentDescriptor, {
            ...defaultInstrumentationScope,
            name: 'bar',
          });

          assert.strictEqual(views.length, 1);
          assert.strictEqual(views[0].name, 'bar');
        }
      });
    });

    describe('viewMatchingMode', () => {
      it('should default to independent mode and return matching views separately', () => {
        const registry = new ViewRegistry();
        registry.addView(
          new View({ instrumentName: 'foo', description: 'desc1' })
        );
        registry.addView(
          new View({
            instrumentName: 'foo',
            aggregation: { type: AggregationType.SUM },
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 2);
        assert.strictEqual(views[0].description, 'desc1');
        assert.strictEqual(views[1].aggregation, SUM_AGGREGATION);
      });

      it('should warn and fall back to independent mode for unsupported viewMatchingMode', () => {
        const warnStub = sinon.stub(diag, 'warn');
        const registry = new ViewRegistry(
          'invalid' as unknown as ViewMatchingMode
        );

        assert.strictEqual(warnStub.callCount, 1);
        assert.ok(
          warnStub.calledWithMatch(
            'Unsupported viewMatchingMode "invalid", falling back to "independent"'
          )
        );

        registry.addView(
          new View({ instrumentName: 'foo', description: 'desc1' })
        );
        registry.addView(
          new View({ instrumentName: 'foo', description: 'desc2' })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 2);
      });

      it('should return empty array when no views match in composable mode', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({ instrumentName: 'other', description: 'desc' })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 0);
      });

      it('should return single matching view unchanged in composable mode', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: 'renamed',
            description: 'desc',
            aggregation: { type: AggregationType.LAST_VALUE },
            aggregationCardinalityLimit: 100,
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.strictEqual(views[0].name, 'renamed');
        assert.strictEqual(views[0].description, 'desc');
        assert.strictEqual(views[0].aggregation, LAST_VALUE_AGGREGATION);
        assert.strictEqual(views[0].aggregationCardinalityLimit, 100);
      });

      it('should merge unnamed matching views with last-wins precedence for description, aggregation, and cardinality limit', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            description: 'first desc',
            aggregation: {
              type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
              options: { boundaries: [1, 10], recordMinMax: false },
            },
            aggregationCardinalityLimit: 100,
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            description: 'second desc',
            aggregationCardinalityLimit: 250,
          })
        );
        // Third view omits description, aggregation, and cardinality limit
        registry.addView(
          new View({
            instrumentName: '*',
            attributesProcessors: [createDenyListAttributesProcessor(['drop'])],
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.strictEqual(views[0].name, undefined);
        assert.strictEqual(views[0].description, 'second desc');
        assert.ok(
          views[0].aggregation instanceof ExplicitBucketHistogramAggregation
        );
        assert.strictEqual(views[0].aggregationCardinalityLimit, 250);
        assert.deepStrictEqual(
          views[0].attributesProcessor.process({ keep: '1', drop: '2' }),
          { keep: '1' }
        );
      });

      it('should merge exemplarReservoir with last-wins precedence', () => {
        const first = () => new SimpleFixedSizeExemplarReservoir(1);
        const second = () => new SimpleFixedSizeExemplarReservoir(2);
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({ instrumentName: 'foo', exemplarReservoir: first })
        );
        registry.addView(
          new View({ instrumentName: '*', exemplarReservoir: second })
        );
        // Third view omits exemplarReservoir
        registry.addView(new View({ instrumentName: '*', description: 'd' }));

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.strictEqual(views[0].exemplarReservoir, second);
      });

      it('should allow explicit empty description to override earlier description', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({ instrumentName: 'foo', description: 'initial' })
        );
        registry.addView(new View({ instrumentName: '*', description: '' }));

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.strictEqual(views[0].description, '');
      });

      it('should distinguish explicit DEFAULT aggregation from omitted aggregation', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: '*',
            aggregation: { type: AggregationType.DROP },
          })
        );
        registry.addView(
          new View({
            instrumentName: 'foo',
            aggregation: { type: AggregationType.DEFAULT },
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            description: 'keep default aggregation',
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.strictEqual(views[0].aggregation, DEFAULT_AGGREGATION);
        assert.strictEqual(views[0].description, 'keep default aggregation');

        const droppedViews = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'other' },
          defaultInstrumentationScope
        );
        assert.strictEqual(droppedViews.length, 1);
        assert.strictEqual(droppedViews[0].aggregation, DROP_AGGREGATION);
      });

      it('should treat complex aggregation options as atomic without merging fields across views', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            aggregation: {
              type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
              options: { boundaries: [1, 10], recordMinMax: false },
            },
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            aggregation: {
              type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
              options: { boundaries: [5, 50] },
            },
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        const aggregator = views[0].aggregation.createAggregator(
          defaultInstrumentDescriptor
        );
        assert.deepStrictEqual((aggregator as any).boundaries, [5, 50]);
        assert.strictEqual((aggregator as any)._recordMinMax, true);
      });

      it('should combine attributesProcessors with logical AND in registration order', () => {
        const registry = new ViewRegistry('composable');
        const customOrder: string[] = [];
        const p1: IAttributesProcessor = {
          process: attrs => {
            customOrder.push('p1');
            return attrs;
          },
        };
        const p2: IAttributesProcessor = {
          process: attrs => {
            customOrder.push('p2');
            return attrs;
          },
        };

        registry.addView(
          new View({
            instrumentName: 'foo',
            attributesProcessors: [
              createAllowListAttributesProcessor(['a', 'b', 'c']),
              p1,
            ],
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            attributesProcessors: [
              createAllowListAttributesProcessor(['b', 'c', 'd']),
            ],
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            attributesProcessors: [
              createDenyListAttributesProcessor(['c']),
              p2,
            ],
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.deepStrictEqual(
          views[0].attributesProcessor.process({
            a: '1',
            b: '2',
            c: '3',
            d: '4',
            e: '5',
          }),
          { b: '2' }
        );
        assert.deepStrictEqual(customOrder, ['p1', 'p2']);
      });

      it('should use noop attributesProcessor when no views in group specify attributesProcessors', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({ instrumentName: 'foo', description: 'd1' })
        );
        registry.addView(
          new View({ instrumentName: '*', aggregationCardinalityLimit: 50 })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.strictEqual(
          views[0].attributesProcessor,
          createNoopAttributesProcessor()
        );
      });

      it('should defensively copy attributesProcessors passed to View', () => {
        const processors: IAttributesProcessor[] = [
          createAllowListAttributesProcessor(['a', 'b']),
        ];
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            attributesProcessors: processors,
          })
        );
        processors.push(createDenyListAttributesProcessor(['a']));
        registry.addView(
          new View({
            instrumentName: '*',
            description: 'extra',
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.deepStrictEqual(
          views[0].attributesProcessor.process({ a: '1', b: '2', c: '3' }),
          { a: '1', b: '2' }
        );
      });

      it('should group by configured stream name and apply unnamed views in registration order', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: '*',
            description: 'before',
            attributesProcessors: [createDenyListAttributesProcessor(['p1'])],
          })
        );
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: 'stream_a',
            description: 'stream a desc',
            aggregation: { type: AggregationType.SUM },
          })
        );
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: 'stream_b',
            aggregation: { type: AggregationType.LAST_VALUE },
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            attributesProcessors: [createDenyListAttributesProcessor(['p2'])],
            aggregationCardinalityLimit: 500,
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 2);

        assert.strictEqual(views[0].name, 'stream_a');
        assert.strictEqual(views[0].description, 'stream a desc');
        assert.strictEqual(views[0].aggregation, SUM_AGGREGATION);
        assert.strictEqual(views[0].aggregationCardinalityLimit, 500);
        assert.deepStrictEqual(
          views[0].attributesProcessor.process({ p1: 1, p2: 2, keep: 3 }),
          { keep: 3 }
        );

        assert.strictEqual(views[1].name, 'stream_b');
        assert.strictEqual(views[1].description, 'before');
        assert.strictEqual(views[1].aggregation, LAST_VALUE_AGGREGATION);
        assert.strictEqual(views[1].aggregationCardinalityLimit, 500);
        assert.deepStrictEqual(
          views[1].attributesProcessor.process({ p1: 1, p2: 2, keep: 3 }),
          { keep: 3 }
        );
      });

      it('should respect registration order when an unnamed view follows a named view', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: 'renamed',
            description: 'named desc',
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            description: 'global override',
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.strictEqual(views[0].name, 'renamed');
        assert.strictEqual(views[0].description, 'global override');
      });

      it('should group configured stream names case-insensitively with last-wins casing', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: 'MyStream',
            description: 'first',
            aggregation: { type: AggregationType.SUM },
          })
        );
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: 'mystream',
            description: 'second',
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.strictEqual(views[0].name, 'mystream');
        assert.strictEqual(views[0].description, 'second');
        assert.strictEqual(views[0].aggregation, SUM_AGGREGATION);
      });

      it('should create separate streams when one view explicitly configures the instrument name and another renames it', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: 'foo',
            description: 'original name stream',
          })
        );
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: 'bar',
            description: 'renamed stream',
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            attributesProcessors: [
              createDenyListAttributesProcessor(['secret']),
            ],
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 2);
        assert.strictEqual(views[0].name, 'foo');
        assert.strictEqual(views[0].description, 'original name stream');
        assert.deepStrictEqual(
          views[0].attributesProcessor.process({ secret: 'x', ok: 'y' }),
          { ok: 'y' }
        );
        assert.strictEqual(views[1].name, 'bar');
        assert.strictEqual(views[1].description, 'renamed stream');
        assert.deepStrictEqual(
          views[1].attributesProcessor.process({ secret: 'x', ok: 'y' }),
          { ok: 'y' }
        );
      });

      it('should drop all attributes when logical AND includes an empty allow-list', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            attributesProcessors: [
              createAllowListAttributesProcessor(['a', 'b']),
            ],
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            attributesProcessors: [createAllowListAttributesProcessor([])],
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.deepStrictEqual(
          views[0].attributesProcessor.process({ a: '1', b: '2', c: '3' }),
          {}
        );
      });

      it('should treat explicit empty attributesProcessors array as a no-op when composed', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            attributesProcessors: [],
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            attributesProcessors: [createAllowListAttributesProcessor(['a'])],
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.deepStrictEqual(
          views[0].attributesProcessor.process({ a: '1', b: '2' }),
          { a: '1' }
        );
      });

      it('should allow a later DROP aggregation to override an earlier non-DROP aggregation', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            aggregation: { type: AggregationType.SUM },
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            aggregation: { type: AggregationType.DROP },
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.strictEqual(views[0].aggregation, DROP_AGGREGATION);
      });

      it('should preserve first-seen stream order with last-wins casing for interleaved case-insensitive names', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: 'MyStream',
            description: 'first',
          })
        );
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: 'OtherStream',
            description: 'other',
          })
        );
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: 'mystream',
            description: 'updated',
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 2);
        assert.strictEqual(views[0].name, 'mystream');
        assert.strictEqual(views[0].description, 'updated');
        assert.strictEqual(views[1].name, 'OtherStream');
        assert.strictEqual(views[1].description, 'other');
      });

      it('should treat explicit empty string name distinctly from unspecified name', () => {
        const registry = new ViewRegistry('composable');
        registry.addView(
          new View({
            instrumentName: 'foo',
            name: '',
            description: 'empty name',
          })
        );
        registry.addView(
          new View({
            instrumentName: '*',
            attributesProcessors: [createAllowListAttributesProcessor(['a'])],
          })
        );

        const views = registry.findViews(
          { ...defaultInstrumentDescriptor, name: 'foo' },
          defaultInstrumentationScope
        );
        assert.strictEqual(views.length, 1);
        assert.strictEqual(views[0].name, '');
        assert.strictEqual(views[0].description, 'empty name');
        assert.deepStrictEqual(
          views[0].attributesProcessor.process({ a: '1', b: '2' }),
          { a: '1' }
        );
      });
    });
  });
});
