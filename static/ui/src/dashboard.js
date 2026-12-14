// Jira projectPage dashboard: all checked specs in this project, their live
// verdicts, linked Jira issues with receipt scores, and filed blockers.
import { h, clear, plural, ago, put } from './dom.js';
import { call, openUrl, flag } from './api.js';

const issueLink = (key, ctx) => {
  const url = `${ctx.siteUrl || ''}/browse/${key}`;
  return h('a', { href: url, onClick: (e) => { e.preventDefault(); openUrl(url); } }, key);
};

const specLink = (url, title) => (url
  ? h('a', { href: url, onClick: (e) => { e.preventDefault(); openUrl(url); } }, title)
  : h('span', {}, title));

function receiptBadge(row) {
  const r = row.receipt;
  if (!r) return h('span.vs-chip', {}, 'No receipt');
  if (r.stale) return h('span.vs-chip.is-warn', {}, `Stale (${r.passed}/${r.total})`);
  if (r.status === 'accepted' && r.signatureValid) return h('span.vs-chip.is-proof', {}, `${r.passed}/${r.total} proven`);
  return h('span.vs-chip.is-bad', {}, `${r.passed}/${r.total} rejected`);
}

export async function mountDashboard(root, ctx) {
  const projectKey = ctx.extension?.project?.key || '';
  const load = async () => {
    put(clear(root), h('p.vs-muted', {}, 'Loading VeriSpec project dashboard…'));
    let d;
    try {
      d = await call('projectDashboard', { projectKey });
    } catch (e) {
      put(clear(root), h('p.vs-error', {}, e.message), h('button.vs-btn', { onClick: load }, 'Try again'));
      return;
    }

    const s = d.summary;
    const head = h('header.vs-head.is-verified', {},
      h('h2', {}, `VeriSpec · ${d.projectKey}`),
      h('div.vs-head-actions', {}, h('button.vs-btn', { onClick: load }, 'Refresh')));

    const kpis = h('div.vs-kpis', {},
      h('div.vs-kpi', {},
        h('span.vs-kpi-num', {}, String(s.specs)),
        h('span.vs-kpi-label', {}, `${plural(s.specs, 'checked spec').replace(/^\d+\s+/, '')} (${s.verifiedSpecs} verified)`)),
      h('div.vs-kpi.is-ok', {},
        h('span.vs-kpi-num', {}, String(s.readyIssues)),
        h('span.vs-kpi-label', {}, 'Ready for Done')),
      h(`div.vs-kpi${s.blockedIssues ? '.is-bad' : ''}`, {},
        h('span.vs-kpi-num', {}, String(s.blockedIssues)),
        h('span.vs-kpi-label', {}, 'Blocked on proof')),
      h(`div.vs-kpi${s.blockers ? '.is-warn' : ''}`, {},
        h('span.vs-kpi-num', {}, String(s.blockers)),
        h('span.vs-kpi-label', {}, 'Contradiction blockers')));

    if (!d.specs.length && !d.blockers.length) {
      put(clear(root), head, kpis, h('section.vs-empty', {},
        h('h3', {}, 'No specs linked to this project yet'),
        h('p', {}, 'Insert the /VeriSpec macro on a Confluence spec page (or click Load sample demo) and attach its contract to an issue in this project, or link a Confluence spec directly from any issue’s VeriSpec panel.')));
      return;
    }

    const specCards = d.specs.map((sp) => {
      const verdictCls = sp.verdict === 'verified' ? 'is-proof' : sp.verdict === 'incomplete' ? 'is-warn' : 'is-bad';
      const rows = sp.issues.map((row) => {
        const recheckBtn = h('button.vs-btn', { onClick: async () => {
          recheckBtn.disabled = true; recheckBtn.textContent = 'Checking…';
          try {
            await call('recheckIssue', { issueKey: row.issueKey });
            flag(`Rechecked ${row.issueKey}`, sp.specTitle);
            load();
          } catch (err) {
            flag('Recheck failed', err.message, 'error');
            recheckBtn.disabled = false; recheckBtn.textContent = 'Recheck';
          }
        } }, 'Recheck');

        return h('tr', {},
          h('td', {}, issueLink(row.issueKey, ctx), row.summary ? h('span.vs-muted', {}, ` ${row.summary}`) : null),
          h('td', {}, receiptBadge(row)),
          h('td', {}, h(`span.vs-chip.${row.gate.allowed ? 'is-ok' : 'is-bad'}`, {}, row.gate.allowed ? 'Open' : 'Blocked')),
          h('td', {}, row.receipt?.issuedAt ? ago(row.receipt.issuedAt) : '—'),
          h('td.vs-td-right', {}, recheckBtn));
      });

      return h('article.vs-spec-card', {},
        h('div.vs-spec-card-head', {},
          h('div', {},
            h('h3', {}, specLink(sp.specUrl, sp.specTitle)),
            h('p.vs-muted', {}, `${sp.proven}/${sp.invariants} invariants proven · contract `, h('code', {}, sp.contractHash.slice(0, 12)),
              sp.blockers.length ? ` · ${plural(sp.blockers.length, 'blocker')} filed` : '')),
          h(`span.vs-chip.${verdictCls}`, {}, sp.verdict)),
        h('table.vs-table', {},
          h('thead', {}, h('tr', {},
            h('th', {}, 'Issue'), h('th', {}, 'Receipt'), h('th', {}, 'Done gate'), h('th', {}, 'Last receipt'), h('th', {}, ''))),
          h('tbody', {}, ...rows)));
    });

    const blockersSection = d.blockers.length ? h('section.vs-section', {},
      h('h3', {}, 'Filed contradiction blockers'),
      h('ul.vs-blockers', {}, ...d.blockers.map((b) => h('li', {},
        issueLink(b.key, ctx), ' ', h('strong', {}, b.findingTitle || b.summary),
        b.specTitle ? h('span.vs-muted', {}, ` · ${b.specTitle}`) : null,
        b.blocksIssueKey ? h('span.vs-muted', {}, ' · blocks ', issueLink(b.blocksIssueKey, ctx)) : null,
        b.createdAt ? h('span.vs-muted', {}, ` · ${ago(b.createdAt)}`) : null)))) : null;

    put(clear(root),
      head,
      kpis,
      d.specs.length ? h('section.vs-section', {}, h('h3', {}, 'Checked specs'), ...specCards) : null,
      blockersSection,
      h('p.vs-foot', {}, 'Live verdicts and signed Verification Receipts read directly from Forge app storage.'));
  };

  await load();
}
