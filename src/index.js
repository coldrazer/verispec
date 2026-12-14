// Forge entry points: Custom UI resolver, Rovo / MCP actions, Done gate.

import ResolverModule from '@forge/resolver';
import * as svc from './forge/service.js';
import * as jira from './forge/jira.js';
import { parsePageRef } from './forge/confluence.js';

const errorText = (e) => (e instanceof svc.UserError ? e.message : `VeriSpec hit an error: ${e?.message || e}`);

// ------------------------------------------------------------ resolver ---

const Resolver = ResolverModule.default || ResolverModule; // CJS interop outside the Forge bundler
const resolver = new Resolver();
const define = (name, fn) => resolver.define(name, async (req) => {
  try {
    return { ok: true, data: await fn(req.payload || {}, req.context || {}) };
  } catch (e) {
    console.error(`[verispec] ${name}`, e);
    return { ok: false, error: errorText(e) };
  }
});

const pageOf = (p, ctx) => parsePageRef(p.pageId) || ctx.extension?.content?.id;
const issueOf = (p, ctx) => p.issueKey || ctx.extension?.issue?.key;

define('analyzePage', (p, ctx) => svc.analyzeSpec(ctx.accountId, { pageId: pageOf(p, ctx), linkedPageIds: p.linkedPageIds || [] }));
define('cachedAnalysis', (p, ctx) => svc.cachedAnalysis(pageOf(p, ctx), ctx.accountId));
define('loadDemoSpecs', (p, ctx) => svc.loadDemoSpecs(ctx.accountId, { pageId: pageOf(p, ctx) }));
define('toggleDemoRunbook', (p, ctx) => svc.toggleDemoRunbook(ctx.accountId, { pageId: pageOf(p, ctx), variant: p.variant }));
define('listProjects', (p) => jira.listProjects('user', p.query || ''));
define('fileBlocker', (p, ctx) => svc.fileBlocker(ctx.accountId, { ...p, pageId: pageOf(p, ctx) }));
define('attachToIssue', async (p, ctx) => {
  const view = await svc.cachedAnalysis(pageOf(p, ctx), ctx.accountId);
  if (!view) throw new svc.UserError('Run the check first.');
  const { issue, contract } = await svc.attachContract(ctx.accountId, { issueKey: p.issueKey, view });
  return { issueKey: issue.key, contractHash: contract.contractHash, verdict: contract.verdict };
});
define('issueState', (p, ctx) => svc.issueState(ctx.accountId, { issueKey: issueOf(p, ctx) }));
define('linkSpec', (p, ctx) => svc.linkSpecToIssue(ctx.accountId, { issueKey: issueOf(p, ctx), pageRef: p.pageRef, linkedPageIds: p.linkedPageIds || [] }).then(({ contract }) => ({ contractHash: contract.contractHash, verdict: contract.verdict })));
define('recheckIssue', (p, ctx) => svc.recheckIssue(ctx.accountId, { issueKey: issueOf(p, ctx) }).then(({ contract }) => ({ contractHash: contract.contractHash, verdict: contract.verdict })));
define('contractView', (p, ctx) => svc.contractViewFor(ctx.accountId, { issueKey: issueOf(p, ctx) }));
define('propertyTests', (p, ctx) => svc.propertyTests(ctx.accountId, { issueKey: issueOf(p, ctx), language: p.language }));
define('projectDashboard', (p, ctx) => svc.projectDashboard(ctx.accountId, { projectKey: p.projectKey || ctx.extension?.project?.key }));

export const handler = resolver.getDefinitions();

// ------------------------------------------------------------- actions ---

// Rovo and MCP clients get plain JSON. Errors come back as text the agent can
// read and act on instead of failing the tool call.
const accountOf = (payload, context) => context?.principal?.accountId || payload?.context?.accountId || payload?.accountId || null;
const action = (fn) => async (payload, context) => {
  try {
    return await fn(payload || {}, accountOf(payload, context));
  } catch (e) {
    console.error('[verispec] action', e);
    return { error: errorText(e) };
  }
};

export const getFormalContract = action((p, who) => svc.formalContract(who, { issueKey: p.issueKey || p.context?.jira?.issueKey }));
export const generatePropertyTests = action((p, who) => svc.propertyTests(who, { issueKey: p.issueKey || p.context?.jira?.issueKey, language: p.language }));
export const submitProofReceipt = action((p, who) => svc.submitReceipt(who, {
  issueKey: p.issueKey || p.context?.jira?.issueKey, results: p.results, commit: p.commit, repository: p.repository, agent: p.agent,
}));
export const checkConfluenceSpec = action((p, who) => svc.checkSpecForAgent(who, { page: p.page || p.pageId || p.context?.confluence?.contentId }));
export const proposeFormalModel = action((p, who) => svc.proposeFormalModel(who, { pageId: p.pageId || p.context?.confluence?.contentId, model: p.model }));
export const verifyProposedFix = action((p, who) => svc.verifyProposedFix(who, { page: p.page || p.pageId || p.context?.confluence?.contentId, findingId: p.findingId, patch: p.patch }));

// --------------------------------------------------- publish trigger ---

// Triggered by avi:confluence:updated:page. Re-checks edited specs, comments
// on Confluence when rules break, and expires/reopens linked Jira issues.
export async function onPageUpdated(event) {
  try {
    return await svc.handleConfluencePageUpdated(event);
  } catch (e) {
    console.error('[verispec] onPageUpdated', e);
    return { error: e?.message || String(e) };
  }
}

// --------------------------------------------------------- Done gate ---

// jira:workflowValidator. Runs on every transition it is attached to (attach
// it to the transition into Done). Reads only app storage, so it stays fast.
export async function gate(event) {
  try {
    const issueId = event?.issue?.id;
    if (!issueId) return { result: true };
    const d = await svc.gateForIssue(String(issueId));
    return d.allowed ? { result: true } : { result: false, errorMessage: d.reason };
  } catch (e) {
    console.error('[verispec] gate', e);
    return { result: false, errorMessage: 'VeriSpec could not check the Verification Receipt. Try again, or ask an admin to look at the app logs.' };
  }
}
