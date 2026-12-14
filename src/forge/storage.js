// App-owned storage. The Forge Key-Value Store is only readable by this app,
// so the contract and receipt the Done gate trusts live here, keyed by the
// Jira issue id. Issue properties carry a read-only mirror for JQL and humans.

import { kvs } from '@forge/kvs';
import { randomBytes } from 'node:crypto';

const SECRET_KEY = 'verispec-signing-key';

// HMAC key for Verification Receipts. Prefer an encrypted Forge variable
// (forge variables set --encrypt VERISPEC_SIGNING_KEY ...); otherwise generate
// one per installation and keep it as a KVS secret.
export async function signingKey() {
  const env = process.env.VERISPEC_SIGNING_KEY;
  if (env && env.length >= 32) return env;
  const existing = await kvs.getSecret(SECRET_KEY);
  if (existing) return existing;
  await kvs.setSecret(SECRET_KEY, randomBytes(32).toString('hex'));
  return kvs.getSecret(SECRET_KEY);
}

const safe = (id) => String(id).replace(/[^a-zA-Z0-9:._-]/g, '_');

// Analyses are cached per person, because they quote linked pages that
// another viewer of the same page may not be allowed to read.
export const loadAnalysis = (pageId, accountId) => kvs.get(`analysis:${safe(pageId)}:${safe(accountId || 'anon')}`);
export const saveAnalysis = (pageId, accountId, value) => kvs.set(`analysis:${safe(pageId)}:${safe(accountId || 'anon')}`, value);

// The checked view attached to an issue, shown to anyone who can see the issue.
export const loadContractView = (issueId) => kvs.get(`contractview:${safe(issueId)}`);
export const saveContractView = (issueId, value) => kvs.set(`contractview:${safe(issueId)}`, value);

export const loadContract = (issueId) => kvs.get(`contract:${safe(issueId)}`);
export const saveContract = (issueId, value) => kvs.set(`contract:${safe(issueId)}`, value);

export const loadReceipt = (issueId) => kvs.get(`receipt:${safe(issueId)}`);

export async function saveReceipt(issueId, receipt) {
  await kvs.set(`receipt:${safe(issueId)}`, receipt);
  const key = `receipts:${safe(issueId)}`;
  const history = (await kvs.get(key)) || [];
  history.unshift({
    receiptId: receipt.receiptId, status: receipt.status, passed: receipt.passed, total: receipt.total,
    commit: receipt.commit, agent: receipt.agent, issuedAt: receipt.issuedAt, contractHash: receipt.contractHash,
  });
  await kvs.set(key, history.slice(0, 10));
}

export const loadReceiptHistory = async (issueId) => (await kvs.get(`receipts:${safe(issueId)}`)) || [];

// Formal elements proposed by the Rovo agent for sentences the controlled-
// English compiler could not read. Kept per root spec page.
export const loadSupplement = (pageId) => kvs.get(`supplement:${safe(pageId)}`);
export const saveSupplement = (pageId, value) => kvs.set(`supplement:${safe(pageId)}`, value);

// Sample demo link metadata (root page -> Fulfillment Runbook id & variant).
export const loadDemoState = (pageId) => kvs.get(`demo:${safe(pageId)}`);
export const saveDemoState = (pageId, value) => kvs.set(`demo:${safe(pageId)}`, value);

// Reverse index: child spec page -> root spec pages that import/link it, so
// editing Fulfillment Runbook triggers a re-check of Billing Policy v2.
export const loadDependents = async (pageId) => (await kvs.get(`dependents:${safe(pageId)}`)) || [];
export async function registerDependent(childPageId, rootPageId) {
  const key = `dependents:${safe(childPageId)}`;
  const list = (await kvs.get(key)) || [];
  const r = String(rootPageId);
  if (list.includes(r)) return;
  await kvs.set(key, [r, ...list].slice(0, 30));
}

// Known root spec pages that have been checked at least once.
export const isKnownSpecPage = async (pageId) => Boolean(await kvs.get(`specpage:${safe(pageId)}`));
export const markSpecPage = (pageId) => kvs.set(`specpage:${safe(pageId)}`, { seenAt: new Date().toISOString() });

// Reverse index: root spec page -> Jira issues whose Done gate tracks it.
export const loadSpecIssues = async (rootPageId) => (await kvs.get(`specissues:${safe(rootPageId)}`)) || [];
export async function registerSpecIssue(rootPageId, entry) {
  const key = `specissues:${safe(rootPageId)}`;
  const list = (await kvs.get(key)) || [];
  const next = [entry, ...list.filter((x) => String(x.issueId) !== String(entry.issueId))].slice(0, 50);
  await kvs.set(key, next);
}

// Deduplicates publish-trigger comments so re-triggers on the same broken
// contract hash do not spam the Confluence page.
export const loadPublishMarker = (pageId) => kvs.get(`pubmarker:${safe(pageId)}`);
export const savePublishMarker = (pageId, value) => kvs.set(`pubmarker:${safe(pageId)}`, value);

// Jira project dashboard index: tracks attached spec/issue pairs and filed
// contradiction blockers per project key (kept small; live contract & receipt
// details are hydrated from KVS when the dashboard loads).
export const loadProjectIndex = async (projectKey) =>
  (await kvs.get(`project:${safe(String(projectKey || '').toUpperCase())}`)) || { issues: [], blockers: [] };

export async function upsertProjectIssue(projectKey, entry) {
  if (!projectKey) return;
  const key = `project:${safe(String(projectKey).toUpperCase())}`;
  const idx = (await kvs.get(key)) || { issues: [], blockers: [] };
  idx.issues = [entry, ...(idx.issues || []).filter((x) => String(x.issueId) !== String(entry.issueId))].slice(0, 100);
  await kvs.set(key, idx);
}

export async function recordProjectBlocker(projectKey, blocker) {
  if (!projectKey) return;
  const key = `project:${safe(String(projectKey).toUpperCase())}`;
  const idx = (await kvs.get(key)) || { issues: [], blockers: [] };
  idx.blockers = [blocker, ...(idx.blockers || []).filter((x) => x.key !== blocker.key)].slice(0, 50);
  await kvs.set(key, idx);
}
