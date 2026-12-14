import { getContext, enableTheme, call, linkedPagesFromGraph, flag } from './api.js';
import { h, clear, put } from './dom.js';
import { mountSpecView } from './replay.js';
import { mountPanel } from './panel.js';
import { mountDashboard } from './dashboard.js';

const root = document.getElementById('root');

async function macro(ctx) {
  const pageId = ctx.extension?.content?.id;

  const loadDemo = async () => {
    put(clear(root), h('p.vs-muted', {}, 'Creating Fulfillment Runbook and loading Billing Policy v2 onto this page…'));
    try {
      const v = await call('loadDemoSpecs', { pageId });
      flag('Sample demo loaded', 'Fulfillment Runbook created and linked. Refresh Confluence to view the seeded page body.');
      render(v);
    } catch (e) {
      put(clear(root), h('p.vs-error', {}, e.message), h('button.vs-btn', { onClick: () => run(true) }, 'Back'));
    }
  };

  const toggleDemo = async (variant) => {
    put(clear(root), h('p.vs-muted', {}, variant === 'fixed' ? 'Updating Fulfillment Runbook to the fixed version and re-checking…' : 'Switching Fulfillment Runbook back to the buggy version and re-checking…'));
    try {
      const v = await call('toggleDemoRunbook', { pageId, variant });
      flag('Runbook updated', variant === 'fixed' ? 'Fulfillment Runbook switched to the fixed version.' : 'Fulfillment Runbook switched to the buggy version.');
      render(v);
    } catch (e) {
      put(clear(root), h('p.vs-error', {}, e.message), h('button.vs-btn', { onClick: () => run(true) }, 'Back'));
    }
  };

  const render = (v) => {
    const empty = !(v?.ir?.states?.length) && !(v?.ir?.events?.length);
    if (empty) {
      put(clear(root), h('section.vs-empty', {},
        h('h2', {}, 'No VeriSpec model on this page yet'),
        h('p', {}, 'Write state-machine rules on this page and click Check again, or load the built-in sample onto this page (Billing Policy v2 + linked Fulfillment Runbook) to try VeriSpec end to end.'),
        h('div.vs-row', {},
          h('button.vs-btn.vs-primary', { onClick: loadDemo }, 'Load sample demo'),
          h('button.vs-btn', { onClick: () => run(true) }, 'Check again'))));
      return;
    }
    mountSpecView(root, v, ctx, {
      canFile: true,
      canAttach: true,
      onRecheck: () => run(true),
      onToggleDemo: v.demo ? (nextVariant) => toggleDemo(nextVariant) : null,
    });
  };

  const run = async (fresh) => {
    put(clear(root), h('p.vs-muted', {}, fresh ? 'Reading the spec and its linked pages, then checking every reachable state…' : 'Loading the last check…'));
    try {
      let v = fresh ? null : await call('cachedAnalysis', { pageId }).catch(() => null);
      if (!v) {
        const linked = await linkedPagesFromGraph(ctx.cloudId, pageId);
        v = await call('analyzePage', { pageId, linkedPageIds: linked.ids });
        v.graphSource = linked.source;
      }
      render(v);
    } catch (e) {
      put(clear(root), h('p.vs-error', {}, e.message), h('button.vs-btn', { onClick: () => run(true) }, 'Try again'));
    }
  };
  run(false);
}

(async () => {
  await enableTheme();
  const ctx = await getContext();
  const type = ctx.extension?.type || ctx.moduleKey || '';
  if (/projectPage|dashboard/i.test(type) || (ctx.extension?.project && !ctx.extension?.issue)) await mountDashboard(root, ctx);
  else if (/issuePanel/.test(type) || ctx.extension?.issue) await mountPanel(root, ctx);
  else await macro(ctx);
})();
