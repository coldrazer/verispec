// The spec check view: verdict, state graph, findings and counterexample replay.
import { h, clear, plural, ago, put } from './dom.js';
import { layout, renderGraph } from './graph.js';
import { call, openUrl, flag } from './api.js';

const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function verdictLine(v) {
  const s = v.summary;
  if (s.verdict === 'verified') return `Every invariant holds in all ${v.check.stats.states} reachable states`;
  if (s.verdict === 'invalid') return 'This spec does not type-check yet';
  if (s.verdict === 'incomplete') return `No problems found in the first ${v.check.stats.states} states, but the check stopped early`;
  return `${plural(s.errors, 'problem')} in this spec`;
}

const pageLink = (c, ctx, label) => (c?.url
  ? h('a', { href: c.url, onClick: (e) => { e.preventDefault(); openUrl(c.url); } }, label)
  : h('span', {}, label));

function citation(c, ctx) {
  if (!c) return null;
  return h('figure.vs-cite', {},
    h('blockquote', {}, c.quote),
    h('figcaption', {}, pageLink(c, ctx, c.pageTitle || 'Spec page'), c.block != null ? `, paragraph ${c.block}` : '', c.origin === 'rovo' ? ', formalized by Rovo' : ''));
}

function varsDiff(step) {
  const changed = Object.keys(step.vars || {}).filter((k) => step.vars[k] !== step.varsBefore?.[k]);
  if (!changed.length) return null;
  return h('p.vs-vars', {}, ...changed.map((k) => h('code', {}, `${k}: ${step.varsBefore[k]} → ${step.vars[k]}`)));
}

export function mountSpecView(root, v, ctx, opts = {}) {
  const state = { finding: null, step: -1, timer: null };
  const lay = layout(v.check.graph);
  const errors = v.check.findings.filter((f) => f.severity === 'error');

  const graphBox = h('div.vs-graph-box');
  const stepper = h('section.vs-stepper', { 'aria-live': 'polite' });
  const findingsList = h('ol.vs-findings', { 'aria-label': 'Findings' });
  const detail = h('div.vs-detail');

  function draw() {
    const f = state.finding;
    const steps = f?.trace?.steps || [];
    const svg = renderGraph(lay, {
      path: steps, active: state.step,
      bad: f?.trace ? steps.at(-1)?.to : null,
      focus: f && !f.trace ? f.state || (f.kind === 'unreachable' ? /^(\S+)/.exec(f.title)?.[1] : null) : null,
    }, {
      onNode: (n) => {
        const hit = v.check.findings.find((x) => x.state === n.name || (x.kind === 'unreachable' && x.title.startsWith(n.name)));
        if (hit) select(hit);
      },
    });
    clear(graphBox).appendChild(svg);
    drawStepper();
  }

  function stop() { clearInterval(state.timer); state.timer = null; }
  function go(i) {
    const n = state.finding?.trace?.steps.length || 0;
    state.step = Math.max(-1, Math.min(n - 1, i));
    draw();
  }
  function play() {
    if (state.timer) { stop(); drawStepper(); return; }
    if (state.step >= (state.finding.trace.steps.length - 1)) state.step = -1;
    if (reduceMotion()) { go(state.finding.trace.steps.length - 1); return; }
    state.timer = setInterval(() => {
      if (state.step >= state.finding.trace.steps.length - 1) { stop(); drawStepper(); return; }
      go(state.step + 1);
    }, 1100);
    go(state.step + 1);
  }

  function drawStepper() {
    clear(stepper);
    const f = state.finding;
    if (!f) {
      put(stepper, h('p.vs-muted', {}, errors.length ? 'Pick a finding to replay its counterexample.' : 'Nothing to replay. Click a state or rule to see where it comes from.'));
      return;
    }
    if (!f.trace) { put(stepper, h('p.vs-muted', {}, 'This finding has no counterexample to replay.')); return; }
    const steps = f.trace.steps;
    const last = steps.length - 1;
    const controls = h('div.vs-controls', {},
      h('button.vs-btn', { onClick: () => { stop(); go(-1); }, disabled: state.step === -1, 'aria-label': 'Back to start' }, 'Start'),
      h('button.vs-btn', { onClick: () => { stop(); go(state.step - 1); }, disabled: state.step === -1 }, 'Previous'),
      h('button.vs-btn.vs-primary', { onClick: play }, state.timer ? 'Pause' : state.step >= last ? 'Replay' : 'Play'),
      h('button.vs-btn', { onClick: () => { stop(); go(state.step + 1); }, disabled: state.step >= last }, 'Next'),
      h('span.vs-step-count', {}, state.step < 0 ? `Start: ${f.trace.start.state}` : `Step ${state.step + 1} of ${steps.length}`));
    put(stepper, controls);
    if (state.step < 0) {
      put(stepper, h('p', {}, `A new ${v.entity} starts in `, h('strong', {}, f.trace.start.state), '. ', `The shortest path to the problem takes ${plural(steps.length, 'step')}.`));
      return;
    }
    const s = steps[state.step];
    put(stepper, 
      h('p.vs-step-title', {}, h('strong', {}, s.role), ` can ${s.verb}: `, h('span.vs-state', {}, s.from), ' → ', h('span.vs-state', {}, s.to)),
      varsDiff(s), citation(s.cite, ctx));
    if (state.step === last && (f.kind === 'invariant' || f.kind === 'privilege')) {
      const inv = v.check.invariants.find((i) => i.id === f.invariantId);
      put(stepper, h('div.vs-breaks', {},
        h('p', {}, h('strong', {}, `${f.invariantId} breaks here.`), ' ', inv?.text || ''),
        citation(inv?.cite, ctx)));
    }
  }

  function select(f) {
    stop();
    state.finding = f;
    state.step = f.trace ? -1 : -1;
    [...findingsList.children].forEach((li) => li.classList.toggle('is-selected', li.dataset.id === f.id));
    drawDetail();
    draw();
  }

  function drawDetail() {
    clear(detail);
    const f = state.finding;
    if (!f) return;
    put(detail, h('h3', {}, f.title), h('p', {}, f.message));
    if (f.cites?.length > 1) put(detail, h('p.vs-muted', {}, 'These paragraphs conflict:'), ...f.cites.map((c) => citation(c, ctx)));
    else if (f.cites?.length) put(detail, citation(f.cites[0], ctx));
    if (opts.canFile && f.severity === 'error') put(detail, blockerForm(f));
  }

  function blockerForm(f) {
    const box = h('div.vs-blocker');
    const open = h('button.vs-btn.vs-danger', { onClick: async () => {
      put(clear(box), h('p.vs-muted', {}, 'Loading Jira projects…'));
      let projects = [];
      try { projects = await call('listProjects'); } catch (e) { put(clear(box), h('p.vs-error', {}, e.message)); return; }
      if (!projects.length) { put(clear(box), h('p.vs-error', {}, 'You cannot create issues in any Jira project on this site.')); return; }
      const select = h('select', { id: 'vs-project' }, ...projects.map((p) => h('option', { value: p.key }, `${p.name} (${p.key})`)));
      const blocks = h('input', { id: 'vs-blocks', placeholder: 'e.g. SHOP-42', autocomplete: 'off', size: 12 });
      const submit = h('button.vs-btn.vs-danger', { type: 'submit' }, 'Create blocker');
      const status = h('p.vs-muted', { 'aria-live': 'polite' });
      let unlinkedWarned = false;
      blocks.addEventListener('input', () => { unlinkedWarned = false; });
      const form = h('form.vs-form', { onSubmit: async (e) => {
        e.preventDefault();
        if (!blocks.value.trim() && !unlinkedWarned) {
          unlinkedWarned = true;
          status.textContent = 'No blocks issue entered, so this blocker will not be linked to any issue. Type the issue key it blocks, or click Create blocker again to file it unlinked.';
          status.className = 'vs-error';
          return;
        }
        submit.disabled = true; status.textContent = 'Creating the issue…';
        try {
          const r = await call('fileBlocker', { pageId: v.rootPageId, findingId: f.id, projectKey: select.value, blocksIssueKey: blocks.value.trim().toUpperCase() || undefined });
          const url = `${ctx.siteUrl || ''}/browse/${r.key}`;
          put(clear(box), h('p.vs-ok', {}, 'Filed ', h('a', { href: url, onClick: (ev) => { ev.preventDefault(); openUrl(url); } }, r.key),
            r.linked && !String(r.linked).startsWith('not') ? `, blocking ${r.linked}.` : '.', r.linked && String(r.linked).startsWith('not') ? ` ${r.linked}.` : ''));
          flag(`Filed ${r.key}`, f.title);
        } catch (err) { status.textContent = err.message; status.className = 'vs-error'; submit.disabled = false; }
      } },
      h('label', { for: 'vs-project' }, 'Project'), select,
      h('label', { for: 'vs-blocks' }, 'Blocks issue (optional, link is skipped when empty)'), blocks,
      submit, status);
      put(clear(box), form);
      select.focus();
    } }, 'File contradiction blocker in Jira');
    put(box, open);
    return box;
  }

  for (const f of v.check.findings) {
    const li = h(`li.vs-finding.is-${f.severity}`, { 'data-id': f.id },
      h('button', { onClick: () => select(f) }, h('span.vs-finding-title', {}, f.title), h('span.vs-finding-msg', {}, f.message)));
    put(findingsList, li);
  }

  const via = v.sources.length > 1
    ? (v.discovered?.teamworkGraph > 0 ? ' (via Teamwork Graph)' : ' (via page links)')
    : '';
  const sourcesLine = h('p.vs-sources', {}, 'Checked ',
    ...v.sources.flatMap((s, i) => [i ? (i === v.sources.length - 1 ? ' and ' : ', ') : '', pageLink(s, ctx, s.title)]),
    `${via}. ${v.check.stats.states} reachable configurations, ${v.check.stats.transitions} transitions, ${v.check.complete ? 'every one explored' : 'stopped at the budget'} in ${v.check.stats.ms} ms.${v.checkedAt ? ` Last checked ${ago(v.checkedAt)}.` : ''}`);

  const invList = h('ul.vs-invariants', {}, ...v.check.invariants.map((i) => h(`li.is-${i.status}`, {},
    h('span.vs-chip', {}, i.status), h('span', {}, h('strong', {}, i.id), ` ${i.text}`))));

  const unparsed = v.unparsed?.length ? h('details.vs-unparsed', {},
    h('summary', {}, `${plural(v.unparsed.length, 'sentence')} could not be formalized`),
    h('p.vs-muted', {}, 'These read like requirements but are not in the model, so nothing above covers them. Reword them in the VeriSpec patterns, or ask the VeriSpec Formalizer agent in Rovo to formalize them with verbatim citations.'),
    h('ul', {}, ...v.unparsed.map((u) => h('li', {}, h('q', {}, u.text), h('span.vs-muted', {}, ` ${u.cite?.pageTitle || ''}: ${u.reason}`))))) : null;

  const attach = opts.canAttach ? (() => {
    const input = h('input', { id: 'vs-issue', placeholder: 'e.g. SHOP-42', autocomplete: 'off', size: 12 });
    const status = h('span.vs-muted', { 'aria-live': 'polite' });
    const attachBtn = h('button.vs-btn', { type: 'submit', disabled: true }, 'Attach');
    input.addEventListener('input', () => { attachBtn.disabled = !input.value.trim(); });
    return h('form.vs-attach', { onSubmit: async (e) => {
      e.preventDefault();
      if (!input.value.trim()) { status.textContent = 'Give a Jira issue key, for example SHOP-42.'; status.className = 'vs-error'; return; }
      status.textContent = 'Attaching…';
      try {
        const r = await call('attachToIssue', { pageId: v.rootPageId, issueKey: input.value.trim().toUpperCase() });
        status.textContent = `Attached to ${r.issueKey}. Its Done gate now follows this spec.`;
        status.className = 'vs-ok';
      } catch (err) { status.textContent = err.message; status.className = 'vs-error'; }
    } }, h('label', { for: 'vs-issue' }, 'Attach this contract to a Jira issue'), input, attachBtn, status);
  })() : null;

  const headActions = (opts.onRecheck || (opts.onToggleDemo && v.demo))
    ? h('div.vs-head-actions', {},
      opts.onToggleDemo && v.demo
        ? h('button.vs-btn', { onClick: () => opts.onToggleDemo(v.demo.variant === 'fixed' ? 'buggy' : 'fixed') },
          v.demo.variant === 'fixed' ? 'Switch Runbook to buggy' : 'Switch Runbook to fixed')
        : null,
      opts.onRecheck ? h('button.vs-btn', { onClick: opts.onRecheck }, 'Check again') : null)
    : null;

  put(clear(root), 
    h(`header.vs-head.is-${v.summary.verdict}`, {},
      h('h2', {}, verdictLine(v)),
      headActions),
    sourcesLine,
    h('div.vs-main', {},
      h('div.vs-left', {}, graphBox, stepper),
      h('div.vs-right', {}, v.check.findings.length ? findingsList : h('p.vs-ok', {}, 'No findings.'), detail)),
    h('section.vs-section', {}, h('h3', {}, 'Invariants'), invList),
    unparsed,
    attach,
    h('p.vs-foot', {}, `Contract ${v.contractHash.slice(0, 16)}. Checked by an explicit-state model checker; no language model decides the verdict.`));

  if (errors[0]) select(errors[0]); else draw();
  return { stop };
}
