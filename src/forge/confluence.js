// Read and write Confluence spec pages as ADF.

import { request, route, isAuthError } from './http.js';
import { adfToBlocks, confluencePageIdsFromLinks } from '../core/adf.js';

export function parsePageRef(ref) {
  const s = String(ref ?? '').trim();
  if (/^\d+$/.test(s)) return s;
  const m = /\/pages\/(\d+)/.exec(s) || /[?&]pageId=(\d+)/.exec(s) || /page\/(\d+)$/.exec(s);
  return m ? m[1] : null;
}

function normalizePage(b) {
  const raw = b?.body?.atlas_doc_format?.value;
  const adf = typeof raw === 'string' ? JSON.parse(raw) : raw || { type: 'doc', content: [] };
  const base = b?._links?.base || '';
  return {
    pageId: String(b.id),
    title: b.title,
    url: b?._links?.webui ? `${base}${b._links.webui}` : null,
    version: b?.version?.number ?? null,
    spaceId: b.spaceId ?? null,
    adf,
  };
}

export async function fetchPage(mode, pageId) {
  const b = await request(mode, 'confluence', route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`);
  return normalizePage(b);
}

export async function findPageByTitle(mode, spaceId, title) {
  const b = await request(mode, 'confluence', route`/wiki/api/v2/spaces/${spaceId}/pages?title=${title}`);
  const first = (b?.results || [])[0];
  return first ? normalizePage(first) : null;
}

export async function createPage(mode, { spaceId, title, adf }) {
  const b = await request(mode, 'confluence', route`/wiki/api/v2/pages`, {
    method: 'POST',
    body: {
      spaceId: String(spaceId),
      status: 'current',
      title,
      body: { representation: 'atlas_doc_format', value: JSON.stringify(adf) },
    },
  });
  return normalizePage(b);
}

export async function updatePage(mode, { pageId, title, adf, versionNumber, message }) {
  const b = await request(mode, 'confluence', route`/wiki/api/v2/pages/${pageId}`, {
    method: 'PUT',
    body: {
      id: String(pageId),
      status: 'current',
      title,
      body: { representation: 'atlas_doc_format', value: JSON.stringify(adf) },
      version: { number: (versionNumber || 1) + 1, message: message || 'Updated by VeriSpec' },
    },
  });
  return normalizePage(b);
}

export async function addFooterComment(mode, pageId, adf) {
  return request(mode, 'confluence', route`/wiki/api/v2/footer-comments`, {
    method: 'POST',
    body: {
      pageId: String(pageId),
      body: { representation: 'atlas_doc_format', value: JSON.stringify(adf) },
    },
  });
}

// Preserve existing Forge macro extension nodes when rewriting a page's body
// so seeding the current page does not remove the VeriSpec macro sitting on it.
export function extractMacroNodes(adf) {
  const found = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'extension' || node.type === 'bodiedExtension') {
      found.push(node);
      return;
    }
    for (const child of node.content || []) walk(child);
  };
  walk(adf);
  return found;
}

// Root page plus the specs it links to. linkedIds come from the Teamwork
// Graph (front end); page links found in the ADF are the fallback.
export async function fetchSpecPages(mode, rootId, linkedIds = [], { maxPages = 8 } = {}) {
  const root = await fetchPage(mode, rootId);
  const fromAdf = confluencePageIdsFromLinks(adfToBlocks(root.adf).links);
  const ids = [...new Set([...linkedIds.map(String), ...fromAdf])].filter((id) => id !== String(rootId));
  const docs = [root];
  const skipped = [];
  for (const id of ids.slice(0, maxPages - 1)) {
    try { docs.push(await fetchPage(mode, id)); } catch (e) {
      if (isAuthError(e)) throw e;
      skipped.push({ pageId: id, reason: e.message });
    }
  }
  for (const id of ids.slice(maxPages - 1)) skipped.push({ pageId: id, reason: `More than ${maxPages} linked pages; not read.` });
  return { docs, skipped, discovered: { teamworkGraph: linkedIds.length, pageLinks: fromAdf.length } };
}

// Can this person read the page? Used before app-mode fallbacks.
export async function canReadPage(accountId, pageId) {
  if (!accountId) return false;
  try {
    const r = await request('app', 'confluence', route`/wiki/rest/api/content/${pageId}/permission/check`, {
      method: 'POST', body: { subject: { type: 'user', identifier: accountId }, operation: 'read' },
    });
    return r?.hasPermission === true;
  } catch { return false; }
}

// Plain text of a page, for checking that agent-proposed citations are verbatim.
export function pageText(adf) {
  return adfToBlocks(adf).blocks.map((b) => b.text).join('\n');
}
