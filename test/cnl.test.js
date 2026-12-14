import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileDocuments, splitSentences } from '../src/core/cnl.js';
import { demo, doc } from './helpers.js';

test('sentence splitting keeps code spans intact', () => {
  assert.deepEqual(splitSentences('A can go. Then `x.y == 1` holds. Done'), ['A can go', 'Then `x.y == 1` holds', 'Done']);
});

test('compiles the Billing Policy demo page with citations', () => {
  const { ir, stats } = compileDocuments([doc(demo('billing-policy-v2.md'))]);
  assert.equal(ir.entity, 'Order');
  assert.deepEqual(ir.states.map((s) => s.name), ['Draft', 'Submitted', 'Paid', 'Shipped', 'Refunded', 'Disputed', 'Archived']);
  assert.equal(ir.initial, 'Draft');
  assert.deepEqual(ir.finals.map((f) => f.name), ['Shipped', 'Refunded', 'Archived']);
  assert.deepEqual(ir.roles.map((r) => r.name), ['Customer', 'Billing Admin', 'Warehouse', 'Support Agent']);
  const refund = ir.events.find((e) => e.verb === 'refund');
  assert.deepEqual(refund.from, ['Submitted', 'Paid']);
  assert.equal(refund.to, 'Refunded');
  assert.deepEqual(refund.roles, ['Billing Admin']);
  assert.match(refund.cite.quote, /Billing Admin can refund/);
  assert.equal(refund.cite.pageTitle, 'Billing Policy v2');
  const ship = ir.events.find((e) => e.verb === 'ship');
  assert.equal(ship.guard, 'labelPrinted');
  const label = ir.events.filter((e) => e.verb === 'print a label');
  assert.equal(label.length, 2, 'one self-loop per state');
  assert.ok(label.every((e) => e.from[0] === e.to && e.effects[0].var === 'labelPrinted'));
  const chargeback = ir.events.find((e) => e.to === 'Disputed');
  assert.equal(chargeback.verb, 'chargeback is received');
  assert.equal(chargeback.roles[0], 'System');
  const inv = Object.fromEntries(ir.invariants.map((i) => [i.id, i]));
  assert.equal(inv['INV-1'].kind, 'only_roles');
  assert.deepEqual(inv['INV-1'].roles, ['Billing Admin']);
  assert.equal(inv['INV-2'].expr, 'state != Shipped || (paymentCaptured)');
  assert.deepEqual([inv['INV-4'].kind, inv['INV-4'].after, inv['INV-4'].state], ['never_after', 'Refunded', 'Shipped']);
  assert.equal(ir.unparsed.length, 0);
  assert.equal(stats.formalized, 16);
  assert.equal(stats.normative, 16);
});

test('unrecognised requirements are reported, not dropped', () => {
  const { ir } = compileDocuments([doc(demo('billing-policy-v2.md'), 0), doc(demo('fulfillment-runbook.md'), 1)]);
  assert.equal(ir.unparsed.length, 1);
  assert.match(ir.unparsed[0].text, /freight carrier/);
  assert.equal(ir.unparsed[0].cite.pageTitle, 'Fulfillment Runbook');
});

test('transition tables and verispec JSON blocks', () => {
  const text = [
    '# Ticket workflow',
    '```verispec',
    JSON.stringify({ entity: 'Ticket', states: ['Open', 'Review', 'Closed'], initial: 'Open', finals: ['Closed'], roles: ['Dev', 'Lead'], vars: [{ name: 'approvals', type: 'int', min: 0, max: 3, init: 0 }] }),
    '```',
    '| From | Action | To | Role | When | Sets |',
    '| --- | --- | --- | --- | --- | --- |',
    '| Open | request review | Review | Dev | - | - |',
    '| Review | approve | Review | Lead | approvals is less than 3 | increment approvals |',
    '| Review | close | Closed | Lead | approvals is at least 2 | - |',
    'Invariant #7: A Ticket can only be Closed if approvals is at least 2.',
  ].join('\n');
  const { ir } = compileDocuments([doc(text)]);
  assert.equal(ir.entity, 'Ticket');
  assert.equal(ir.events.length, 3);
  const approve = ir.events.find((e) => e.verb === 'approve');
  assert.equal(approve.guard, 'approvals < 3');
  assert.deepEqual(approve.effects, [{ var: 'approvals', expr: 'approvals + 1' }]);
  assert.equal(ir.invariants[0].id, 'INV-7');
  assert.equal(ir.invariants[0].expr, 'state != Closed || (approvals >= 2)');
});

test('conditions with once(), state checks, or/and and backticks', () => {
  const text = [
    'A Claim has the states New, Approved, Paid, Rejected.',
    'Roles: Adjuster, Manager.',
    'Track flagged as a boolean, initially false.',
    'An Adjuster can approve a Claim from New to Approved when flagged is false.',
    'A Manager can approve a Claim from New to Approved when flagged is true or `state == New`.',
    'An Adjuster can flag a New Claim, which sets flagged to true.',
    'The System can pay a Claim from Approved to Paid.',
    'A Claim must never be Paid while flagged is true.',
  ].join('\n');
  const { ir } = compileDocuments([doc(text)]);
  assert.equal(ir.unparsed.length, 1, 'self-loop sentence needs "for a"; reported');
  assert.equal(ir.events.find((e) => e.roles[0] === 'Manager').guard, '(flagged) || (state == New)');
  assert.equal(ir.invariants[0].expr, '!(state == Paid && (flagged))');
});
