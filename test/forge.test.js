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

test('Sample demo loader seeds the current page (preserving the macro) and toggles without version conflicts', async () => {
  // Blank page in a fresh space containing only the VeriSpec macro extension node.
  const blankAdf = {
    type: 'doc',
    version: 1,
    content: [
      { type: 'extension', attrs: { extensionType: 'com.atlassian.ecosystem', extensionKey: 'verispec-replay' } },
    ],
  };
  site.pages.set('5000', { id: '5000', title: 'Untitled', spaceId: '99', adf: blankAdf, version: 1 });

  const loaded = await call('loadDemoSpecs', {}, { extension: { type: 'macro', content: { id: '5000' } } });
  assert.equal(loaded.ok, true, loaded.error);
  assert.equal(loaded.data.summary.verdict, 'violations');
  assert.equal(loaded.data.demo.variant, 'buggy');
  assert.deepEqual(loaded.data.sources.map((s) => s.title), ['Billing Policy v2', 'Fulfillment Runbook']);

  // Confirm the current page kept its macro node and was renamed to Billing Policy v2.
  const seeded = site.pages.get('5000');
  assert.equal(seeded.title, 'Billing Policy v2');
  assert.ok(seeded.adf.content.some((n) => n.type === 'extension' && n.attrs?.extensionKey === 'verispec-replay'), 'macro node preserved');

  // Repeated toggles read the current version each time and never hit a 409 conflict.
  const fixed = await call('toggleDemoRunbook', { variant: 'fixed' }, { extension: { type: 'macro', content: { id: '5000' } } });
  assert.equal(fixed.ok, true, fixed.error);
  assert.equal(fixed.data.summary.verdict, 'verified');
  assert.equal(fixed.data.demo.variant, 'fixed');

  const buggyAgain = await call('toggleDemoRunbook', { variant: 'buggy' }, { extension: { type: 'macro', content: { id: '5000' } } });
  assert.equal(buggyAgain.ok, true, buggyAgain.error);
  assert.equal(buggyAgain.data.summary.verdict, 'violations');
  assert.equal(buggyAgain.data.demo.variant, 'buggy');

  const fixedAgain = await call('toggleDemoRunbook', {}, { extension: { type: 'macro', content: { id: '5000' } } });
  assert.equal(fixedAgain.ok, true, fixedAgain.error);
  assert.equal(fixedAgain.data.summary.verdict, 'verified');
  assert.equal(fixedAgain.data.demo.variant, 'fixed');
});

test('Rovo verify_proposed_fix explains counterexample in plain English and verifies minimal patches in memory', async () => {
  site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook.md'));
  // Find the two bad rules introduced by Fulfillment Runbook.
  const before = (await call('analyzePage', { pageId: '2000', linkedPageIds: [] })).data;
  const badShip = before.ir.events.find((e) => e.verb === 'ship' && e.from.includes('Refunded'));
  const badRefund = before.ir.events.find((e) => e.verb === 'refund' && e.roles.includes('Support Agent'));
  assert.ok(badShip && badRefund);

  // Incomplete fix: removes only the bad ship rule, leaves privilege bypass & deadlock.
  const partial = await app.verifyProposedFix({
    page: '2000',
    findingId: 'INV-4',
    patch: JSON.stringify({ removeRules: [badShip.id] }),
  }, actionCtx);
  assert.equal(partial.verified, false);
  assert.equal(partial.targetResolved, true);
  assert.ok(partial.plainEnglish.steps.length === 4);
  assert.match(partial.guidance, /does NOT verify cleanly/);

  // Minimal complete fix: remove both bad exceptions, resolve Disputed deadlock, make Archived reachable.
  const complete = await app.verifyProposedFix({
    page: '2000',
    findingId: 'INV-4',
    patch: JSON.stringify({
      removeRules: [badShip.id, badRefund.id],
      addRules: [
        { id: 'resolve_dispute', verb: 'resolve a dispute', from: ['Disputed'], to: 'Refunded', roles: ['Billing Admin'] },
        { id: 'archive_draft', verb: 'archive', from: ['Draft'], to: 'Archived', roles: ['System'] },
      ],
    }),
  }, actionCtx);
  assert.equal(complete.verified, true, JSON.stringify(complete.after.remainingFindings));
  assert.match(complete.after.proven, /^(\d+)\/\1$/);
  assert.equal(complete.after.errors, 0);
  assert.ok(complete.diff.some((d) => d.op === 'remove_rule' && /Fulfillment Runbook/.test(d.source || '')));
  assert.match(complete.guidance, /verifies cleanly/);
});

test('Publish trigger re-checks dependent specs, comments on Confluence, and expires/reopens Done Jira issues', async () => {
  // Start clean: fixed runbook, SHOP-42 linked, accepted receipt, moved to Done with an assignee.
  site.pageComments = [];
  site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook-fixed.md'));
  const shop42 = site.issue('SHOP-42');
  shop42.assignee = { accountId: 'dev-1', displayName: 'Alex Rivera' };
  shop42.status = 'Done';
  shop42.statusCategory = 'done';

  await call('recheckIssue', { issueKey: 'SHOP-42' });
  const tests = await app.generatePropertyTests({ issueKey: 'SHOP-42', language: 'javascript' }, actionCtx);
  const okReceipt = await app.submitProofReceipt({ issueKey: 'SHOP-42', results: runSuite(tests.files, 'fixed'), commit: 'good123', agent: 'Claude Code' }, actionCtx);
  assert.equal(okReceipt.status, 'accepted');
  assert.equal((await app.gate({ issue: { id: shop42.id } })).result, true);

  // Warehouse edits Fulfillment Runbook (child page 2001) to re-introduce the contradiction and publishes.
  site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook.md'));
  const commentsBefore = shop42.comments.length;
  const trig = await app.onPageUpdated({ content: { id: '2001', title: 'Fulfillment Runbook', version: { message: 'Add label reuse exception' } } });
  assert.equal(trig.commented, true);
  assert.equal(site.pageComments.length, 1);
  assert.equal(site.pageComments[0].pageId, '2001');
  assert.match(site.pageComments[0].body.value, /INV-4/);

  // Re-triggering with the exact same broken contract does not double-comment.
  const trigAgain = await app.onPageUpdated({ content: { id: '2001', title: 'Fulfillment Runbook', version: { message: 'Typo fix' } } });
  assert.equal(trigAgain.commented, false);
  assert.equal(site.pageComments.length, 1);

  // SHOP-42 receipt expired: assignee @mentioned in comment, moved back to In Progress, gate closed.
  assert.equal(trig.expiredIssues.length, 1);
  assert.equal(trig.expiredIssues[0].issueKey, 'SHOP-42');
  assert.equal(trig.expiredIssues[0].reopened, true);
  assert.equal(shop42.status, 'In Progress');
  assert.equal(shop42.comments.length, commentsBefore + 1);
  const latestComment = JSON.stringify(shop42.comments.at(-1));
  assert.match(latestComment, /"type":"mention"/);
  assert.match(latestComment, /dev-1/);
  assert.match(latestComment, /expired/);
  assert.equal((await app.gate({ issue: { id: shop42.id } })).result, false);

  // Fixing the runbook and publishing posts a clean confirmation comment on Confluence.
  site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook-fixed.md'));
  const trigFixed = await app.onPageUpdated({ content: { id: '2001', title: 'Fulfillment Runbook', version: { message: 'Remove bad exception' } } });
  assert.equal(trigFixed.commented, true);
  assert.equal(site.pageComments.length, 2);
  assert.match(site.pageComments[1].body.value, /(\d+)\/\1 invariants are now proven/);

  // If a Jira workflow forbids leaving Done, expiry still comments cleanly without crashing.
  await call('recheckIssue', { issueKey: 'SHOP-42' });
  const tests2 = await app.generatePropertyTests({ issueKey: 'SHOP-42', language: 'javascript' }, actionCtx);
  const ok2 = await app.submitProofReceipt({ issueKey: 'SHOP-42', results: runSuite(tests2.files, 'fixed'), commit: 'good456', agent: 'Claude Code' }, actionCtx);
  assert.equal(ok2.status, 'accepted');
  shop42.status = 'Done';
  shop42.statusCategory = 'done';
  site.allowReopen = false;
  try {
    site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook.md'));
    const trigNoReopen = await app.onPageUpdated({ content: { id: '2001', title: 'Fulfillment Runbook', version: { message: 'Re-add exception' } } });
    assert.equal(trigNoReopen.expiredIssues[0].reopened, false);
    assert.equal(shop42.status, 'Done');
    assert.match(JSON.stringify(shop42.comments.at(-1)), /Could not move this issue out of/);
  } finally {
    site.allowReopen = true;
    site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook-fixed.md'));
  }
});

test('Project dashboard aggregates checked specs, receipt scores, gate status and blockers', async () => {
  const res = await call('projectDashboard', {}, { extension: { type: 'jira:projectPage', project: { key: 'SHOP' } } });
  assert.equal(res.ok, true, res.error);
  const d = res.data;
  assert.equal(d.projectKey, 'SHOP');
  assert.equal(d.summary.specs, 1);
  assert.equal(d.summary.issues, 1);
  assert.ok(d.summary.blockers >= 1);
  assert.equal(d.specs[0].specTitle, 'Billing Policy v2');
  assert.equal(d.specs[0].issues[0].issueKey, 'SHOP-42');
  assert.ok(d.blockers.some((b) => b.blocksIssueKey === 'SHOP-42'));
});
