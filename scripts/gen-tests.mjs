#!/usr/bin/env node
// Generate the property-test suite for a set of markdown spec pages (local stand-in
// for the generate_property_tests MCP tool).
//   node scripts/gen-tests.mjs <outDir> [--python] [--issue KEY] page1.md page2.md ...
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { textToAdf } from '../src/core/adf.js';
import { compileDocuments } from '../src/core/cnl.js';
import { generatePropertyTests } from '../src/core/testgen.js';

const args = process.argv.slice(2);
const out = args[0];
const py = args.includes('--python');
const ii = args.indexOf('--issue');
const issueKey = ii > 0 ? args[ii + 1] : null;
const files = args.slice(1).filter((a, i, arr) => !a.startsWith('--') && arr[i - 1] !== '--issue');
const docs = files.map((f, i) => {
  const text = readFileSync(f, 'utf8');
  return { pageId: String(1000 + i), title: (/^#\s+(.+)$/m.exec(text) || [, basename(f)])[1], url: '', version: 1, adf: textToAdf(text) };
});
const { ir } = compileDocuments(docs);
const g = generatePropertyTests(ir, { language: py ? 'python' : 'javascript', issueKey });
mkdirSync(out, { recursive: true });
writeFileSync(join(out, g.filename), g.content);
writeFileSync(join(out, `${g.adapterFilename}.template`), g.adapterTemplate);
console.log(JSON.stringify({ file: join(out, g.filename), suiteHash: g.suiteHash, contractHash: g.contractHash, properties: g.properties }, null, 2));
