/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import { diag } from '@opentelemetry/api';
import type { InstrumentationScope } from '@opentelemetry/core';
import type { InstrumentDescriptor } from '../InstrumentDescriptor';
import type { Aggregation } from './Aggregation';
import { DEFAULT_AGGREGATION } from './Aggregation';
import type { ExemplarReservoir } from '../exemplar/ExemplarReservoir';
import type { IAttributesProcessor } from './AttributesProcessor';
import {
  createMultiAttributesProcessor,
  createNoopAttributesProcessor,
} from './AttributesProcessor';
import type { InstrumentSelector } from './InstrumentSelector';
import type { MeterSelector } from './MeterSelector';
import type { ResolvedView, View } from './View';

/**
 * Controls how multiple matching views are applied to an instrument.
 *
 * - `'independent'`: Each matching view creates a separate metric stream
 *   independently of any other views registered for the same matching instrument.
 * - `'composable'`: Matching views are grouped by configured stream `name`
 *   (case-insensitively, with unnamed views applied to every group) and merged
 *   in registration order. `description`, `aggregation` (atomically),
 *   `aggregationCardinalityLimit`, and `exemplarReservoir` use last-wins
 *   precedence, while
 *   `attributesProcessors` are chained in registration order (logical AND for
 *   allow/deny lists).
 *
 * Unsupported runtime values log a warning and fall back to `'independent'`.
 *
 * @experimental This type is experimental and is subject to breaking changes in minor releases.
 */
export type ViewMatchingMode = 'independent' | 'composable';

export class ViewRegistry {
  private _registeredViews: View[] = [];
  private _viewMatchingMode: ViewMatchingMode;

  constructor(viewMatchingMode: ViewMatchingMode = 'independent') {
    if (
      viewMatchingMode !== 'independent' &&
      viewMatchingMode !== 'composable'
    ) {
      diag.warn(
        `Unsupported viewMatchingMode "${String(viewMatchingMode)}", falling back to "independent"`
      );
      this._viewMatchingMode = 'independent';
    } else {
      this._viewMatchingMode = viewMatchingMode;
    }
  }

  addView(view: View) {
    this._registeredViews.push(view);
  }

  findViews(
    instrument: InstrumentDescriptor,
    meter: InstrumentationScope
  ): ResolvedView[] {
    const views = this._registeredViews.filter(registeredView => {
      return (
        this._matchInstrument(registeredView.instrumentSelector, instrument) &&
        this._matchMeter(registeredView.meterSelector, meter)
      );
    });

    if (this._viewMatchingMode === 'composable' && views.length > 1) {
      return this._composeViews(views);
    }

    return views;
  }

  private _composeViews(matchingViews: View[]): ResolvedView[] {
    // Collect distinct configured stream names case-insensitively,
    // preserving first-seen order and using last-wins casing.
    const configuredNames = new Map<string, string>();
    for (const view of matchingViews) {
      if (view.name != null) {
        configuredNames.set(view.name.toLowerCase(), view.name);
      }
    }

    if (configuredNames.size === 0) {
      return [this._composeStreamGroup(undefined, matchingViews)];
    }

    const composed: ResolvedView[] = [];
    for (const [canonicalName, targetName] of configuredNames) {
      const group = matchingViews.filter(
        view => view.name == null || view.name.toLowerCase() === canonicalName
      );
      composed.push(this._composeStreamGroup(targetName, group));
    }
    return composed;
  }

  private _composeStreamGroup(
    targetName: string | undefined,
    group: View[]
  ): ResolvedView {
    let description: string | undefined;
    let aggregation: Aggregation = DEFAULT_AGGREGATION;
    let aggregationCardinalityLimit: number | undefined;
    let exemplarReservoir: (() => ExemplarReservoir) | undefined;
    const attributesProcessors: IAttributesProcessor[] = [];

    for (const view of group) {
      if (view.description != null) {
        description = view.description;
      }
      if (view.hasExplicitAggregation) {
        aggregation = view.aggregation;
      }
      if (view.aggregationCardinalityLimit != null) {
        aggregationCardinalityLimit = view.aggregationCardinalityLimit;
      }
      if (view.exemplarReservoir != null) {
        exemplarReservoir = view.exemplarReservoir;
      }
      if (view.attributesProcessors != null) {
        attributesProcessors.push(...view.attributesProcessors);
      }
    }

    let attributesProcessor: IAttributesProcessor;
    if (attributesProcessors.length === 0) {
      attributesProcessor = createNoopAttributesProcessor();
    } else if (attributesProcessors.length === 1) {
      attributesProcessor = attributesProcessors[0];
    } else {
      attributesProcessor =
        createMultiAttributesProcessor(attributesProcessors);
    }

    return {
      name: targetName,
      description,
      aggregation,
      attributesProcessor,
      aggregationCardinalityLimit,
      exemplarReservoir,
    };
  }

  private _matchInstrument(
    selector: InstrumentSelector,
    instrument: InstrumentDescriptor
  ): boolean {
    return (
      (selector.getType() === undefined ||
        instrument.type === selector.getType()) &&
      selector.getNameFilter().match(instrument.name) &&
      selector.getUnitFilter().match(instrument.unit)
    );
  }

  private _matchMeter(
    selector: MeterSelector,
    meter: InstrumentationScope
  ): boolean {
    return (
      selector.getNameFilter().match(meter.name) &&
      (meter.version === undefined ||
        selector.getVersionFilter().match(meter.version)) &&
      (meter.schemaUrl === undefined ||
        selector.getSchemaUrlFilter().match(meter.schemaUrl))
    );
  }
}
