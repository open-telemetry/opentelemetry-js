import { defineConfig } from 'tsdown';
import baseConfig from '../../../tsdown.config.ts';

// Both #deps variants stay as entries so each package.json#imports condition
// has a real file to resolve to: lazy.cjs for `require`, eager.mjs otherwise.
// #deps is left unbundled; resolving it at build time would pick one variant
// for both output formats.
export default defineConfig({
  ...baseConfig,
  entry: ['src/index.ts', 'src/deps/lazy.ts', 'src/deps/eager.ts'],
  deps: {
    ...baseConfig.deps,
    neverBundle: ['#platform', '#deps'],
  },
});
