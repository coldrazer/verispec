// Read Confluence spec pages as ADF.

import { request, route, isAuthError } from './http.js';
import { adfToBlocks, confluencePageIdsFromLinks } from '../core/adf.js';

export function parsePageRef(ref) {
  const s = String(ref ?? '').trim();
  if (/^\d+$/.test(s)) return s;
  const m = /\/pages\/(\d+)/.exec(s) || /[?&]pageId=(\d+)/.exec(s) || /page\/(\d+)$/.exec(s);
  return m ? m[1] : null;
}

export async function fetchPage(mode, pageId) {
  const b = await request(mode, 'confluence', route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`);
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
