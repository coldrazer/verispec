import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSubmission, signReceipt, verifySignature, gateDecision } from '../src/core/receipt.js';

const contract = { contractHash: 'c'.repeat(64), verdict: 'verified', properties: ['INV-1', 'GUARD:ship'], suiteHashes: ['s'.repeat(64)] };
const good = { verispec: 1, contractHash: contract.contractHash, suiteHash: 's'.repeat(64), properties: [{ id: 'INV-1', status: 'pass', checks: 10 }, { id: 'GUARD:ship', status: 'pass', checks: 4 }] };
const KEY = 'test-key';

test('accepts a complete passing submission and signs it', () => {
  const r = signReceipt(evaluateSubmission({ contract, results: JSON.stringify(good), issueKey: 'SHOP-1', commit: 'abc' }), KEY);
  assert.equal(r.status, 'accepted');
  assert.equal(r.passed, 2);
  assert.ok(verifySignature(r, KEY));
  assert.equal(gateDecision({ contract, receipt: r, key: KEY }).allowed, true);
});

test('rejects failures, stale contracts and edited suites', () => {
  const failing = { ...good, properties: [{ id: 'INV-1', status: 'fail', checks: 3, failure: { message: 'boom' } }, good.properties[1]] };
  assert.equal(evaluateSubmission({ contract, results: failing }).status, 'rejected');
  assert.match(evaluateSubmission({ contract, results: { ...good, contractHash: 'x' } }).reasons.join(), /Regenerate/);
  assert.match(evaluateSubmission({ contract, results: { ...good, suiteHash: 'x' } }).reasons.join(), /suite hash/);
  assert.match(evaluateSubmission({ contract, results: 'not json' }).reasons.join(), /valid JSON/);
  assert.match(evaluateSubmission({ contract: { ...contract, verdict: 'violations' }, results: good }).reasons.join(), /not verified/);
});

test('tampering and spec changes close the gate', () => {
  const r = signReceipt(evaluateSubmission({ contract, results: good, issueKey: 'SHOP-1' }), KEY);
  const forged = { ...r, passed: 99 };
  assert.equal(verifySignature(forged, KEY), false);
  assert.equal(gateDecision({ contract, receipt: forged, key: KEY }).allowed, false);
  assert.equal(gateDecision({ contract, receipt: r, key: 'other' }).allowed, false);
  assert.match(gateDecision({ contract: { ...contract, contractHash: 'd'.repeat(64) }, receipt: r, key: KEY }).reason, /spec changed/);
  assert.equal(gateDecision({ contract, receipt: null, key: KEY }).allowed, false);
  assert.equal(gateDecision({ contract: null, receipt: r, key: KEY }).allowed, false);
});
