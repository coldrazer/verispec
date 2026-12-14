// End-to-end tests of the Forge layer against an in-memory fake site.
// Run with: node --import ./test/fakes/register.mjs --test test/forge.test.js
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { demo } from './helpers.js';
import { site } from './fakes/site.mjs';
import * as app from '../src/index.js';

const USER = 'user-1';
const call = (functionKey, payload, context = {}) =>
  app.handler({ call: { functionKey, payload }, context }, { principal: { accountId: USER } });
const actionCtx = { principal: { accountId: USER } };
const billing = () => demo('billing-policy-v2.md').replace('FULFILLMENT_RUNBOOK_URL', `${site.base}/spaces/SHOP/pages/2001/Fulfillment+Runbook`);
const workspace = fileURLToPath(new URL('../demo/agent-workspace/', import.meta.url));

function runSuite(files, impl) {
  const dir = mkdtempSync(join(tmpdir(), 'verispec-'));
  for (const f of ['order.mjs', 'order.fixed.mjs', 'verispec.adapter.mjs']) copyFileSync(join(workspace, f), join(dir, f));
  const suite = files.find((f) => f.path.endsWith('.properties.mjs'));
  writeFileSync(join(dir, suite.path), suite.content);
  try {
    return execFileSync(process.execPath, [join(dir, suite.path)], { cwd: dir, env: { ...process.env, VERISPEC_IMPL: impl }, encoding: 'utf8' });
  } catch (e) { return e.stdout; }
}

before(() => {
  site.reset();
  site.addPage('2000', 'Billing Policy v2', billing());
  site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook.md'));
  site.addIssue('SHOP-42', 'Implement order state machine');
});

test('Confluence macro: check finds the cross-page contradiction', async () => {
  const r = await call('analyzePage', { linkedPageIds: [] }, { extension: { type: 'macro', content: { id: '2000' } } });
  assert.equal(r.ok, true, r.error);
  const v = r.data;
  assert.equal(v.summary.verdict, 'violations');
  assert.deepEqual(v.sources.map((s) => s.title), ['Billing Policy v2', 'Fulfillment Runbook']);
  const inv4 = v.check.findings.find((f) => f.invariantId === 'INV-4');
  assert.deepEqual(inv4.trace.path, ['Draft', 'Submitted', 'Submitted', 'Refunded', 'Shipped']);
  assert.ok(v.check.graph.nodes.length >= 7);
  assert.equal(v.discovered.pageLinks, 1);
});

test('File Contradiction Blocker creates a linked Jira issue with the trace', async () => {
  const view = (await call('cachedAnalysis', { pageId: '2000' })).data;
  const f = view.check.findings.find((x) => x.invariantId === 'INV-4');
  const r = await call('fileBlocker', { pageId: '2000', findingId: f.id, projectKey: 'SHOP', blocksIssueKey: 'SHOP-42' });
  assert.equal(r.ok, true, r.error);
  const issue = site.issue(r.data.key);
  const text = JSON.stringify(issue.fields.description);
  assert.match(text, /Refunded → Shipped/);
  assert.match(text, /Fulfillment Runbook/);
  assert.equal(issue.fields.issuetype.id, '2', 'prefers Bug');
  assert.deepEqual(site.links[0], { type: { name: 'Blocks' }, inwardIssue: { key: r.data.key }, outwardIssue: { key: 'SHOP-42' } });
});

test('Done gate: no contract passes by default, contradictions block', async () => {
  const id = site.issue('SHOP-42').id;
  assert.deepEqual(await app.gate({ issue: { id } }), { result: true });
  const r = await call('attachToIssue', { pageId: '2000', issueKey: 'SHOP-42' });
  assert.equal(r.ok, true, r.error);
  const g = await app.gate({ issue: { id } });
  assert.equal(g.result, false);
  assert.match(g.errorMessage, /unresolved contradictions/);
  assert.equal(site.issue('SHOP-42').properties['verispec.contract'].verdict, 'violations');
});

test('Fixing the runbook and rechecking gives a verified contract', async () => {
  site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook-fixed.md'));
  const r = await call('recheckIssue', {}, { extension: { issue: { key: 'SHOP-42' } } });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.verdict, 'verified');
  const g = await app.gate({ issue: { id: site.issue('SHOP-42').id } });
  assert.match(g.errorMessage, /no Verification Receipt/);
});

test('MCP flow: contract, tests, failing receipt, passing receipt, gate opens', async () => {
  const contract = await app.getFormalContract({ issueKey: 'SHOP-42' }, actionCtx);
  assert.equal(contract.specVerdict, 'verified');
  assert.ok(contract.transitions.some((t) => t.command === 'ship' && /Billing Policy v2/.test(t.source)));
  const tests = await app.generatePropertyTests({ issueKey: 'SHOP-42', language: 'javascript' }, actionCtx);
  assert.equal(tests.files.length, 2);

  const bad = await app.submitProofReceipt({ issueKey: 'SHOP-42', results: runSuite(tests.files, 'buggy'), commit: 'abc123', agent: 'Claude Code' }, actionCtx);
  assert.equal(bad.status, 'rejected');
  assert.equal(bad.doneGate, 'closed');
  assert.ok(bad.failing.some((p) => p.id === 'INV-4'));

  const good = await app.submitProofReceipt({ issueKey: 'SHOP-42', results: runSuite(tests.files, 'fixed'), commit: 'def456', agent: 'Claude Code' }, actionCtx);
  assert.equal(good.status, 'accepted', good.reasons?.join('; '));
  assert.equal(good.passed, good.total);
  assert.equal(good.doneGate, 'open');
  assert.deepEqual(await app.gate({ issue: { id: site.issue('SHOP-42').id } }), { result: true });
  const comments = JSON.stringify(site.issue('SHOP-42').comments);
  assert.match(comments, new RegExp(`${good.total}/${good.total} properties proven`));

  const state = (await call('issueState', { issueKey: 'SHOP-42' })).data;
  assert.equal(state.receipt.signatureValid, true);
  assert.equal(state.history.length, 2);
});

test('Tampering with the stored receipt or changing the spec closes the gate', async () => {
  const id = site.issue('SHOP-42').id;
  const key = `receipt:${id}`;
  const real = globalThis.__kvs.values.get(key);
  globalThis.__kvs.values.set(key, { ...real, total: real.total + 1 });
  assert.match((await app.gate({ issue: { id } })).errorMessage, /signature is invalid/);
  globalThis.__kvs.values.set(key, real);
  assert.equal((await app.gate({ issue: { id } })).result, true);

  // A meaning-changing spec edit: drop the archive rule.
  site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook-fixed.md').replace(/.*archive.*\n/i, ''));
  await call('recheckIssue', { issueKey: 'SHOP-42' });
  const g = await app.gate({ issue: { id } });
  assert.equal(g.result, false);
});

test('External MCP client without user consent: permission-checked app fallback', async () => {
  site.userAuthFails = true;
  try {
    const ok = await app.getFormalContract({ issueKey: 'SHOP-42' }, actionCtx);
    assert.ok(ok.contractHash);
    assert.ok(site.calls.some((c) => c.mode === 'app' && c.path.includes('/permissions/check')));
    const denied = await app.getFormalContract({ issueKey: 'SHOP-42' }, { principal: { accountId: 'stranger' } });
    assert.match(denied.error, /could not confirm that you have access/);
    const anon = await app.getFormalContract({ issueKey: 'SHOP-42' }, {});
    assert.match(anon.error, /could not confirm/);
  } finally { site.userAuthFails = false; }
});

test('Rovo formalization: verbatim quotes only, type-checked, then re-checked', async () => {
  const bad = await app.proposeFormalModel({ pageId: '2000', model: JSON.stringify([{ type: 'invariant', value: { id: 'INV-9', kind: 'always', text: 'x', expr: 'state != Shipped' }, sourceQuote: 'This sentence is not on the page at all' }]) }, actionCtx);
  assert.equal(bad.accepted, 0);
  assert.equal(bad.rejected.length, 1);
  const typeErr = await app.proposeFormalModel({ pageId: '2000', model: JSON.stringify([{ type: 'invariant', value: { id: 'INV-9', kind: 'always', text: 't', expr: 'state != Teleported' }, sourceQuote: 'A Refunded Order must never be Shipped' }]) }, actionCtx);
  assert.equal(typeErr.saved, false);
  assert.ok(typeErr.typeErrors.length);
  const good = await app.proposeFormalModel({ pageId: '2000', model: JSON.stringify([{ type: 'invariant', value: { id: 'INV-9', kind: 'never_after', text: 'A Refunded Order must never be Shipped', after: 'Refunded', state: 'Shipped' }, sourceQuote: 'A Refunded Order must never be Shipped' }]) }, actionCtx);
  assert.equal(good.saved, true, JSON.stringify(good));
  assert.ok(good.invariants.some((i) => i.id === 'INV-9'));
});

test('Agent check returns findings with citations', async () => {
  site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook.md'));
  const r = await app.checkConfluenceSpec({ page: `${site.base}/spaces/SHOP/pages/2000/Billing+Policy+v2` }, actionCtx);
  assert.equal(r.verdict, 'violations');
  assert.ok(r.findings[0].sources.length);
  assert.ok(r.notFormalized.some((u) => /freight/.test(u.text)));
});

test('Errors come back as readable text', async () => {
  const r = await app.getFormalContract({ issueKey: 'NOPE-1' }, actionCtx);
  assert.match(r.error, /Jira returned 404/);
  const r2 = await call('fileBlocker', { pageId: '2000', findingId: 'F99', projectKey: 'SHOP' });
  assert.equal(r2.ok, false);
});
