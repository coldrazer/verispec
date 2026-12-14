// VeriSpec operations shared by the Custom UI resolvers, the Rovo / MCP
// actions and the Jira workflow validator.

import { analyzeDocuments, analyzeIR } from '../core/pipeline.js';
import { compileDocuments } from '../core/cnl.js';
import { compactIR, buildModel } from '../core/ir.js';
import { propertyIds, suiteHashes, generatePropertyTests } from '../core/testgen.js';
import { evaluateSubmission, signReceipt, verifySignature, gateDecision } from '../core/receipt.js';
import { textToAdf } from '../core/adf.js';
import { fetchSpecPages, fetchPage, canReadPage, pageText, parsePageRef } from './confluence.js';
import * as jira from './jira.js';
import * as store from './storage.js';
import { isAuthError } from './http.js';

export class UserError extends Error {}

// ---------------------------------------------------------------- access ---

// Run fn as the person; if there is no user context or consent (some external
// MCP clients), check their permission explicitly and run as the app.
export async function asPerson(accountId, fn, permissionCheck) {
  try {
    return await fn('user');
  } catch (e) {
    if (!isAuthError(e)) throw e;
    if (!accountId || !(await permissionCheck())) {
      throw new UserError('VeriSpec could not confirm that you have access to this item. Open it in Jira or Confluence, or ask a site admin to allow the app for your account.');
    }
    return fn('app');
  }
}

export async function resolveIssue(accountId, issueKey, permissions = ['BROWSE_PROJECTS']) {
  if (!issueKey) throw new UserError('Give a Jira issue key, for example SHOP-42.');
  let issueId = null;
  return asPerson(accountId, async (mode) => {
    const issue = await jira.getIssue(mode, issueKey);
    issueId = issue.id;
    return { ...issue, mode };
  }, async () => {
    const issue = await jira.getIssue('app', issueKey).catch(() => null);
    issueId = issue?.id;
    return issueId ? jira.hasIssuePermissions(accountId, issueId, permissions) : false;
  });
}

// ------------------------------------------------------------- analysis ---

const trimCite = (c, n = 220) => c && { ...c, quote: c.quote && c.quote.length > n ? `${c.quote.slice(0, n)}…` : c.quote };

// What the Custom UI needs: graph, findings with traces, invariants, sources.
export function toView(result, extra = {}) {
  const { ir, check, summary } = result;
  return {
    v: 1,
    contractHash: result.contractHash,
    summary,
    stats: result.stats,
    checkedAt: result.checkedAt,
    entity: ir.entity,
    sources: (ir.sources || []).map(({ pageId, title, url, version }) => ({ pageId, title, url, version })),
    ir: compactIR(ir),
    unparsed: (ir.unparsed || []).map((u) => ({ text: u.text.slice(0, 300), reason: u.reason, cite: trimCite(u.cite) })),
    check: {
      complete: check.complete,
      stats: check.stats,
      invariants: check.invariants,
      findings: check.findings,
      graph: check.graph,
      deadlockStates: check.deadlockStates,
      unreachableStates: check.unreachableStates,
    },
    ...extra,
  };
}

// Merge Rovo-proposed elements (already validated) into a compiled IR.
function applySupplement(ir, supplement) {
  if (!supplement?.elements) return ir;
  const out = { ...ir, events: [...ir.events], invariants: [...ir.invariants], vars: [...ir.vars] };
  const covered = new Set();
  for (const el of supplement.elements) {
    const cite = { ...el.cite, origin: 'rovo' };
    if (el.type === 'var' && !out.vars.some((v) => v.name === el.value.name)) out.vars.push({ ...el.value, cite });
    if (el.type === 'event' && !out.events.some((e) => e.id === el.value.id)) out.events.push({ ...el.value, cite });
    if (el.type === 'invariant' && !out.invariants.some((i) => i.id === el.value.id)) out.invariants.push({ ...el.value, cite });
    covered.add(norm(el.cite.quote));
  }
  out.unparsed = (ir.unparsed || []).filter((u) => ![...covered].some((q) => q && norm(u.text).includes(q)));
  return out;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

export async function analyzeSpec(accountId, { pageId, linkedPageIds = [], maxMs = 12000 }) {
  const id = parsePageRef(pageId);
  if (!id) throw new UserError('Give a Confluence page id or page link.');
  const { docs, skipped, discovered } = await asPerson(accountId,
    (mode) => fetchSpecPages(mode, id, linkedPageIds),
    () => canReadPage(accountId, id));
  const { ir, stats } = compileDocuments(docs);
  const supplement = await store.loadSupplement(id);
  const merged = applySupplement(ir, supplement);
  const result = analyzeIR(merged, { stats, maxMs });
  const view = toView(result, { rootPageId: id, rootTitle: docs[0].title, rootUrl: docs[0].url, skipped, discovered, aiAssisted: (supplement?.elements || []).length });
  await store.saveAnalysis(id, accountId, view).catch(() => {});
  return view;
}

export const cachedAnalysis = (pageId, accountId) => store.loadAnalysis(parsePageRef(pageId), accountId);

// ------------------------------------------------------------- contract ---

export function contractFromView(view, { issueKey, accountId }) {
  return {
    v: 1,
    issueKey,
    specPageId: view.rootPageId,
    specTitle: view.rootTitle,
    specUrl: view.rootUrl,
    sources: view.sources,
    contractHash: view.contractHash,
    verdict: view.summary.verdict,
    summary: view.summary,
    stats: view.check.stats,
    ir: view.ir,
    properties: propertyIds(view.ir),
    suiteHashes: suiteHashes(view.ir, issueKey),
    linkedAt: new Date().toISOString(),
    linkedBy: accountId || null,
  };
}

const contractMirror = (c) => ({
  contractHash: c.contractHash, verdict: c.verdict, specPageId: c.specPageId, specTitle: c.specTitle,
  invariants: c.summary.invariants, proven: c.summary.proven, properties: c.properties.length, linkedAt: c.linkedAt,
});

export async function attachContract(accountId, { issueKey, view }) {
  const issue = await resolveIssue(accountId, issueKey, ['BROWSE_PROJECTS', 'EDIT_ISSUES']);
  const previous = await store.loadContract(issue.id);
  const contract = contractFromView(view, { issueKey: issue.key, accountId });
  await store.saveContract(issue.id, contract);
  await store.saveContractView(issue.id, view).catch(() => {});
  await jira.setIssueProperty(issue.mode, issue.key, 'verispec.contract', contractMirror(contract)).catch(() => {});
  if (!previous || previous.contractHash !== contract.contractHash) {
    const lines = [
      `VeriSpec contract ${previous ? 'updated' : 'attached'} from [${view.rootTitle}](${view.rootUrl || ''}).`,
      `- Verdict: **${contract.verdict}** (${view.summary.proven}/${view.summary.invariants} invariants proven, ${view.check.stats.states} reachable configurations checked)`,
      `- Contract: \`${contract.contractHash.slice(0, 16)}\``,
      `- ${contract.properties.length} properties must pass before this issue can move to Done.`,
    ];
    if (previous) lines.push('- The spec changed, so earlier Verification Receipts no longer count.');
    await jira.addComment(issue.mode, issue.key, textToAdf(lines.join('\n'))).catch(() => {});
    if (view.rootUrl) await jira.addRemoteLink(issue.mode, issue.key, view.rootUrl, `Spec: ${view.rootTitle}`).catch(() => {});
  }
  return { issue, contract };
}

export async function linkSpecToIssue(accountId, { issueKey, pageRef, linkedPageIds = [] }) {
  const view = await analyzeSpec(accountId, { pageId: pageRef, linkedPageIds });
  const { contract } = await attachContract(accountId, { issueKey, view });
  return { view, contract };
}

export async function recheckIssue(accountId, { issueKey }) {
  const issue = await resolveIssue(accountId, issueKey);
  const contract = await store.loadContract(issue.id);
  if (!contract) throw new UserError(`${issue.key} has no VeriSpec contract yet. Link a Confluence spec first.`);
  const linked = (contract.sources || []).map((s) => s.pageId).filter((id) => id !== contract.specPageId);
  return linkSpecToIssue(accountId, { issueKey: issue.key, pageRef: contract.specPageId, linkedPageIds: linked });
}

// ---------------------------------------------------------- issue state ---

export async function contractViewFor(accountId, { issueKey }) {
  const issue = await resolveIssue(accountId, issueKey);
  return store.loadContractView(issue.id);
}

export async function issueState(accountId, { issueKey }) {
  const issue = await resolveIssue(accountId, issueKey);
  const [contract, receipt, history, key] = await Promise.all([
    store.loadContract(issue.id), store.loadReceipt(issue.id), store.loadReceiptHistory(issue.id), store.signingKey(),
  ]);
  const gate = gateDecision({ contract, receipt, key });
  return {
    issue: { key: issue.key, summary: issue.summary, status: issue.status },
    contract: contract && { ...contract, suiteHashes: undefined },
    receipt: receipt && { ...receipt, signatureValid: verifySignature(receipt, key), stale: contract ? receipt.contractHash !== contract.contractHash : true },
    history,
    gate,
  };
}

// ------------------------------------------------------ agent contract ---

const citeText = (c) => c ? `${c.pageTitle || 'page'} ¶${c.block ?? '?'}: "${c.quote}"${c.origin === 'rovo' ? ' (formalized by Rovo, verbatim quote checked)' : ''}` : null;

export async function formalContract(accountId, { issueKey }) {
  const issue = await resolveIssue(accountId, issueKey);
  const c = await store.loadContract(issue.id);
  if (!c) throw new UserError(`${issue.key} has no VeriSpec contract. Ask someone to link its Confluence spec in the VeriSpec panel on the issue.`);
  const ir = c.ir;
  return {
    issueKey: issue.key,
    summary: issue.summary,
    contractHash: c.contractHash,
    specVerdict: c.verdict,
    spec: { title: c.specTitle, url: c.specUrl, sources: c.sources.map((s) => `${s.title} (v${s.version ?? '?'}) ${s.url || ''}`.trim()) },
    entity: ir.entity,
    states: ir.states.map((s) => s.name),
    initial: ir.initial,
    finalStates: ir.finals.map((s) => s.name),
    roles: ir.roles.map((r) => r.name),
    variables: ir.vars.map(({ name, type, min, max, init }) => ({ name, type, min, max, init })),
    transitions: ir.events.map((e) => ({
      id: e.id, command: e.verb, from: e.from, to: e.to, allowedRoles: e.roles, guard: e.guard || null,
      effects: e.effects.map((x) => `${x.var} := ${x.expr}`), source: citeText(e.cite),
    })),
    invariants: ir.invariants.map((i) => ({ id: i.id, kind: i.kind, text: i.text, expr: i.expr || null, source: citeText(i.cite) })),
    properties: c.properties,
    rules: [
      'Any command not listed for a (state, role) pair must be rejected and must not change state.',
      'Accepted commands must move to exactly the listed target state and apply exactly the listed effects.',
      'Every invariant must hold in every reachable state.',
    ],
    next: 'Call generate_property_tests for this issue, implement the adapter, run the tests, then call submit_proof_receipt with the JSON the runner prints.',
  };
}

export async function propertyTests(accountId, { issueKey, language }) {
  const issue = await resolveIssue(accountId, issueKey);
  const c = await store.loadContract(issue.id);
  if (!c) throw new UserError(`${issue.key} has no VeriSpec contract yet.`);
  const t = generatePropertyTests(c.ir, { language: language || 'javascript', issueKey: issue.key });
  return {
    issueKey: issue.key,
    contractHash: t.contractHash,
    suiteHash: t.suiteHash,
    language: t.language,
    properties: t.properties,
    files: [
      { path: t.filename, content: t.content, note: 'Generated. Do not edit: the suite hash is checked when you submit.' },
      { path: t.adapterFilename, content: t.adapterTemplate, note: 'Fill this in to drive your real implementation.' },
    ],
    run: t.run,
    submit: `Then call submit_proof_receipt with issueKey ${issue.key} and the full contents of verispec-results.json as results.`,
  };
}

export async function submitReceipt(accountId, { issueKey, results, commit, repository, agent }) {
  const issue = await resolveIssue(accountId, issueKey, ['BROWSE_PROJECTS', 'ADD_COMMENTS']);
  const contract = await store.loadContract(issue.id);
  if (!contract) throw new UserError(`${issue.key} has no VeriSpec contract yet.`);
  const key = await store.signingKey();
  const receipt = signReceipt(evaluateSubmission({ contract, results, issueKey: issue.key, commit, repository, agent, accountId }), key);
  await store.saveReceipt(issue.id, receipt);
  const mirror = { receiptId: receipt.receiptId, status: receipt.status, passed: receipt.passed, total: receipt.total, contractHash: receipt.contractHash, commit: receipt.commit, issuedAt: receipt.issuedAt, signature: receipt.signature };
  await jira.setIssueProperty(issue.mode, issue.key, 'verispec.receipt', mirror).catch(() => {});
  const ok = receipt.status === 'accepted';
  const lines = [
    ok ? `VeriSpec Verification Receipt: **${receipt.passed}/${receipt.total} properties proven** against contract \`${receipt.contractHash.slice(0, 16)}\`.`
      : `VeriSpec rejected a Verification Receipt: ${receipt.passed}/${receipt.total} properties passed.`,
    `- Receipt \`${receipt.receiptId}\`, signed ${receipt.signature.alg}`,
  ];
  if (receipt.commit) lines.push(`- Commit \`${String(receipt.commit).slice(0, 40)}\`${receipt.repository ? ` in ${String(receipt.repository).slice(0, 120)}` : ''}`);
  if (receipt.agent) lines.push(`- Submitted by agent: ${String(receipt.agent).slice(0, 80)}`);
  if (receipt.coverage) lines.push(`- Coverage: ${receipt.coverage.configurations} spec configurations, ${receipt.coverage.commandsTried} commands, ${receipt.coverage.randomWalks} random walks`);
  for (const r of receipt.reasons.slice(0, 8)) lines.push(`- ${r}`);
  await jira.addComment(issue.mode, issue.key, textToAdf(lines.join('\n'))).catch(() => {});
  const gate = gateDecision({ contract, receipt, key });
  return {
    issueKey: issue.key, status: receipt.status, passed: receipt.passed, total: receipt.total,
    receiptId: receipt.receiptId, reasons: receipt.reasons,
    failing: receipt.properties.filter((p) => p.status !== 'pass').map((p) => ({ id: p.id, failure: p.failure })),
    doneGate: gate.allowed ? 'open' : 'closed', gateMessage: gate.reason,
  };
}

// ------------------------------------------------------------ blockers ---

export function blockerText(view, finding) {
  const steps = finding.trace?.steps || [];
  const lines = [
    `VeriSpec found a contradiction in the spec [${view.rootTitle}](${view.rootUrl || ''}).`,
    '',
    `**${finding.title}**`,
    '',
    finding.message,
  ];
  if (finding.trace) {
    lines.push('', `## Counterexample (${steps.length} step${steps.length === 1 ? '' : 's'}, shortest possible)`);
    lines.push(`- Start: ${finding.trace.start.state}`);
    steps.forEach((s, i) => lines.push(`- Step ${i + 1}: ${s.role} can ${s.verb}: ${s.from} → ${s.to}${s.cite ? ` (${s.cite.pageTitle} ¶${s.cite.block}: “${s.cite.quote}”)` : ''}`));
  }
  if (finding.cites?.length) {
    lines.push('', '## Conflicting paragraphs');
    for (const c of finding.cites) lines.push(`- [${c.pageTitle} ¶${c.block}](${c.url || ''}): “${c.quote}”`);
  }
  lines.push('', `Contract \`${view.contractHash.slice(0, 16)}\` · checked ${view.check.stats.states} reachable configurations, no LLM involved in checking.`);
  return lines.join('\n');
}

export async function fileBlocker(accountId, { pageId, findingId, projectKey, blocksIssueKey }) {
  const view = await cachedAnalysis(pageId, accountId);
  if (!view) throw new UserError('Run the check again before filing a blocker.');
  const finding = view.check.findings.find((f) => f.id === findingId);
  if (!finding) throw new UserError('That finding is no longer in the latest check. Run the check again.');
  if (!/^[A-Z][A-Z0-9_]+$/.test(String(projectKey || ''))) throw new UserError('Pick a Jira project.');
  const created = await jira.createIssue('user', {
    projectKey,
    summary: `Spec contradiction: ${finding.title}`,
    description: textToAdf(blockerText(view, finding)),
    labels: ['verispec', 'spec-contradiction'],
    priorityName: finding.severity === 'error' ? 'High' : undefined,
  });
  if (view.rootUrl) await jira.addRemoteLink('user', created.key, view.rootUrl, `Spec: ${view.rootTitle}`).catch(() => {});
  let linked = null;
  if (blocksIssueKey) {
    linked = await jira.addBlocksLink('user', created.key, blocksIssueKey).then(() => blocksIssueKey).catch((e) => `not linked (${e.message})`);
  }
  return { key: created.key, id: created.id, linked };
}

// ------------------------------------------------- Rovo-formalized model ---

// The Rovo agent proposes formal elements for prose the compiler could not
// read. Each element must quote the page verbatim; the IR is then type-checked
// and model-checked deterministically like everything else.
export async function proposeFormalModel(accountId, { pageId, model }) {
  const id = parsePageRef(pageId);
  if (!id) throw new UserError('Give the Confluence page id of the spec.');
  let proposal;
  try { proposal = typeof model === 'string' ? JSON.parse(model) : model; } catch { throw new UserError('model must be JSON.'); }
  const elements = Array.isArray(proposal) ? proposal : proposal?.elements;
  if (!Array.isArray(elements) || !elements.length) throw new UserError('model must be a JSON list of elements.');
  const view = await analyzeSpec(accountId, { pageId: id });
  const docs = await asPerson(accountId,
    (mode) => Promise.all(view.sources.map((s) => fetchPage(mode, s.pageId))),
    () => canReadPage(accountId, id));
  const texts = docs.map((d) => ({ d, text: norm(pageText(d.adf)) }));
  const accepted = [];
  const rejected = [];
  for (const raw of elements.slice(0, 40)) {
    const quote = norm(raw?.sourceQuote);
    const where = quote.length >= 12 ? texts.find((t) => t.text.includes(quote)) : null;
    if (!where) { rejected.push({ element: raw?.value?.id || raw?.value?.name || raw?.type, reason: 'sourceQuote is missing, shorter than 12 characters, or not found verbatim in the spec pages.' }); continue; }
    if (!['event', 'invariant', 'var'].includes(raw.type) || !raw.value || typeof raw.value !== 'object') { rejected.push({ element: raw?.type, reason: 'type must be event, invariant or var, with a value object.' }); continue; }
    const value = sanitizeElement(raw.type, raw.value);
    accepted.push({ type: raw.type, value, cite: { pageId: where.d.pageId, pageTitle: where.d.title, url: where.d.url, block: null, quote: raw.sourceQuote.slice(0, 300) } });
  }
  // Type-check the merged model before saving anything.
  const trial = applySupplement(view.ir && { ...view.ir, unparsed: view.unparsed }, { elements: accepted });
  const { errors } = buildModel(trial);
  if (errors.length) {
    return { saved: false, accepted: accepted.length, rejected, typeErrors: errors.map((e) => e.message), hint: 'Fix the type errors (unknown states, roles or variables, or bad expressions) and propose again.' };
  }
  const existing = (await store.loadSupplement(id))?.elements || [];
  const keyOf = (e) => `${e.type}:${e.value.id || e.value.name}`;
  const merged = [...existing.filter((e) => !accepted.some((a) => keyOf(a) === keyOf(e))), ...accepted];
  await store.saveSupplement(id, { elements: merged, updatedAt: new Date().toISOString(), by: accountId || null });
  const fresh = await analyzeSpec(accountId, { pageId: id, linkedPageIds: view.sources.map((s) => s.pageId).filter((p) => p !== id), maxMs: 30000 });
  return { saved: true, accepted: accepted.length, rejected, ...agentSummary(fresh) };
}

function sanitizeElement(type, v) {
  const str = (x) => (x == null ? null : String(x).slice(0, 200));
  const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]).map((s) => String(s).slice(0, 80));
  if (type === 'var') return { name: str(v.name), type: v.type === 'int' ? 'int' : 'bool', min: v.min ?? undefined, max: v.max ?? undefined, init: v.init ?? (v.type === 'int' ? 0 : false) };
  if (type === 'event') return { id: str(v.id || v.verb)?.replace(/\W+/g, '_'), verb: str(v.verb), from: arr(v.from), to: str(v.to), roles: arr(v.roles), guard: str(v.guard), effects: (Array.isArray(v.effects) ? v.effects : []).map((e) => ({ var: str(e.var), expr: str(e.expr) })) };
  return { id: str(v.id), kind: ['always', 'never_after', 'only_roles'].includes(v.kind) ? v.kind : 'always', text: str(v.text) || str(v.id), expr: str(v.expr) || undefined, after: str(v.after) || undefined, state: str(v.state) || undefined, verb: str(v.verb) || undefined, roles: v.roles ? arr(v.roles) : undefined };
}

// A compact description of a check for agents and MCP clients.
export function agentSummary(view) {
  return {
    spec: view.rootTitle,
    pages: view.sources.map((s) => s.title),
    verdict: view.summary.verdict,
    contractHash: view.contractHash,
    checked: `${view.check.stats.states} reachable configurations, ${view.check.stats.transitions} transitions${view.check.complete ? ', exhaustive' : ', bounded'}`,
    invariants: view.check.invariants.map((i) => ({ id: i.id, status: i.status, text: i.text })),
    findings: view.check.findings.slice(0, 15).map((f) => ({
      id: f.id, severity: f.severity, title: f.title, message: f.message,
      trace: f.trace ? [f.trace.start.state, ...f.trace.steps.map((s) => `${s.role} ${s.verb} → ${s.to}`)].join(' | ') : null,
      sources: (f.cites || []).map(citeText),
    })),
    notFormalized: view.unparsed.map((u) => ({ text: u.text, reason: u.reason, page: u.cite?.pageTitle })),
  };
}

export async function checkSpecForAgent(accountId, { page }) {
  return agentSummary(await analyzeSpec(accountId, { pageId: page, maxMs: 30000 }));
}

// ----------------------------------------------------------- the gate ---

export async function gateForIssue(issueId) {
  const [contract, receipt] = await Promise.all([store.loadContract(issueId), store.loadReceipt(issueId)]);
  if (!contract && process.env.VERISPEC_REQUIRE_CONTRACT !== 'true') return { allowed: true, reason: 'No VeriSpec contract on this issue.' };
  return gateDecision({ contract, receipt, key: await store.signingKey() });
}

export { analyzeDocuments };
