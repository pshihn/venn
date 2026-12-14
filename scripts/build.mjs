import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { rmSync, mkdirSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

// Emit TypeScript declarations
execSync('npx tsc --emitDeclarationOnly', { stdio: 'inherit' });

const common = {
  bundle: true,
  sourcemap: true,
  target: 'es2022',
  minify: true,
  treeShaking: true,
};

await Promise.all([
  // Full ESM bundle (elements + renderers + core)
  build({
    ...common,
    entryPoints: ['src/index.ts'],
    format: 'esm',
    outfile: 'dist/venny.esm.js',
  }),
  // Full IIFE bundle for CDN / <script> tag usage
  build({
    ...common,
    entryPoints: ['src/index.ts'],
    format: 'iife',
    globalName: 'Venny',
    outfile: 'dist/venny.iife.js',
  }),
  // Headless Core ESM bundle
  build({
    ...common,
    entryPoints: ['src/core/index.ts'],
    format: 'esm',
    outfile: 'dist/venny-core.esm.js',
  }),
  // Renderers ESM bundle
  build({
    ...common,
    entryPoints: ['src/renderers/index.ts'],
    format: 'esm',
    outfile: 'dist/venny-renderers.esm.js',
  }),
  // Elements ESM bundle
  build({
    ...common,
    entryPoints: ['src/elements/index.ts'],
    format: 'esm',
    outfile: 'dist/venny-elements.esm.js',
  }),
]);

console.log('Built Venny v2 bundles in dist/');
