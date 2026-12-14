// Jira issue panel: Done gate, Verification Receipt, contract, tests.
import { h, clear, plural, ago, put } from './dom.js';
import { call, openUrl, linkedPagesFromGraph } from './api.js';
import { mountSpecView } from './replay.js';

export async function mountPanel(root, ctx) {
  const issueKey = ctx.extension?.issue?.key;
  put(clear(root), h('p.vs-muted', {}, 'Loading VeriSpec…'));
  let s;
  try { s = await call('issueState', { issueKey }); } catch (e) { put(clear(root), h('p.vs-error', {}, e.message)); return; }
  const reload = () => mountPanel(root, ctx);

  if (!s.contract) {
    const input = h('input', { id: 'vs-page', placeholder: 'Confluence page link', autocomplete: 'off' });
    const status = h('p.vs-muted', { 'aria-live': 'polite' });
    const btn = h('button.vs-btn.vs-primary', { type: 'submit' }, 'Link spec');
    put(clear(root), h('section.vs-empty', {},
      h('h2', {}, 'Link the spec this issue implements'),
      h('p', {}, 'VeriSpec model-checks the Confluence spec, then requires a passing Verification Receipt for it before this issue can move to Done.'),
      h('form.vs-form', { onSubmit: async (e) => {
        e.preventDefault(); btn.disabled = true; status.className = 'vs-muted'; status.textContent = 'Reading and checking the spec…';
        try {
          const pageId = (/\/pages\/(\d+)/.exec(input.value) || /^(\d+)$/.exec(input.value.trim()) || [])[1];
          const linked = pageId ? await linkedPagesFromGraph(ctx.cloudId, pageId) : { ids: [] };
          await call('linkSpec', { issueKey, pageRef: input.value.trim(), linkedPageIds: linked.ids });
          reload();
        } catch (err) { status.className = 'vs-error'; status.textContent = `${err.message} You can also attach the contract from the VeriSpec macro on the Confluence page.`; btn.disabled = false; }
      } }, h('label', { for: 'vs-page' }, 'Spec page'), input, btn, status)));
    return;
  }

  const c = s.contract;
  const r = s.receipt;
  const gate = h(`section.vs-gate.is-${s.gate.allowed ? 'open' : 'closed'}`, {},
    h('h2', {}, s.gate.allowed ? 'Ready for Done' : 'Done is blocked'),
    h('p', {}, s.gate.reason.replace(/^VeriSpec:\s*/, '')));

  const receipt = r ? h(`section.vs-receipt.is-${r.status}${r.stale ? '.is-stale' : ''}`, {},
    h('p.vs-receipt-score', {}, h('span.vs-big', {}, `${r.passed}/${r.total}`), h('span', {}, r.status === 'accepted' ? ' properties proven' : ' properties passed')),
    h('dl', {},
      h('dt', {}, 'Signature'), h('dd', {}, r.signatureValid ? `${r.signature.alg}, valid` : 'Invalid. Do not trust this receipt.'),
      h('dt', {}, 'Contract'), h('dd', {}, r.stale ? 'An older version of the spec. Run the tests again.' : h('code', {}, r.contractHash.slice(0, 16))),
      r.commit ? [h('dt', {}, 'Commit'), h('dd', {}, h('code', {}, String(r.commit).slice(0, 12)), r.repository ? ` in ${r.repository}` : '')] : null,
      r.agent ? [h('dt', {}, 'Run by'), h('dd', {}, r.agent)] : null,
      r.coverage ? [h('dt', {}, 'Coverage'), h('dd', {}, `${r.coverage.configurations} spec states, ${r.coverage.commandsTried} commands, ${r.coverage.randomWalks} random walks${r.witnessesChecked ? `, ${r.witnessesChecked} witnesses replayed` : ''}`)] : null,
      h('dt', {}, 'Issued'), h('dd', {}, ago(r.issuedAt))),
    r.reasons?.length ? h('ul.vs-reasons', {}, ...r.reasons.slice(0, 6).map((x) => h('li', {}, x))) : null)
    : h('section.vs-receipt.is-none', {}, h('p', {}, 'No Verification Receipt yet. A coding agent can fetch the contract and tests through the VeriSpec MCP server, or a developer can download the tests below.'));

  const graphHolder = h('div');
  const testsHolder = h('div');
  const toggleGraph = h('button.vs-btn', { onClick: async () => {
    if (graphHolder.firstChild) { clear(graphHolder); toggleGraph.textContent = 'Show state machine'; return; }
    put(graphHolder, h('p.vs-muted', {}, 'Loading…'));
    try {
      const view = await call('contractView', { issueKey });
      if (!view) { put(clear(graphHolder), h('p.vs-muted', {}, 'Recheck the spec to load the state machine.')); return; }
      mountSpecView(clear(graphHolder), view, ctx, {});
      toggleGraph.textContent = 'Hide state machine';
    } catch (e) { put(clear(graphHolder), h('p.vs-error', {}, e.message)); }
  } }, 'Show state machine');

  const recheck = h('button.vs-btn', { onClick: async () => {
    recheck.disabled = true; recheck.textContent = 'Checking…';
    try { await call('recheckIssue', { issueKey }); reload(); } catch (e) { recheck.textContent = 'Check spec again'; recheck.disabled = false; testsHolder.replaceChildren(h('p.vs-error', {}, e.message)); }
  } }, 'Check spec again');

  const tests = (lang) => h('button.vs-btn', { onClick: async () => {
    put(clear(testsHolder), h('p.vs-muted', {}, 'Generating…'));
    try {
      const t = await call('propertyTests', { issueKey, language: lang });
      put(clear(testsHolder), 
        h('p', {}, `Save both files, fill in the adapter, then run `, h('code', {}, t.run), '. Submit the output with the submit_proof_receipt tool.'),
        ...t.files.map((f) => h('details.vs-file', {}, h('summary', {}, f.path, h('span.vs-muted', {}, ` ${f.note}`)),
          h('textarea', { readonly: true, rows: 14, spellcheck: 'false', onFocus: (e) => e.target.select() }, f.content))));
    } catch (e) { put(clear(testsHolder), h('p.vs-error', {}, e.message)); }
  } }, lang === 'python' ? 'Python tests' : 'JavaScript tests');

  put(clear(root), 
    gate,
    receipt,
    h('section.vs-section', {},
      h('h3', {}, 'Spec contract'),
      h('p', {}, c.specUrl ? h('a', { href: c.specUrl, onClick: (e) => { e.preventDefault(); openUrl(c.specUrl); } }, c.specTitle) : c.specTitle,
        `: ${c.verdict === 'verified' ? 'verified' : c.verdict}, ${c.summary.proven}/${c.summary.invariants} invariants proven, ${plural(c.properties.length, 'property', 'properties')} to test.`),
      h('ul.vs-invariants', {}, ...c.ir.invariants.map((i) => h('li', {}, h('strong', {}, i.id), ` ${i.text}`))),
      h('div.vs-row', {}, recheck, toggleGraph, tests('javascript'), tests('python')),
      testsHolder, graphHolder),
    s.history?.length > 1 ? h('details.vs-section', {}, h('summary', {}, 'Earlier receipts'),
      h('ul.vs-history', {}, ...s.history.slice(1).map((x) => h('li', {}, `${x.passed}/${x.total} ${x.status}`, x.commit ? `, ${String(x.commit).slice(0, 8)}` : '', `, ${ago(x.issuedAt)}`)))) : null,
    h('p.vs-foot', {}, `Coding agents: connect the VeriSpec MCP server and call get_formal_contract with ${s.issue.key}.`));
}
