#!/usr/bin/env node
/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Type-check every browser-capable package as a browser bundler sees it, using
 * the root tsconfig.browser.json, and fail if the program reaches built
 * workspace types, Node.js types or Node.js-only modules.
 *
 * Usage:
 *      npm run typecheck:browser   (after `npm run compile`)
 */

import path from 'path';
import { fileURLToPath } from 'url';
import {
  checkBrowserProgram,
  formatDiagnostics,
} from './lib/browser-typecheck.mjs';

const TOP = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const USE_COLOR = process.stdout.isTTY && !process.env.NO_COLOR;

const { diagnostics, forbidden } = checkBrowserProgram(
  path.join(TOP, 'tsconfig.browser.json')
);

if (diagnostics.length > 0) {
  process.stdout.write(formatDiagnostics(diagnostics, TOP, USE_COLOR));
}
for (const { location, reason } of forbidden) {
  console.log(`typecheck:browser error: ${location}: ${reason}`);
}
if (forbidden.length > 0) {
  console.log(
    'To see what imports it, run: npx tsc -p tsconfig.browser.json --explainFiles'
  );
}
if (diagnostics.length > 0 || forbidden.length > 0) {
  process.exitCode = 1;
}
