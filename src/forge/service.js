// VeriSpec operations shared by the Custom UI resolvers, the Rovo / MCP
// actions and the Jira workflow validator.

import { analyzeDocuments, analyzeIR } from '../core/pipeline.js';
import { compileDocuments } from '../core/cnl.js';
import { compactIR, buildModel } from '../core/ir.js';
import { propertyIds, suiteHashes, generatePropertyTests } from '../core/testgen.js';
import { evaluateSubmission, signReceipt, verifySignature, gateDecision } from '../core/receipt.js';
import { applySpecPatch, plainEnglishFinding } from '../core/patch.js';
import { textToAdf, mentionCommentAdf } from '../core/adf.js';
import { fetchSpecPages, fetchPage, findPageByTitle, createPage, updatePage, addFooterComment, extractMacroNodes, canReadPage, pageText, parsePageRef } from './confluence.js';
import { BILLING_POLICY_TITLE, RUNBOOK_TITLE, DEMO_BILLING_POLICY_MD, DEMO_RUNBOOK_BUGGY_MD, DEMO_RUNBOOK_FIXED_MD } from './demo-specs.js';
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

function detectDemoState(docs, stored) {
  const runbook = docs.find((d) => d.title === RUNBOOK_TITLE);
  if (runbook) {
    const txt = norm(pageText(runbook.adf));
    const variant = txt.includes('resolve a dispute') ? 'fixed' : 'buggy';
    return { runbookPageId: runbook.pageId, runbookUrl: runbook.url, variant };
  }
  return stored || null;
}

export async function analyzeSpec(accountId, { pageId, linkedPageIds = [], maxMs = 12000 }) {
  const id = parsePageRef(pageId);
  if (!id) throw new UserError('Give a Confluence page id or page link.');
  const { docs, skipped, discovered } = await asPerson(accountId,
    (mode) => fetchSpecPages(mode, id, linkedPageIds),
    () => canReadPage(accountId, id));
  const { ir, stats } = compileDocuments(docs);
  const [supplement, storedDemo] = await Promise.all([store.loadSupplement(id), store.loadDemoState(id)]);
  const merged = applySupplement(ir, supplement);
  const result = analyzeIR(merged, { stats, maxMs });
  const demo = detectDemoState(docs, storedDemo);
  const view = toView(result, { rootPageId: id, rootTitle: docs[0].title, rootUrl: docs[0].url, skipped, discovered, aiAssisted: (supplement?.elements || []).length, demo });
  await store.saveAnalysis(id, accountId, view).catch(() => {});
  if (merged.states.length || merged.events.length) {
    await store.markSpecPage(id).catch(() => {});
    for (const src of view.sources) {
      if (src.pageId !== id) await store.registerDependent(src.pageId, id).catch(() => {});
    }
  }
  return view;
}

export const cachedAnalysis = (pageId, accountId) => store.loadAnalysis(parsePageRef(pageId), accountId);

// ------------------------------------------------------------ demo seed ---

const wikiOriginOf = (url) => {
  const m = /^(https?:\/\/[^/]+\/wiki)/i.exec(String(url || ''));
  return m ? m[1] : '';
};

const fullUrl = (page, fallbackBase) => {
  if (page?.url && /^https?:\/\//i.test(page.url)) return page.url;
  const rel = page?.url || `/pages/${page?.pageId}`;
  return fallbackBase ? `${fallbackBase}${rel.startsWith('/') ? rel : `/${rel}`}` : rel;
};

// Seed the sample demo directly from the Confluence macro:
// creates/updates Fulfillment Runbook in the same space, then turns the
// current page into Billing Policy v2 (preserving the macro node on the page)
// and links to the Runbook so Teamwork Graph has a real link to discover.
export async function loadDemoSpecs(accountId, { pageId }) {
  const id = parsePageRef(pageId);
  if (!id) throw new UserError('Could not determine the current Confluence page.');
  const root = await fetchPage('user', id);
  if (!root.spaceId) throw new UserError('Could not determine the Confluence space for this page.');
  const base = wikiOriginOf(root.url);

  const existingRb = await findPageByTitle('user', root.spaceId, RUNBOOK_TITLE);
  if (existingRb && existingRb.pageId === id) {
    throw new UserError(`Insert the VeriSpec macro on a blank page, not on ${RUNBOOK_TITLE} itself.`);
  }
  const rbAdf = textToAdf(DEMO_RUNBOOK_BUGGY_MD);
  let runbook;
  if (existingRb) {
    const freshRb = await fetchPage('user', existingRb.pageId);
    runbook = await updatePage('user', {
      pageId: freshRb.pageId, title: RUNBOOK_TITLE, adf: rbAdf,
      versionNumber: freshRb.version, message: 'VeriSpec sample demo (buggy runbook)',
    });
  } else {
    runbook = await createPage('user', { spaceId: root.spaceId, title: RUNBOOK_TITLE, adf: rbAdf });
  }

  const runbookUrl = fullUrl(runbook, base);
  const policyMd = DEMO_BILLING_POLICY_MD.replace('FULFILLMENT_RUNBOOK_URL', runbookUrl);
  const policyAdf = textToAdf(policyMd);
  const macros = extractMacroNodes(root.adf);
  if (macros.length) policyAdf.content.push(...macros);

  const freshRoot = await fetchPage('user', id);
  await updatePage('user', {
    pageId: id, title: BILLING_POLICY_TITLE, adf: policyAdf,
    versionNumber: freshRoot.version, message: 'VeriSpec sample demo loaded',
  });

  const demo = { runbookPageId: runbook.pageId, runbookUrl, variant: 'buggy' };
  await store.saveDemoState(id, demo);
  return analyzeSpec(accountId, { pageId: id, linkedPageIds: [runbook.pageId] });
}

// Toggle Fulfillment Runbook between the buggy and fixed versions. Always
// reads the Runbook's current version first so repeated toggles never hit a
// Confluence version conflict.
export async function toggleDemoRunbook(accountId, { pageId, variant }) {
  const id = parsePageRef(pageId);
  if (!id) throw new UserError('Could not determine the current Confluence page.');
  let demo = await store.loadDemoState(id);
  let runbookId = demo?.runbookPageId || null;
  if (!runbookId) {
    const { docs } = await fetchSpecPages('user', id);
    const linked = docs.find((d) => d.title === RUNBOOK_TITLE);
    if (linked) runbookId = linked.pageId;
    else if (docs[0]?.spaceId) {
      const found = await findPageByTitle('user', docs[0].spaceId, RUNBOOK_TITLE);
      if (found) runbookId = found.pageId;
    }
  }
  if (!runbookId) throw new UserError(`${RUNBOOK_TITLE} was not found in this space. Load the sample demo first.`);

  const currentRb = await fetchPage('user', runbookId);
  const isFixedNow = norm(pageText(currentRb.adf)).includes('resolve a dispute');
  const nextVariant = variant === 'fixed' || variant === 'buggy' ? variant : (isFixedNow ? 'buggy' : 'fixed');
  const nextMd = nextVariant === 'fixed' ? DEMO_RUNBOOK_FIXED_MD : DEMO_RUNBOOK_BUGGY_MD;

  const updated = await updatePage('user', {
    pageId: currentRb.pageId,
    title: RUNBOOK_TITLE,
    adf: textToAdf(nextMd),
    versionNumber: currentRb.version,
    message: nextVariant === 'fixed' ? 'VeriSpec sample demo (fixed runbook)' : 'VeriSpec sample demo (buggy runbook)',
  });

  const nextDemo = { runbookPageId: currentRb.pageId, runbookUrl: updated.url || currentRb.url, variant: nextVariant };
  await store.saveDemoState(id, nextDemo);
  return analyzeSpec(accountId, { pageId: id, linkedPageIds: [currentRb.pageId] });
}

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
  await store.registerSpecIssue(view.rootPageId, { issueId: issue.id, issueKey: issue.key, projectKey: issue.projectKey }).catch(() => {});
  await store.upsertProjectIssue(issue.projectKey, {
    issueId: issue.id, issueKey: issue.key, summary: issue.summary || '',
    specPageId: view.rootPageId, specTitle: view.rootTitle, specUrl: view.rootUrl || null,
  }).catch(() => {});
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
  await store.recordProjectBlocker(projectKey, {
    key: created.key,
    summary: `Spec contradiction: ${finding.title}`,
    findingTitle: finding.title,
    specPageId: view.rootPageId,
    specTitle: view.rootTitle,
    specUrl: view.rootUrl || null,
    blocksIssueKey: blocksIssueKey || null,
    createdAt: new Date().toISOString(),
  }).catch(() => {});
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

// ------------------------------------ plain-English trace & verified fix ---

// Simulate a proposed minimal spec fix in memory and model-check it before the
// agent shows it to a user. Never modifies Confluence.
export async function verifyProposedFix(accountId, { page, findingId, patch }) {
  const id = parsePageRef(page);
  if (!id) throw new UserError('Give a Confluence page id or page link.');
  let parsedPatch;
  try { parsedPatch = typeof patch === 'string' ? JSON.parse(patch) : patch; } catch {
    throw new UserError('patch must be valid JSON.');
  }
  if (!parsedPatch || typeof parsedPatch !== 'object' || Array.isArray(parsedPatch)) {
    throw new UserError('patch must be a JSON object with removeRules, updateRules, addRules, etc.');
  }
  const before = await analyzeSpec(accountId, { pageId: id, maxMs: 15000 });
  const targetFinding = (findingId
    ? before.check.findings.find((f) => f.id === findingId || f.invariantId === findingId)
    : null) || before.check.findings.find((f) => f.severity === 'error') || before.check.findings[0] || null;
  const plainEnglish = plainEnglishFinding(before.entity, targetFinding);

  const { ir: patchedIr, changes, warnings } = applySpecPatch(before.ir, parsedPatch);
  const afterResult = analyzeIR(patchedIr, { maxMs: 15000 });
  const beforeErrTitles = new Set(before.check.findings.filter((f) => f.severity === 'error').map((f) => f.title));
  const afterErrors = afterResult.check.findings.filter((f) => f.severity === 'error');
  const newErrors = afterErrors.filter((f) => !beforeErrTitles.has(f.title)).map((f) => ({ title: f.title, message: f.message }));
  const targetResolved = targetFinding
    ? !afterResult.check.findings.some((f) =>
      (targetFinding.invariantId && f.invariantId === targetFinding.invariantId)
      || f.title === targetFinding.title)
    : afterResult.summary.verdict === 'verified';
  const verified = afterResult.summary.verdict === 'verified';

  return {
    spec: before.rootTitle,
    verified,
    targetResolved,
    plainEnglish,
    diff: changes,
    warnings,
    before: {
      verdict: before.summary.verdict,
      proven: `${before.summary.proven}/${before.summary.invariants}`,
      errors: before.summary.errors,
    },
    after: {
      verdict: afterResult.summary.verdict,
      proven: `${afterResult.summary.proven}/${afterResult.summary.invariants}`,
      errors: afterResult.summary.errors,
      checked: `${afterResult.check.stats.states} reachable configurations, ${afterResult.check.stats.transitions} transitions${afterResult.check.complete ? ', exhaustive' : ', bounded'}`,
      remainingFindings: afterResult.check.findings.slice(0, 10).map((f) => ({ id: f.id, severity: f.severity, title: f.title, message: f.message })),
    },
    newErrors,
    guidance: verified
      ? 'The proposed minimal fix verifies cleanly across every reachable state. Present the plain-English explanation and the exact Confluence edits from diff to the user.'
      : 'The proposed fix does NOT verify cleanly yet. Refine the patch to fix the remainingFindings and call verify_proposed_fix again before showing a fix to the user.',
  };
}

// ----------------------------------------- publish trigger & stale gates ---

function publishCommentText(view, updatedTitle) {
  const errs = view.check.findings.filter((f) => f.severity === 'error');
  const lines = [
    `VeriSpec re-checked **${view.rootTitle}** after **${updatedTitle}** was published and found **${errs.length} problem${errs.length === 1 ? '' : 's'}** (${view.summary.proven}/${view.summary.invariants} invariants proven).`,
  ];
  for (const f of errs.slice(0, 5)) {
    lines.push(`- **${f.title}**: ${f.message}`);
    if (f.trace?.steps?.length) {
      const path = [f.trace.start.state, ...f.trace.steps.map((s) => `${s.role} ${s.verb} → ${s.to}`)].join(' | ');
      lines.push(`  Shortest trace: ${path}`);
    }
  }
  lines.push(`Contract \`${view.contractHash.slice(0, 16)}\` · checked ${view.check.stats.states} reachable configurations, no LLM involved.`);
  return lines.join('\n');
}

// Triggered by avi:confluence:updated:page. Runs in app context (no user
// session): re-checks the edited page and any root spec pages that depend on
// it, comments on Confluence if rules break, and expires/reopens linked Jira
// issues whose Verification Receipts no longer match the updated contract.
export async function handleConfluencePageUpdated(event) {
  const updatedId = parsePageRef(event?.content?.id || event?.pageId);
  if (!updatedId) return { checked: [], commented: false, expiredIssues: [] };
  const versionMsg = String(event?.content?.version?.message || event?.version?.message || '');
  const isDemoSeed = versionMsg.startsWith('VeriSpec sample demo');

  const [dependents, knownSelf] = await Promise.all([
    store.loadDependents(updatedId),
    store.isKnownSpecPage(updatedId),
  ]);
  const rootIds = [...new Set([...dependents, ...(knownSelf ? [updatedId] : [])])];

  // If the page hasn't been seen before, check whether it looks like a spec page.
  let updatedTitle = event?.content?.title || `Page ${updatedId}`;
  if (!rootIds.length) {
    try {
      const page = await fetchPage('app', updatedId);
      updatedTitle = page.title || updatedTitle;
      const { ir } = compileDocuments([page]);
      if (ir.states.length || ir.events.length) {
        rootIds.push(updatedId);
        await store.markSpecPage(updatedId).catch(() => {});
      }
    } catch {
      return { checked: [], commented: false, expiredIssues: [] };
    }
  }
  if (!rootIds.length) return { checked: [], commented: false, expiredIssues: [] };

  const checked = [];
  let commented = false;
  const expiredIssues = [];

  for (const rootId of rootIds) {
    let docs, skipped, discovered;
    try {
      ({ docs, skipped, discovered } = await fetchSpecPages('app', rootId));
    } catch {
      continue;
    }
    const editedDoc = docs.find((d) => d.pageId === updatedId);
    if (editedDoc?.title) updatedTitle = editedDoc.title;

    const { ir, stats } = compileDocuments(docs);
    if (!ir.states.length && !ir.events.length) continue;
    const [supplement, storedDemo] = await Promise.all([store.loadSupplement(rootId), store.loadDemoState(rootId)]);
    const merged = applySupplement(ir, supplement);
    const result = analyzeIR(merged, { stats, maxMs: 12000 });
    const view = toView(result, {
      rootPageId: rootId, rootTitle: docs[0].title, rootUrl: docs[0].url,
      skipped, discovered, aiAssisted: (supplement?.elements || []).length,
      demo: detectDemoState(docs, storedDemo),
    });
    for (const src of view.sources) {
      if (src.pageId !== rootId) await store.registerDependent(src.pageId, rootId).catch(() => {});
    }
    checked.push({ rootPageId: rootId, rootTitle: view.rootTitle, verdict: view.summary.verdict, contractHash: view.contractHash });

    // 1. Re-check on publish: comment on the published Confluence page if broken.
    if (!isDemoSeed) {
      const markerKey = `${updatedId}:${rootId}`;
      const last = await store.loadPublishMarker(markerKey);
      if (view.summary.errors > 0 && last?.contractHash !== view.contractHash) {
        await addFooterComment('app', updatedId, textToAdf(publishCommentText(view, updatedTitle))).catch(() => {});
        await store.savePublishMarker(markerKey, { contractHash: view.contractHash, hadErrors: true, commentedAt: new Date().toISOString() }).catch(() => {});
        commented = true;
      } else if (view.summary.verdict === 'verified' && last?.hadErrors) {
        const okText = `VeriSpec re-checked **${view.rootTitle}** after **${updatedTitle}** was published: all ${view.summary.proven}/${view.summary.invariants} invariants are now proven across ${view.check.stats.states} reachable configurations.`;
        await addFooterComment('app', updatedId, textToAdf(okText)).catch(() => {});
        await store.savePublishMarker(markerKey, { contractHash: view.contractHash, hadErrors: false, commentedAt: new Date().toISOString() }).catch(() => {});
        commented = true;
      }
    }

    // 2. Expire receipts on linked Jira issues, notify assignee, best-effort reopen.
    const linkedIssues = await store.loadSpecIssues(rootId);
    for (const entry of linkedIssues) {
      const [prevContract, receipt] = await Promise.all([store.loadContract(entry.issueId), store.loadReceipt(entry.issueId)]);
      if (!prevContract || prevContract.contractHash === view.contractHash) continue;

      const nextContract = contractFromView(view, { issueKey: entry.issueKey, accountId: null });
      await store.saveContract(entry.issueId, nextContract);
      await store.saveContractView(entry.issueId, view).catch(() => {});
      await jira.setIssueProperty('app', entry.issueKey, 'verispec.contract', contractMirror(nextContract)).catch(() => {});

      const hadAccepted = receipt && receipt.status === 'accepted' && receipt.contractHash !== nextContract.contractHash;
      if (!hadAccepted) continue;

      let issue = null;
      try { issue = await jira.getIssue('app', entry.issueKey); } catch { /* ignore */ }
      let reopened = { transitioned: false, reason: 'Issue was not in Done.' };
      if (issue?.statusCategory === 'done') {
        reopened = await jira.reopenToInProgress('app', entry.issueKey);
      }

      const lines = [
        `The Confluence spec **${updatedTitle}** changed, so this issue's earlier Verification Receipt (\`${receipt.passed}/${receipt.total}\`, contract \`${receipt.contractHash.slice(0, 12)}\`) has expired.`,
        `- New contract: \`${nextContract.contractHash.slice(0, 16)}\` (verdict: **${nextContract.verdict}**, ${view.summary.proven}/${view.summary.invariants} invariants proven)`,
      ];
      if (reopened.transitioned) lines.push(`- Moved this issue back to **${reopened.to}** until a new Verification Receipt is submitted.`);
      else if (issue?.statusCategory === 'done') lines.push(`- Could not move this issue out of **${issue.status}** automatically (${reopened.reason}). Move it back manually and re-run verification.`);
      lines.push(nextContract.verdict === 'verified'
        ? '- Regenerate and re-run the VeriSpec property tests, then call `submit_proof_receipt` to re-open the Done gate.'
        : '- Fix the spec contradictions in Confluence first, then re-verify the implementation.');

      await jira.addComment('app', entry.issueKey, mentionCommentAdf(issue?.assignee, lines.join('\n'))).catch(() => {});
      expiredIssues.push({
        issueKey: entry.issueKey,
        previousContractHash: prevContract.contractHash,
        contractHash: nextContract.contractHash,
        notified: issue?.assignee?.displayName || null,
        reopened: reopened.transitioned,
        movedTo: reopened.to || null,
      });
    }
  }

  return { checked, commented, expiredIssues };
}

// --------------------------------------------------- project dashboard ---

// Jira projectPage view: every checked spec linked to this project, its live
// verdict, linked issues with receipt scores and gate status, and open blockers.
export async function projectDashboard(accountId, { projectKey }) {
  const key = String(projectKey || '').trim().toUpperCase();
  if (!key) throw new UserError('Could not determine the Jira project.');
  const [idx, signKey] = await Promise.all([store.loadProjectIndex(key), store.signingKey()]);

  const hydrated = await Promise.all((idx.issues || []).map(async (item) => {
    const [contract, receipt] = await Promise.all([store.loadContract(item.issueId), store.loadReceipt(item.issueId)]);
    if (!contract) return null;
    const gate = gateDecision({ contract, receipt, key: signKey });
    const stale = Boolean(receipt && receipt.contractHash !== contract.contractHash);
    const sigOk = Boolean(receipt && verifySignature(receipt, signKey));
    return {
      issueId: item.issueId,
      issueKey: item.issueKey,
      summary: item.summary || '',
      specPageId: contract.specPageId,
      specTitle: contract.specTitle,
      specUrl: contract.specUrl || item.specUrl || null,
      verdict: contract.verdict,
      invariants: contract.summary?.invariants ?? 0,
      proven: contract.summary?.proven ?? 0,
      errors: contract.summary?.errors ?? 0,
      contractHash: contract.contractHash,
      linkedAt: contract.linkedAt,
      gate,
      receipt: receipt ? {
        status: receipt.status,
        passed: receipt.passed,
        total: receipt.total,
        stale,
        signatureValid: sigOk,
        agent: receipt.agent || null,
        commit: receipt.commit || null,
        issuedAt: receipt.issuedAt,
      } : null,
    };
  }));

  const rows = hydrated.filter(Boolean);
  const bySpec = new Map();
  for (const row of rows) {
    if (!bySpec.has(row.specPageId)) {
      bySpec.set(row.specPageId, {
        specPageId: row.specPageId,
        specTitle: row.specTitle,
        specUrl: row.specUrl,
        verdict: row.verdict,
        invariants: row.invariants,
        proven: row.proven,
        errors: row.errors,
        contractHash: row.contractHash,
        issues: [],
        blockers: [],
      });
    }
    bySpec.get(row.specPageId).issues.push(row);
  }

  const blockers = idx.blockers || [];
  for (const b of blockers) {
    if (b.specPageId && bySpec.has(b.specPageId)) {
      bySpec.get(b.specPageId).blockers.push(b);
    }
  }

  const specs = [...bySpec.values()];
  return {
    projectKey: key,
    summary: {
      specs: specs.length,
      verifiedSpecs: specs.filter((s) => s.verdict === 'verified').length,
      brokenSpecs: specs.filter((s) => s.verdict !== 'verified').length,
      issues: rows.length,
      readyIssues: rows.filter((r) => r.gate.allowed).length,
      blockedIssues: rows.filter((r) => !r.gate.allowed).length,
      blockers: blockers.length,
    },
    specs,
    blockers,
  };
}

// ----------------------------------------------------------- the gate ---

export async function gateForIssue(issueId) {
  const [contract, receipt] = await Promise.all([store.loadContract(issueId), store.loadReceipt(issueId)]);
  if (!contract && process.env.VERISPEC_REQUIRE_CONTRACT !== 'true') return { allowed: true, reason: 'No VeriSpec contract on this issue.' };
  return gateDecision({ contract, receipt, key: await store.signingKey() });
}

export { analyzeDocuments };
