import { getContext, enableTheme, call, linkedPagesFromGraph } from './api.js';
import { h, clear, put } from './dom.js';
import { mountSpecView } from './replay.js';
import { mountPanel } from './panel.js';

const root = document.getElementById('root');

async function macro(ctx) {
  const pageId = ctx.extension?.content?.id;
  const run = async (fresh) => {
    put(clear(root), h('p.vs-muted', {}, fresh ? 'Reading the spec and its linked pages, then checking every reachable state…' : 'Loading the last check…'));
    try {
      let v = fresh ? null : await call('cachedAnalysis', { pageId }).catch(() => null);
      if (!v) {
        const linked = await linkedPagesFromGraph(ctx.cloudId, pageId);
        v = await call('analyzePage', { pageId, linkedPageIds: linked.ids });
        v.graphSource = linked.source;
      }
      mountSpecView(root, v, ctx, { canFile: true, canAttach: true, onRecheck: () => run(true) });
    } catch (e) {
      put(clear(root), h('p.vs-error', {}, e.message), h('button.vs-btn', { onClick: () => run(true) }, 'Try again'));
    }
  };
  run(false);
}

(async () => {
  await enableTheme();
  const ctx = await getContext();
  const type = ctx.extension?.type || ctx.moduleKey;
  if (/issuePanel/.test(type) || ctx.extension?.issue) await mountPanel(root, ctx);
  else await macro(ctx);
})();
