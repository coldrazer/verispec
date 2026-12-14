#!/usr/bin/env node
// Run the VeriSpec compiler + model checker on markdown pages locally.
//   node scripts/demo-cli.mjs demo/billing-policy-v2.md demo/fulfillment-runbook.md [--json]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { textToAdf } from '../src/core/adf.js';
import { analyzeDocuments } from '../src/core/pipeline.js';

const args = process.argv.slice(2);
const json = args.includes('--json');
const files = args.filter((a) => !a.startsWith('--'));
const docs = files.map((f, i) => {
  const text = readFileSync(f, 'utf8');
  const title = (/^#\s+(.+)$/m.exec(text) || [, basename(f)])[1];
  return { pageId: String(1000 + i), title, url: `https://example.atlassian.net/wiki/pages/${1000 + i}`, version: 1, adf: textToAdf(text) };
});
const r = analyzeDocuments(docs);
if (json) { console.log(JSON.stringify(r, null, 2)); process.exit(0); }
const s = r.summary;
console.log(`\nVeriSpec — ${r.ir.entity} model from ${docs.map((d) => d.title).join(' + ')}`);
console.log(`Contract ${r.contractHash.slice(0, 12)} · ${r.check.stats.states} configurations · ${r.check.stats.transitions} transitions · ${r.check.stats.ms} ms · ${r.check.complete ? 'exhaustive' : 'bounded'}`);
console.log(`States: ${r.ir.states.map((x) => x.name).join(', ')} | initial ${r.ir.initial} | final ${r.ir.finals.map((f) => f.name).join(', ')}`);
console.log(`Rules: ${r.ir.events.length} | Invariants: ${s.invariants} (${s.proven} proven, ${s.violated} violated, ${s.bounded} bounded)`);
console.log(`Prose coverage: ${r.stats.formalized}/${r.stats.normative} requirement sentences formalized\n`);
for (const i of r.check.invariants) console.log(`  ${i.status === 'proven' ? '✓' : i.status === 'violated' ? '✗' : '~'} ${i.id} ${i.text}`);
console.log(`\nVerdict: ${s.verdict.toUpperCase()} — ${s.errors} error(s), ${s.warnings} warning(s)\n`);
for (const f of r.check.findings) {
  console.log(`[${f.id}] ${f.severity.toUpperCase()} ${f.title}`);
  console.log(`      ${f.message}`);
  if (f.trace) {
    console.log(`      trace: ${f.trace.start.state}${f.trace.steps.map((st) => ` --${st.role}:${st.verb}--> ${st.to}`).join('')}`);
  }
  for (const c of f.cites || []) console.log(`      ↳ ${c.pageTitle} ¶${c.block}: “${c.quote}”`);
}
for (const u of r.ir.unparsed) console.log(`[unparsed] ${u.cite.pageTitle} ¶${u.cite.block}: “${u.text}” — ${u.reason}`);
