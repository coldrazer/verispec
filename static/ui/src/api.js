// Talks to the Forge back end through @forge/bridge. A local preview (see
// preview.html) swaps in canned data so the UI can be developed without a site.
import { invoke, view, router, requestTeamworkGraph, showFlag } from '@forge/bridge';

const preview = typeof window !== 'undefined' && window.__VERISPEC_PREVIEW__;

export async function call(name, payload = {}) {
  const r = preview ? await preview.invoke(name, payload) : await invoke(name, payload);
  if (!r?.ok) throw new Error(r?.error || 'VeriSpec did not answer. Reload the page and try again.');
  return r.data;
}

export const getContext = () => (preview ? preview.context : view.getContext());
export const enableTheme = () => (preview ? Promise.resolve() : view.theme.enable().catch(() => {}));
export const openUrl = (url) => (preview ? window.open(url, '_blank') : router.open(url).catch(() => {}));
export const flag = (title, description, type = 'success') => {
  if (preview) return console.log('[flag]', title, description);
  try { showFlag({ id: `vs-${Date.now()}`, title, description, type, isAutoDismiss: true }); } catch { /* flags are optional */ }
};

// Specs linked from this page, from the Teamwork Graph (runs as the user).
// Returns page ids; any failure falls back to page links found server side.
export async function linkedPagesFromGraph(cloudId, pageId) {
  if (preview || !cloudId || !pageId) return { ids: [], source: 'none' };
  const query = `query VeriSpecLinkedPages($id: ID!) {
    confluencePageLinkedConfluencePages(id: $id, first: 25) {
      edges { node { ... on ConfluencePage { id title } } }
    }
  }`;
  try {
    const res = await requestTeamworkGraph(query, { id: `ari:cloud:confluence:${cloudId}:page/${pageId}` });
    if (res?.errors?.length) return { ids: [], source: 'error', error: res.errors[0]?.message };
    const ids = new Set();
    const walk = (o) => {
      if (!o || typeof o !== 'object') return;
      if (typeof o.id === 'string') { const m = /page\/(\d+)$/.exec(o.id) || /^(\d+)$/.exec(o.id); if (m && m[1] !== String(pageId)) ids.add(m[1]); }
      Object.values(o).forEach(walk);
    };
    walk(res?.data);
    return { ids: [...ids], source: 'teamwork-graph' };
  } catch (e) {
    return { ids: [], source: 'error', error: e.message };
  }
}
