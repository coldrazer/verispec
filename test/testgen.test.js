import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compileDocuments } from '../src/core/cnl.js';
import { generatePropertyTests, propertyIds, suiteHashes } from '../src/core/testgen.js';
import { demo, doc } from './helpers.js';

const fixedIR = () => compileDocuments([doc(demo('billing-policy-v2.md'), 0), doc(demo('fulfillment-runbook-fixed.md'), 1)]).ir;
const ws = fileURLToPath(new URL('../demo/agent-workspace/', import.meta.url));

function runJs(impl) {
  const dir = mkdtempSync(join(tmpdir(), 'verispec-'));
  const g = generatePropertyTests(fixedIR(), { issueKey: 'SHOP-42' });
  writeFileSync(join(dir, g.filename), g.content);
  for (const f of ['order.mjs', 'order.fixed.mjs', 'verispec.adapter.mjs']) copyFileSync(join(ws, f), join(dir, f));
  const out = spawnSync(process.execPath, [join(dir, g.filename), '--adapter', join(dir, 'verispec.adapter.mjs')], { env: { ...process.env, VERISPEC_IMPL: impl }, encoding: 'utf8' });
  return { g, status: out.status, result: JSON.parse(out.stdout) };
}

test('suite is deterministic and hashed', () => {
  const a = generatePropertyTests(fixedIR(), { issueKey: 'SHOP-42' });
  const b = generatePropertyTests(fixedIR(), { issueKey: 'SHOP-42' });
  assert.equal(a.suiteHash, b.suiteHash);
  assert.ok(a.content.includes(a.suiteHash));
  assert.ok(suiteHashes(fixedIR(), 'SHOP-42').includes(a.suiteHash));
  assert.equal(propertyIds(fixedIR()).length, 12);
});

test('generated JS suite catches the buggy implementation', () => {
  const { status, result } = runJs('buggy');
  assert.equal(status, 1);
  const failed = result.properties.filter((p) => p.status === 'fail').map((p) => p.id);
  assert.ok(failed.includes('INV-4'));
  assert.ok(failed.includes('GUARD:ship'));
});

test('generated JS suite passes the fixed implementation with full coverage', () => {
  const { g, status, result } = runJs('fixed');
  assert.equal(status, 0);
  assert.equal(result.passed, result.total);
  assert.equal(result.contractHash, g.contractHash);
  assert.equal(result.suiteHash, g.suiteHash);
  assert.equal(result.coverage.configurations, 15);
});

test('generated Python suite runs when python3 is available', (t) => {
  const py = spawnSync('python3', ['--version']);
  if (py.status !== 0) return t.skip('python3 not installed');
  const dir = mkdtempSync(join(tmpdir(), 'verispec-py-'));
  const g = generatePropertyTests(fixedIR(), { language: 'python' });
  writeFileSync(join(dir, g.filename), g.content);
  writeFileSync(join(dir, 'verispec_adapter.py'), `
class O:
    def __init__(self): self.state="Draft"; self.labelPrinted=False; self.paymentCaptured=False
class A:
    def __init__(self): self.o=O()
    def apply(self, verb, role): return False
    def snapshot(self): return {"state": self.o.state, "vars": {}}
def create_adapter(): return A()
`);
  const out = execFileSync('python3', [g.filename], { cwd: dir, encoding: 'utf8' });
  const r = JSON.parse(out);
  assert.equal(r.language, 'python');
  assert.equal(r.passed, r.total, 'an implementation that refuses everything is safe');
});
