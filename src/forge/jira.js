// Jira REST helpers.

import { request, route } from './http.js';

export async function getIssue(mode, idOrKey) {
  const b = await request(mode, 'jira', route`/rest/api/3/issue/${idOrKey}?fields=summary,status,project,issuetype,assignee`);
  const a = b.fields?.assignee;
  return {
    id: String(b.id), key: b.key, summary: b.fields?.summary,
    status: b.fields?.status?.name, statusCategory: b.fields?.status?.statusCategory?.key,
    projectKey: b.fields?.project?.key, projectId: b.fields?.project?.id,
    assignee: a?.accountId ? { accountId: a.accountId, displayName: a.displayName || a.accountId } : null,
  };
}

export const setIssueProperty = (mode, idOrKey, prop, value) =>
  request(mode, 'jira', route`/rest/api/3/issue/${idOrKey}/properties/${prop}`, { method: 'PUT', body: value });

export const addComment = (mode, idOrKey, adf) =>
  request(mode, 'jira', route`/rest/api/3/issue/${idOrKey}/comment`, { method: 'POST', body: { body: adf } });

export const addRemoteLink = (mode, idOrKey, url, title) =>
  request(mode, 'jira', route`/rest/api/3/issue/${idOrKey}/remotelink`, {
    method: 'POST', body: { globalId: `verispec:${url}`, object: { url, title, icon: { title: 'Confluence' } } },
  });

export async function listProjects(mode, query = '') {
  const b = await request(mode, 'jira', route`/rest/api/3/project/search?maxResults=50&orderBy=name&query=${query}`);
  return (b.values || []).map((p) => ({ id: p.id, key: p.key, name: p.name, style: p.style }));
}

async function pickIssueType(mode, projectKey) {
  const b = await request(mode, 'jira', route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  const types = (b.issueTypes || b.values || []).filter((t) => !t.subtask);
  return types.find((t) => /^bug$/i.test(t.name)) || types.find((t) => /^task$/i.test(t.name)) || types[0];
}

export async function createIssue(mode, { projectKey, summary, description, labels = [], priorityName }) {
  const type = await pickIssueType(mode, projectKey);
  if (!type) throw new Error(`No issue type found in project ${projectKey}.`);
  const fields = { project: { key: projectKey }, issuetype: { id: type.id }, summary: summary.slice(0, 250), description, labels };
  if (priorityName) fields.priority = { name: priorityName };
  try {
    return await request(mode, 'jira', route`/rest/api/3/issue`, { method: 'POST', body: { fields } });
  } catch (e) {
    // Some projects hide priority or labels on the create screen; retry without them.
    if (e.status === 400 && (fields.priority || labels.length)) {
      delete fields.priority;
      delete fields.labels;
      return request(mode, 'jira', route`/rest/api/3/issue`, { method: 'POST', body: { fields } });
    }
    throw e;
  }
}

// Link type "Blocks": in Jira's REST API the inwardIssue is the one shown as
// "blocks" and the outwardIssue as "is blocked by".
export const addBlocksLink = (mode, blockerKey, blockedKey) =>
  request(mode, 'jira', route`/rest/api/3/issueLink`, {
    method: 'POST', body: { type: { name: 'Blocks' }, inwardIssue: { key: blockerKey }, outwardIssue: { key: blockedKey } },
  });

export async function getTransitions(mode, idOrKey) {
  const b = await request(mode, 'jira', route`/rest/api/3/issue/${idOrKey}/transitions`);
  return b?.transitions || [];
}

export const transitionIssue = (mode, idOrKey, transitionId) =>
  request(mode, 'jira', route`/rest/api/3/issue/${idOrKey}/transitions`, {
    method: 'POST', body: { transition: { id: String(transitionId) } },
  });

// Best-effort move back to an "In Progress" (indeterminate) status when a
// spec change invalidates a Done issue's receipt. Never throws if the site's
// workflow forbids leaving Done or requires extra transition fields.
export async function reopenToInProgress(mode, idOrKey) {
  try {
    const list = await getTransitions(mode, idOrKey);
    const inProg = list.filter((t) => t.to?.statusCategory?.key === 'indeterminate');
    const chosen = inProg.find((t) => /in\s*progress|reopen/i.test(t.to?.name || t.name || ''))
      || inProg[0]
      || list.find((t) => /in\s*progress|reopen/i.test(t.to?.name || t.name || ''));
    if (!chosen) return { transitioned: false, reason: 'Workflow has no available transition back to In Progress.' };
    await transitionIssue(mode, idOrKey, chosen.id);
    return { transitioned: true, to: chosen.to?.name || chosen.name };
  } catch (e) {
    return { transitioned: false, reason: e.message };
  }
}

// Does this account have these project permissions on the issue? Used only
// before app-mode fallbacks (external MCP clients without user consent).
export async function hasIssuePermissions(accountId, issueId, permissions) {
  if (!accountId) return false;
  try {
    const r = await request('app', 'jira', route`/rest/api/3/permissions/check`, {
      method: 'POST', body: { accountId, projectPermissions: [{ permissions, issues: [Number(issueId)] }] },
    });
    const granted = new Map((r.projectPermissions || []).map((p) => [p.permission, p.issues || []]));
    return permissions.every((p) => (granted.get(p) || []).map(String).includes(String(issueId)));
  } catch { return false; }
}
