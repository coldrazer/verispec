// Bundles the Custom UI into static/ui/build (the Forge resource path).
import { build } from 'esbuild';
import { mkdirSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const src = fileURLToPath(new URL('../static/ui/src/', import.meta.url));
const out = fileURLToPath(new URL('../static/ui/build/', import.meta.url));
mkdirSync(out, { recursive: true });
await build({
  entryPoints: [`${src}main.js`],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  outfile: `${out}main.js`,
  logLevel: 'info',
});
for (const f of ['index.html', 'styles.css']) copyFileSync(`${src}${f}`, `${out}${f}`);
console.log('UI built in static/ui/build');

// Local preview bundle: same UI, with the bridge stubbed out.
mkdirSync(fileURLToPath(new URL('../static/ui/preview/', import.meta.url)), { recursive: true });
await build({
  entryPoints: [`${src}main.js`],
  bundle: true,
  format: 'iife',
  target: ['es2020'],
  outfile: fileURLToPath(new URL('../static/ui/preview/main.js', import.meta.url)),
  alias: { '@forge/bridge': `${src}bridge-stub.js` },
  logLevel: 'warning',
});
