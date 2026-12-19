// Builds the shared interface and the Electron shell into dist/.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { build } from 'esbuild';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/ui', { recursive: true });

await build({
  entryPoints: ['src/ui/app.tsx', 'src/ui/style.css'],
  outdir: 'dist/ui',
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'chrome80', // phones with a WebView nobody updated,
  jsx: 'automatic',
  jsxImportSource: 'preact',
  loader: { '.woff2': 'file' },
  assetNames: '[name]',
});
cpSync('src/ui/index.html', 'dist/ui/index.html');

await build({
  entryPoints: { main: 'electron/main.ts', preload: 'electron/preload.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron', 'koffi'],
});
console.log('bundled');
