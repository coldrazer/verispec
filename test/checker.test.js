import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDocuments, analyzeIR } from '../src/core/pipeline.js';
import { mergeIRs } from '../src/core/ir.js';
import { demo, doc } from './helpers.js';

const contradictory = () => analyzeDocuments([doc(demo('billing-policy-v2.md'), 0), doc(demo('fulfillment-runbook.md'), 1)]);

test('finds the cross-page contradiction with a shortest counterexample', () => {
  const r = contradictory();
  assert.equal(r.summary.verdict, 'violations');
  assert.equal(r.check.complete, true);
  const inv4 = r.check.invariants.find((i) => i.id === 'INV-4');
  assert.equal(inv4.status, 'violated');
  assert.deepEqual(inv4.trace.path, ['Draft', 'Submitted', 'Submitted', 'Refunded', 'Shipped']);
  const f = r.check.findings.find((x) => x.invariantId === 'INV-4');
  assert.deepEqual(f.cites.map((c) => c.pageTitle), ['Billing Policy v2', 'Fulfillment Runbook']);
  assert.equal(f.trace.steps.at(-1).cite.pageTitle, 'Fulfillment Runbook');
});

test('detects privilege bypass, final-state exit, deadlock and unreachable states', () => {
  const kinds = contradictory().check.findings.map((f) => f.kind);
  for (const k of ['privilege', 'conflict', 'deadlock', 'unreachable']) assert.ok(kinds.includes(k), k);
  const priv = contradictory().check.findings.find((f) => f.kind === 'privilege');
  assert.equal(priv.trace.steps.at(-1).role, 'Support Agent');
  assert.equal(priv.trace.steps.length, 2);
});

test('the fixed runbook verifies cleanly', () => {
  const r = analyzeDocuments([doc(demo('billing-policy-v2.md'), 0), doc(demo('fulfillment-runbook-fixed.md'), 1)]);
  assert.equal(r.summary.verdict, 'verified');
  assert.equal(r.summary.proven, 4);
  assert.equal(r.check.findings.length, 0);
});

test('deterministic: same spec, same hash and same traces', () => {
  const a = contradictory(); const b = contradictory();
  assert.equal(a.contractHash, b.contractHash);
  assert.deepEqual(a.check.findings.map((f) => f.trace?.path), b.check.findings.map((f) => f.trace?.path));
});

const base = () => ({
  version: 1, entity: 'Job', states: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], initial: 'A', finals: [{ name: 'C' }],
  roles: [{ name: 'Ops' }], vars: [{ name: 'n', type: 'int', min: 0, max: 3, init: 0 }], events: [], invariants: [], sources: [], unparsed: [],
});

test('contradictory rules for the same action are reported', () => {
  const ir = base();
  ir.events.push({ id: 'go1', verb: 'go', from: ['A'], to: 'B', roles: ['Ops'], guard: null, effects: [], cite: { pageTitle: 'P1', quote: 'go to B' } });
  ir.events.push({ id: 'go2', verb: 'go', from: ['A'], to: 'C', roles: ['Ops'], guard: null, effects: [], cite: { pageTitle: 'P2', quote: 'go to C' } });
  ir.events.push({ id: 'fin', verb: 'finish', from: ['B'], to: 'C', roles: ['Ops'], guard: null, effects: [] });
  const r = analyzeIR(ir);
  const c = r.check.findings.find((f) => f.kind === 'conflict');
  assert.ok(c);
  assert.deepEqual(c.rules.sort(), ['go1', 'go2']);
});

test('counter overflow and dead rules', () => {
  const ir = base();
  ir.events.push({ id: 'inc', verb: 'bump', from: ['A'], to: 'A', roles: ['Ops'], guard: null, effects: [{ var: 'n', expr: 'n + 1' }] });
  ir.events.push({ id: 'never', verb: 'jump', from: ['A'], to: 'C', roles: ['Ops'], guard: 'n > 5', effects: [] });
  const r = analyzeIR(ir);
  const kinds = r.check.findings.map((f) => f.kind);
  assert.ok(kinds.includes('range'));
  assert.ok(kinds.includes('dead-rule'));
});

test('type errors make the verdict invalid', () => {
  const ir = base();
  ir.events.push({ id: 'bad', verb: 'bad', from: ['A'], to: 'Z', roles: ['Ops'], guard: null, effects: [] });
  ir.invariants.push({ id: 'INV-1', kind: 'always', expr: 'n && true', text: 'bad' });
  const r = analyzeIR(ir);
  assert.equal(r.summary.verdict, 'invalid');
  assert.ok(r.check.findings.filter((f) => f.kind === 'type-error').length >= 2);
});

test('budget limits give a bounded (not proven) verdict', () => {
  const ir = base();
  ir.vars = [{ name: 'n', type: 'int', min: 0, max: 900, init: 0 }, { name: 'm', type: 'int', min: 0, max: 900, init: 0 }];
  ir.events.push({ id: 'a', verb: 'a', from: ['A'], to: 'A', roles: ['Ops'], guard: 'n < 900', effects: [{ var: 'n', expr: 'n + 1' }] });
  ir.events.push({ id: 'b', verb: 'b', from: ['A'], to: 'A', roles: ['Ops'], guard: 'm < 900', effects: [{ var: 'm', expr: 'm + 1' }] });
  ir.invariants.push({ id: 'INV-1', kind: 'always', expr: 'n <= 900', text: 'n bounded' });
  const r = analyzeIR(ir, { maxStates: 5000 });
  assert.equal(r.check.complete, false);
  assert.equal(r.check.invariants[0].status, 'bounded');
  assert.equal(r.summary.verdict, 'incomplete');
});

test('merging JSON IRs reports conflicting variable definitions', () => {
  const a = base(); a.vars[0].cite = { pageTitle: 'A' }; a.sources = [{ title: 'Doc A' }];
  const b = base(); b.vars = [{ name: 'n', type: 'bool', init: false, cite: { pageTitle: 'B' } }]; b.sources = [{ title: 'Doc B' }];
  const { findings } = mergeIRs([a, b]);
  assert.equal(findings[0].kind, 'conflict');
});
