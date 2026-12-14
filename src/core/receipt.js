// Verification Receipts: signed attestations that an implementation passed the
// property tests generated from a model-checked spec.
//
// The server never trusts the agent's word alone: it re-derives the expected
// property list and suite hash from the contract stored on the Jira issue, and
// only signs an "accepted" receipt when every property passed against the exact
// current contract. The workflow validator re-verifies the HMAC and the contract
// hash at transition time, so editing the issue property by hand cannot forge a
// passing receipt, and changing the spec invalidates old receipts.

import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { canonical } from './ir.js';

export function parseResults(results) {
  if (results && typeof results === 'object') return results;
  try {
    const text = String(results || '').trim();
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    return JSON.parse(start >= 0 ? text.slice(start, end + 1) : text);
  } catch {
    return null;
  }
}

// contract: { contractHash, verdict, properties: [ids], suiteHashes: [hashes], stats }
export function evaluateSubmission({ contract, results, issueKey, commit, repository, agent, accountId }) {
  const reasons = [];
  const r = parseResults(results);
  if (!r) reasons.push('The results are not valid JSON. Submit the JSON printed by the generated test runner.');
  if (contract.verdict !== 'verified') reasons.push(`The spec itself is not verified (verdict: ${contract.verdict}). Fix the spec contradictions first.`);
  if (r) {
    if (r.contractHash !== contract.contractHash) reasons.push(`The tests were generated for contract ${String(r.contractHash).slice(0, 12)}, but the issue's current contract is ${contract.contractHash.slice(0, 12)}. Regenerate the tests.`);
    if (!contract.suiteHashes.includes(r.suiteHash)) reasons.push('The test suite hash does not match a suite generated for this contract. Regenerate the tests and do not edit them.');
  }
  const byId = new Map((r?.properties || []).map((p) => [p.id, p]));
  const properties = contract.properties.map((id) => {
    const p = byId.get(id);
    if (!p) { reasons.push(`Property ${id} is missing from the results.`); return { id, status: 'missing', checks: 0 }; }
    if (p.status !== 'pass') reasons.push(`Property ${id} failed${p.failure?.message ? `: ${p.failure.message}` : '.'}`);
    if (p.status === 'pass' && !(p.checks > 0)) reasons.push(`Property ${id} reports zero checks.`);
    return { id, status: p.status === 'pass' && p.checks > 0 ? 'pass' : p.status || 'fail', checks: p.checks || 0, failure: p.failure || null };
  });
  const passed = properties.filter((p) => p.status === 'pass').length;
  const receipt = {
    v: 1,
    receiptId: randomUUID(),
    status: reasons.length ? 'rejected' : 'accepted',
    issueKey,
    contractHash: contract.contractHash,
    suiteHash: r?.suiteHash || null,
    language: r?.language || null,
    specVerdict: contract.verdict,
    specStats: contract.stats || null,
    passed,
    total: properties.length,
    properties,
    coverage: r?.coverage || null,
    commit: commit || null,
    repository: repository || null,
    agent: agent || null,
    submittedBy: accountId || null,
    issuedAt: new Date().toISOString(),
    reasons,
  };
  return receipt;
}

const payloadOf = (receipt) => {
  const { signature, ...rest } = receipt;
  return canonical(rest);
};

export function signReceipt(receipt, key) {
  const value = createHmac('sha256', key).update(payloadOf(receipt)).digest('hex');
  return { ...receipt, signature: { alg: 'HMAC-SHA256', value } };
}

export function verifySignature(receipt, key) {
  if (!receipt?.signature?.value) return false;
  const want = createHmac('sha256', key).update(payloadOf(receipt)).digest();
  const got = Buffer.from(String(receipt.signature.value), 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

// Decide whether an issue may move to Done.
export function gateDecision({ contract, receipt, key }) {
  if (!contract) return { allowed: false, reason: 'VeriSpec: link a verified Confluence spec to this issue before moving it to Done.' };
  if (contract.verdict !== 'verified') return { allowed: false, reason: `VeriSpec: the linked spec has unresolved contradictions (${contract.verdict}). Fix the spec and recheck.` };
  if (!receipt) return { allowed: false, reason: 'VeriSpec: no Verification Receipt yet. The implementer must run the generated property tests and submit a receipt.' };
  if (!verifySignature(receipt, key)) return { allowed: false, reason: 'VeriSpec: the Verification Receipt signature is invalid.' };
  if (receipt.status !== 'accepted') return { allowed: false, reason: `VeriSpec: the latest receipt was rejected (${receipt.passed}/${receipt.total} properties passed).` };
  if (receipt.contractHash !== contract.contractHash) return { allowed: false, reason: 'VeriSpec: the spec changed after the receipt was issued. Re-run the property tests.' };
  return { allowed: true, reason: `VeriSpec: ${receipt.passed}/${receipt.total} properties proven.` };
}
