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
import { canonical, buildModel } from './ir.js';
import { evaluate } from './expr.js';

// Replay transition witness traces against the contract model as a consistency
// check before signing a receipt. Proves every claimed transition trace is a
// legal execution of the current spec (consistency proof, not execution proof).
export function verifyWitnesses(ir, witnesses) {
  if (!Array.isArray(witnesses)) return { ok: true, checked: 0, errors: [] };
  const { model, errors } = buildModel(ir);
  if (errors.length) return { ok: false, checked: 0, errors: ['Contract IR does not type-check.'] };
  const initVars = Object.fromEntries(model.vars.map((v) => [v.name, v.init]));
  const errs = [];
  const stepRule = (cfg, ev) => {
    const env = { state: cfg.state, vars: cfg.vars, once: (n) => cfg.visited.has(n) };
    const nextVars = { ...cfg.vars };
    for (const fx of ev.effectsAst) nextVars[fx.var] = evaluate(fx.ast, env);
    const nextVisited = new Set(cfg.visited);
    nextVisited.add(ev.to);
    return { state: ev.to, vars: nextVars, visited: nextVisited };
  };
  const enabledFor = (cfg, step) => {
    const env = { state: cfg.state, vars: cfg.vars, once: (n) => cfg.visited.has(n) };
    return model.events.filter((ev) =>
      ev.verb === step.verb && ev.roles.includes(step.role) && ev.from.includes(cfg.state)
      && (!ev.guardAst || evaluate(ev.guardAst, env)));
  };

  for (const w of witnesses.slice(0, 100)) {
    if (!w || typeof w.rule !== 'string' || !Array.isArray(w.trace) || !w.trace.length || w.trace.length > 100) {
      errs.push(`Malformed witness entry${w?.rule ? ` for ${w.rule}` : ''}.`);
      continue;
    }
    let configs = [{ state: model.initial, vars: { ...initVars }, visited: new Set([model.initial]) }];
    let matchedRule = false;
    for (let i = 0; i < w.trace.length; i++) {
      const step = w.trace[i];
      const isLast = i === w.trace.length - 1;
      const next = [];
      for (const cfg of configs) {
        const enabled = enabledFor(cfg, step);
        const candidates = isLast ? enabled.filter((ev) => ev.id === w.rule) : enabled;
        for (const ev of candidates) {
          if (isLast) matchedRule = true;
          next.push(stepRule(cfg, ev));
        }
      }
      configs = next.slice(0, 32);
      if (!configs.length) break;
    }
    if (!matchedRule) {
      errs.push(`Witness trace for rule ${w.rule} does not replay against the current model.`);
      continue;
    }
    const matchesEnd = configs.some((cfg) =>
      cfg.state === w.finalState
      && model.vars.every((v) => !(w.finalVars && v.name in w.finalVars) || cfg.vars[v.name] === w.finalVars[v.name]));
    if (!matchesEnd) {
      errs.push(`Witness for rule ${w.rule} ended in ${w.finalState}, which disagrees with the model.`);
    }
  }
  return { ok: errs.length === 0, checked: witnesses.length, errors: errs };
}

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
  let witnessesChecked = null;
  if (contract.ir && Array.isArray(r?.witnesses)) {
    const w = verifyWitnesses(contract.ir, r.witnesses);
    if (!w.ok) reasons.push(...w.errors.slice(0, 4));
    else if (w.checked === 0 && passed === properties.length && (contract.ir.events || []).length > 0) {
      reasons.push('Submission included no transition witness traces.');
    }
    witnessesChecked = w.ok ? w.checked : 0;
  }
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
    witnessesChecked,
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
