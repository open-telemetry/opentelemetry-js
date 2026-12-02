/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

import path from 'path';
import ts from 'typescript';

/**
 * Why a file must not be part of the browser type-check program, or
 * `undefined` if it may be. A file that type-checks can still weaken the
 * check: built workspace types come from the Node.js barrel, and once any file
 * pulls in `@types/node`, Node.js globals are legal across the whole program.
 *
 * @param {string} fileName path relative to the project root, with a leading
 *   slash, so directory names above the project can't match
 * @returns {string | undefined}
 */
export function forbiddenReason(fileName) {
  const file = fileName.replace(/\\/g, '/');
  if (file.includes('/node_modules/@types/node/')) {
    return 'Node.js types are loaded, so Node.js globals type-check everywhere';
  }
  if (file.includes('/node_modules/')) {
    return undefined;
  }
  if (file.includes('/dist/')) {
    return 'built types of a workspace package, which come from its Node.js barrel; add a "paths" pattern that resolves it to src';
  }
  if (file.includes('/platform/node/')) {
    return 'Node.js-only module reached from browser code';
  }
  return undefined;
}

/**
 * Where to report a forbidden file: the `@types/node` or `dist` directory it
 * belongs to, so one leak is one line rather than one per declaration file.
 *
 * @param {string} fileName
 * @returns {string}
 */
export function forbiddenLocation(fileName) {
  const file = fileName.replace(/\\/g, '/');
  const match =
    /^(.*\/node_modules\/@types\/node)\//.exec(file) ??
    /^(.*?\/dist)\//.exec(file);
  return match ? match[1] : file;
}

/**
 * Type-check the program described by a tsconfig and list everything in it
 * that must not be. Forbidden locations are relative to the tsconfig's
 * directory, with `/` separators.
 *
 * @param {string} configPath
 * @returns {{
 *   diagnostics: readonly ts.Diagnostic[],
 *   forbidden: { location: string, reason: string }[],
 * }}
 */
export function checkBrowserProgram(configPath) {
  /** @type {ts.Diagnostic[]} */
  const configErrors = [];
  const config = ts.getParsedCommandLineOfConfigFile(
    configPath,
    {},
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: d => configErrors.push(d),
    }
  );
  // Stop at config errors: type-checking whatever program a broken config
  // still yields only buries them.
  if (!config || config.errors.length > 0) {
    return {
      diagnostics: [...configErrors, ...(config?.errors ?? [])],
      forbidden: [],
    };
  }

  const program = ts.createProgram({
    rootNames: config.fileNames,
    options: config.options,
    projectReferences: config.projectReferences,
  });

  const root = path.dirname(path.resolve(configPath));
  /** @type {Map<string, string>} */
  const forbidden = new Map();
  for (const { fileName } of program.getSourceFiles()) {
    const file = `/${path.relative(root, fileName).split(path.sep).join('/')}`;
    const reason = forbiddenReason(file);
    if (reason) {
      forbidden.set(forbiddenLocation(file).slice(1), reason);
    }
  }

  return {
    diagnostics: ts.getPreEmitDiagnostics(program),
    forbidden: [...forbidden].map(([location, reason]) => ({
      location,
      reason,
    })),
  };
}

/**
 * @param {readonly ts.Diagnostic[]} diagnostics
 * @param {string} cwd
 * @param {boolean} color
 */
export function formatDiagnostics(diagnostics, cwd, color) {
  const host = {
    getCanonicalFileName: f => f,
    getCurrentDirectory: () => cwd,
    getNewLine: () => '\n',
  };
  return color
    ? ts.formatDiagnosticsWithColorAndContext(diagnostics, host)
    : ts.formatDiagnostics(diagnostics, host);
}
