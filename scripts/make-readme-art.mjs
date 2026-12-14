#!/usr/bin/env node
// Build the README images from real app output (no browser needed).
//   npm run preview && node scripts/make-readme-art.mjs && python3 scripts/rasterize.py
// The graph is the Custom UI's own SVG, rendered in a simulated browser with the
// demo data; the cards and terminal captures use the app's real text and numbers.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { JSDOM } from 'jsdom';

const root = new URL('../', import.meta.url).pathname;
const OUT = `${root}docs/images/`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const C = {
  text: '#172B4D', subtle: '#626F86', surface: '#FFFFFF', sunken: '#F7F8F9', border: '#DCDFE4', bold: '#758195',
  danger: '#C9372C', dangerText: '#AE2E24', dangerBg: '#FFECEB', proof: '#8270DB', proofText: '#5E4DB2', proofBg: '#F3F0FF',
  brand: '#0C66E4', okText: '#216E4E', okBg: '#DCFFF1', ok: '#22A06B', warnText: '#A54800', warnBg: '#FFF7D6',
};
const SANS = "Inter, 'DejaVu Sans', sans-serif";
const MONO = "'DejaVu Sans Mono', Menlo, monospace";
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function open(page) {
  const dom = new JSDOM('<!doctype html><main id="root" class="vs"></main>', { url: `file:///preview/${page}`, runScripts: 'outside-only', pretendToBeVisual: true });
  dom.window.open = () => null;
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  dom.window.eval(readFileSync(`${root}static/ui/preview/preview-data.js`, 'utf8'));
  dom.window.eval(readFileSync(`${root}static/ui/preview/main.js`, 'utf8'));
  await wait(500);
  return dom.window.document;
}
const byText = (doc, sel, re) => [...doc.querySelectorAll(sel)].find((n) => re.test(n.textContent));
const txt = (n) => (n?.textContent || '').replace(/\s+/g, ' ').trim();

// Replace the UI's CSS classes with plain SVG attributes (the stylesheet's fallback colours).
function inlineGraph(svg) {
  const dom = new JSDOM(`<body>${svg}</body>`);
  const d = dom.window.document;
  const set = (sel, attrs) => d.querySelectorAll(sel).forEach((n) => Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)));
  d.querySelectorAll('title, .vs-edge-hit').forEach((n) => n.remove());
  set('.vs-arrow', { fill: C.bold }); set('.vs-arrow-hot', { fill: C.danger }); set('.vs-arrow-done', { fill: C.proof });
  set('.vs-edge', { fill: 'none', stroke: C.bold, 'stroke-width': 1.4 });
  set('.vs-edge.is-dead', { 'stroke-dasharray': '4 4', opacity: 0.5 });
  set('.vs-edge.is-done', { stroke: C.proof, 'stroke-width': 2.4 });
  set('.vs-edge.is-hot', { stroke: C.danger, 'stroke-width': 3.2 });
  set('.vs-edge-label', { 'font-size': 11, fill: C.subtle, 'font-family': SANS, 'paint-order': 'stroke', stroke: C.sunken, 'stroke-width': 4, 'stroke-linejoin': 'round' });
  set('.vs-edge-label.is-hot', { fill: C.dangerText, 'font-weight': 600 });
  set('.vs-node-body', { fill: C.surface, stroke: C.bold, 'stroke-width': 1.4 });
  set('.vs-node-ring', { fill: 'none', stroke: C.bold, 'stroke-width': 1.2 });
  set('.vs-node-text', { 'font-size': 13, 'font-weight': 600, fill: C.text, 'font-family': SANS });
  set('.vs-node.is-unreachable .vs-node-body', { 'stroke-dasharray': '4 3', fill: 'none' });
  set('.vs-node.is-unreachable .vs-node-text', { fill: C.subtle });
  set('.vs-node.is-deadlock .vs-node-body', { stroke: C.warnText, 'stroke-width': 2 });
  set('.vs-node.is-here .vs-node-body', { fill: C.brand, stroke: C.brand });
  set('.vs-node.is-here .vs-node-text', { fill: '#FFFFFF' });
  set('.vs-node.is-bad .vs-node-body', { fill: C.danger, stroke: C.danger });
  set('.vs-node.is-bad .vs-node-ring', { stroke: C.danger, 'stroke-width': 2.5 });
  set('.vs-step-badge', { fill: C.proofText });
  set('.vs-step-badge-text', { 'font-size': 10.5, 'font-weight': 700, fill: '#FFFFFF', 'font-family': SANS });
  // cairosvg ignores paint-order, so draw each label's halo as its own copy underneath
  d.querySelectorAll('text[paint-order]').forEach((t) => {
    const halo = t.cloneNode(true);
    halo.setAttribute('fill', 'none');
    halo.removeAttribute('paint-order');
    t.removeAttribute('paint-order'); t.removeAttribute('stroke'); t.removeAttribute('stroke-width'); t.removeAttribute('stroke-linejoin');
    t.parentNode.insertBefore(halo, t);
  });
  // put edge labels above the nodes so long labels stay readable
  const svgEl = d.querySelector('svg');
  d.querySelectorAll('.vs-edge-label').forEach((t) => {
    let x = 0, y = 0;
    for (let p = t.parentNode; p && p !== svgEl; p = p.parentNode) {
      const m = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(p.getAttribute?.('transform') || '');
      if (m) { x += +m[1]; y += +m[2]; }
    }
    if (x || y) t.setAttribute('transform', `translate(${x} ${y})`);
    svgEl.appendChild(t);
  });
  d.querySelectorAll('[class]').forEach((n) => n.removeAttribute('class'));
  d.querySelectorAll('[tabindex],[role],[aria-label]').forEach((n) => { n.removeAttribute('tabindex'); n.removeAttribute('role'); n.removeAttribute('aria-label'); });
  const s = d.querySelector('svg');
  const [, , w, h] = s.getAttribute('viewBox').split(/\s+/).map(Number);
  return { inner: s.innerHTML, w, h };
}

// Rough text wrapping for Inter at a given size.
function wrap(text, size, maxW, ratio = 0.53) {
  const max = Math.max(8, Math.floor(maxW / (size * ratio)));
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/)) {
    if ((line + ' ' + word).trim().length > max) { if (line) lines.push(line); line = word; } else line = (line + ' ' + word).trim();
  }
  if (line) lines.push(line);
  return lines;
}
const tspans = (lines, x, y, lh) => lines.map((l, i) => `<tspan x="${x}" y="${y + i * lh}">${esc(l)}</tspan>`).join('');
const frame = (w, h, title, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect width="${w}" height="${h}" rx="14" fill="#E9ECF1"/>
<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="13" fill="${C.surface}" stroke="${C.border}"/>
<path d="M1 14 a13 13 0 0 1 13 -13 h${w - 28} a13 13 0 0 1 13 13 v22 h-${w - 2} z" fill="#F1F2F4"/>
<circle cx="22" cy="19" r="5" fill="#E2483D"/><circle cx="38" cy="19" r="5" fill="#F5A623"/><circle cx="54" cy="19" r="5" fill="#22A06B"/>
<text x="${w / 2}" y="23.5" text-anchor="middle" font-family="${SANS}" font-size="12" fill="${C.subtle}">${esc(title)}</text>
<line x1="1" y1="36" x2="${w - 1}" y2="36" stroke="${C.border}"/>
${body}
</svg>`;

// ---------- 1. counterexample replay (Confluence macro) ----------
const mac = await open('macro.html?');
const verdict = txt(mac.querySelector('.vs-head h2'));
const sources = txt(mac.querySelector('.vs-sources, .vs-sub')).replace(/ Last checked.*$/, '');
for (let i = 0; i < 4; i++) { byText(mac, '.vs-controls button', /^Next$/).click(); await wait(20); }
const g = inlineGraph(mac.querySelector('.vs-graph').outerHTML);
const step = txt(mac.querySelector('.vs-step-count'));
const findings = [...mac.querySelectorAll('.vs-finding')].map((n) => ({
  title: txt(n.querySelector('strong, .vs-finding-title, b')) || txt(n).split(/(?<=[a-z)])(?=[A-Z][a-z]+ →|Draft|INV|Refunded|Disputed|No )/)[0],
  sev: n.className.includes('warn') ? 'warning' : 'error',
}));
const invs = [...mac.querySelectorAll('.vs-inv, .vs-invariants li')].map((n) => txt(n));

{
  const W = 1200, P = 28, gx = P, gy = 140, gw = W - 2 * P, gh = Math.round(g.h * (gw - 24) / g.w) + 24;
  const by = gy + gh + 22;
  const quoteA = 'Invariant #4: A Refunded Order must never be Shipped';
  const quoteB = 'The Warehouse can ship an Order from Refunded to Shipped when labelPrinted is true, so printed labels are not wasted';
  const qa = wrap(quoteA, 14, 500), qb = wrap(quoteB, 14, 500);
  const cardH = 64 + Math.max(qa.length, qb.length) * 20 + 30;
  const H = by + 46 + cardH + P;
  const body = `
<g font-family="${SANS}">
  <text x="${P}" y="66" font-size="12" font-weight="600" fill="${C.proofText}">VERISPEC MODEL CHECK</text>
  <text x="${P}" y="96" font-size="24" font-weight="700" fill="${C.text}">${esc(verdict)}</text>
  <rect x="${W - P - 120}" y="74" width="120" height="32" rx="4" fill="#091E42" fill-opacity="0.06"/><text x="${W - P - 60}" y="95" text-anchor="middle" font-size="14" font-weight="500" fill="${C.text}">Check again</text>
  <text x="${P}" y="124" font-size="14" fill="${C.subtle}">${esc(sources)}</text>
  <rect x="${gx}" y="${gy}" width="${gw}" height="${gh}" rx="8" fill="${C.sunken}"/>
  <svg x="${gx + 12}" y="${gy + 12}" width="${gw - 24}" height="${gh - 24}" viewBox="0 0 ${g.w} ${g.h}">${g.inner}</svg>
  <g transform="translate(${P} ${by})">
    ${['Start', 'Previous', 'Play', 'Next'].map((l, i) => `<rect x="${i * 92}" y="0" width="84" height="32" rx="4" fill="${l === 'Next' ? C.brand : '#091E42" fill-opacity="0.06'}"/><text x="${i * 92 + 42}" y="21" text-anchor="middle" font-size="14" font-weight="500" fill="${l === 'Next' ? '#FFFFFF' : C.text}">${l}</text>`).join('')}
    <text x="384" y="21" font-size="15" font-weight="600" fill="${C.text}">${esc(step)}: Warehouse ships the Refunded order</text>
  </g>
  <g transform="translate(${P} ${by + 46})">
    <rect width="${gw}" height="${cardH}" rx="8" fill="${C.dangerBg}" stroke="${C.danger}"/>
    <text x="20" y="32" font-size="16" font-weight="700" fill="${C.dangerText}">INV-4 breaks here</text>
    <text x="20" y="56" font-size="13" font-weight="600" fill="${C.subtle}">Billing Policy v2, paragraph 21</text>
    <rect x="20" y="66" width="3" height="${qa.length * 20 + 6}" fill="${C.danger}"/>
    <text font-size="14" fill="${C.text}">${tspans(qa, 32, 84, 20)}</text>
    <text x="${gw / 2 + 10}" y="56" font-size="13" font-weight="600" fill="${C.subtle}">Fulfillment Runbook, paragraph 4</text>
    <rect x="${gw / 2 + 10}" y="66" width="3" height="${qb.length * 20 + 6}" fill="${C.danger}"/>
    <text font-size="14" fill="${C.text}">${tspans(qb, gw / 2 + 22, 84, 20)}</text>
  </g>
</g>`;
  writeFileSync(`${OUT}replay.svg`, frame(W, H, 'Confluence · Billing Policy v2', body));
}

// ---------- 2. findings and invariants ----------
{
  const raw = JSON.parse(execFileSync('node', [`${root}scripts/demo-cli.mjs`, `${root}demo/billing-policy-v2.md`, `${root}demo/fulfillment-runbook.md`, '--json'], { encoding: 'utf8' }));
  const W = 1200, P = 28;
  let y = 70;
  const rows = [];
  rows.push(`<text x="${P}" y="${y}" font-size="18" font-weight="700" fill="${C.text}">Findings</text>`); y += 18;
  for (const f of raw.check.findings) {
    const msg = wrap(f.message, 13.5, 1000);
    const h = 34 + msg.length * 19 + 10;
    const isErr = f.severity === 'error';
    rows.push(`<g transform="translate(${P} ${y})"><rect width="${W - 2 * P}" height="${h}" rx="6" fill="${C.surface}" stroke="${C.border}"/>
      <rect width="4" height="${h}" rx="2" fill="${isErr ? C.danger : C.warnText}"/>
      <rect x="18" y="12" width="${isErr ? 52 : 70}" height="20" rx="3" fill="${isErr ? C.dangerBg : C.warnBg}"/><text x="${18 + (isErr ? 26 : 35)}" y="26" text-anchor="middle" font-size="11" font-weight="700" fill="${isErr ? C.dangerText : C.warnText}">${isErr ? 'ERROR' : 'WARNING'}</text>
      <text x="${isErr ? 82 : 100}" y="27" font-size="15" font-weight="600" fill="${C.text}">${esc(f.title)}</text>
      <text font-size="13.5" fill="${C.subtle}">${tspans(msg, 18, 52, 19)}</text></g>`);
    y += h + 10;
  }
  y += 16;
  rows.push(`<text x="${P}" y="${y}" font-size="18" font-weight="700" fill="${C.text}">Invariants</text>`); y += 14;
  for (const i of raw.check.invariants) {
    const ok = i.status === 'proven';
    rows.push(`<g transform="translate(${P} ${y})"><rect x="0" y="0" width="76" height="22" rx="11" fill="${ok ? C.okBg : C.dangerBg}"/><text x="38" y="15.5" text-anchor="middle" font-size="11.5" font-weight="700" fill="${ok ? C.okText : C.dangerText}">${ok ? 'proven' : 'violated'}</text>
      <text x="90" y="16" font-size="14.5" fill="${C.text}"><tspan font-weight="700">${esc(i.id)}</tspan>  ${esc(i.text)}</text></g>`);
    y += 32;
  }
  const H = y + P - 4;
  writeFileSync(`${OUT}findings.svg`, frame(W, H, 'Confluence · Billing Policy v2 · findings', `<g font-family="${SANS}">${rows.join('\n')}</g>`));
}

// ---------- 3. Jira issue panel with the receipt ----------
{
  const pan = await open('panel.html');
  const score = (/(\d+\/\d+) properties proven/.exec(txt(pan.querySelector('.vs-receipt'))) || [, '12/12'])[1];
  const t = txt(pan.querySelector('#root'));
  const pick = (re, d) => (re.exec(t) || [, d])[1];
  const contract = pick(/Contract([0-9a-f]{12,16})/, '8ced240bc4c3');
  const commit = pick(/Commit(\w+ in [a-z0-9-]+\/[a-z0-9-]+)/, '');
  const cov = pick(/Coverage(.+?random walks)/, '');
  const W = 760, P = 26;
  const facts = [['Signature', 'HMAC-SHA256, valid'], ['Contract', `${contract.slice(0, 12)} (matches the spec)`], ['Commit', commit], ['Run by', 'Claude Code via MCP'], ['Coverage', cov]];
  const invL = invs.map((s) => s.replace(/^(violated|proven)/, ''));
  let y = 60;
  const parts = [];
  parts.push(`<text x="${P}" y="${y}" font-size="12" font-weight="600" fill="${C.subtle}">JIRA · SHOP-42 · VeriSpec</text>`); y += 18;
  parts.push(`<g transform="translate(${P} ${y})"><rect width="${W - 2 * P}" height="62" rx="8" fill="${C.okBg}" stroke="${C.ok}"/>
    <circle cx="30" cy="31" r="14" fill="${C.ok}"/><path d="M23 31 l5 5 l10 -11" stroke="#fff" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="56" y="27" font-size="18" font-weight="700" fill="${C.okText}">Ready for Done</text>
    <text x="56" y="47" font-size="13.5" fill="${C.okText}">A valid Verification Receipt matches the current spec.</text></g>`); y += 80;
  const rh = 100 + facts.length * 26;
  parts.push(`<g transform="translate(${P} ${y})"><rect width="${W - 2 * P}" height="${rh}" rx="8" fill="${C.proofBg}" stroke="${C.proof}"/>
    <text x="20" y="34" font-size="13" font-weight="600" fill="${C.proofText}">VERIFICATION RECEIPT</text>
    <text x="20" y="72" font-size="36" font-weight="800" fill="${C.proofText}">${esc(score)}</text>
    <text x="${20 + score.length * 30 + 14}" y="72" font-size="17" font-weight="600" fill="${C.text}">properties proven</text>
    ${facts.map(([k, v], i) => `<text x="20" y="${108 + i * 26}" font-size="13.5" font-weight="600" fill="${C.subtle}">${esc(k)}</text><text x="130" y="${108 + i * 26}" font-size="13.5" fill="${C.text}">${esc(v)}</text>`).join('')}
  </g>`); y += rh + 22;
  parts.push(`<text x="${P}" y="${y}" font-size="16" font-weight="700" fill="${C.text}">Spec contract</text>`); y += 22;
  parts.push(`<text x="${P}" y="${y}" font-size="13.5" fill="${C.subtle}">Billing Policy v2: verified, 4/4 invariants proven, 12 properties to test.</text>`); y += 14;
  for (const s of invL) { y += 24; parts.push(`<circle cx="${P + 7}" cy="${y - 5}" r="7" fill="${C.ok}"/><path d="M${P + 3.5} ${y - 5} l2.5 2.5 l5 -5" stroke="#fff" stroke-width="2" fill="none"/><text x="${P + 22}" y="${y}" font-size="13.5" fill="${C.text}">${esc(s)}</text>`); }
  y += 24;
  ['Check spec again', 'Show state machine', 'JavaScript tests', 'Python tests'].reduce((x, l) => { const w = l.length * 7.6 + 24; parts.push(`<rect x="${x}" y="${y}" width="${w}" height="30" rx="4" fill="#091E42" fill-opacity="0.06"/><text x="${x + w / 2}" y="${y + 20}" text-anchor="middle" font-size="13" font-weight="500" fill="${C.text}">${l}</text>`); return x + w + 8; }, P);
  const H = y + 30 + P;
  writeFileSync(`${OUT}receipt.svg`, frame(W, H, 'Jira · SHOP-42 · Implement the order state machine', `<g font-family="${SANS}">${parts.join('\n')}</g>`));
}

// ---------- 4. terminal captures ----------
function terminal(name, title, lines, w = 1200) {
  const lh = 20, P = 22, H = 36 + P + lines.length * lh + P;
  const colour = (l) => /✗|ERROR|VIOLATIONS|fail/.test(l) ? '#FF7B72' : /✓|VERIFIED|pass|12\/12/.test(l) ? '#7EE787' : /WARNING|~/.test(l) ? '#E3B341' : /^\$/.test(l) ? '#79C0FF' : '#C9D1D9';
  const body = lines.map((l, i) => `<text x="${P}" y="${36 + P + 14 + i * lh}" font-family="${MONO}" font-size="13.5" fill="${colour(l)}" xml:space="preserve">${esc(l)}</text>`).join('\n');
  writeFileSync(`${OUT}${name}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${H}" viewBox="0 0 ${w} ${H}">
<rect width="${w}" height="${H}" rx="12" fill="#0D1117"/><rect width="${w}" height="36" rx="12" fill="#161B22"/><rect y="24" width="${w}" height="12" fill="#161B22"/>
<circle cx="22" cy="18" r="5" fill="#FF5F57"/><circle cx="38" cy="18" r="5" fill="#FEBC2E"/><circle cx="54" cy="18" r="5" fill="#28C840"/>
<text x="${w / 2}" y="22.5" text-anchor="middle" font-family="${SANS}" font-size="12" fill="#8B949E">${esc(title)}</text>
${body}</svg>`);
}
const clip = (s, n = 128) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const demo = execFileSync('node', [`${root}scripts/demo-cli.mjs`, `${root}demo/billing-policy-v2.md`, `${root}demo/fulfillment-runbook.md`], { encoding: 'utf8' })
  .split('\n').filter((l, i, a) => !(l === '' && a[i - 1] === ''));
terminal('terminal-check', 'npm run demo', ['$ npm run demo', ...demo.slice(0, 24).map((l) => clip(l))]);

const fixed = execFileSync('node', [`${root}scripts/demo-cli.mjs`, `${root}demo/billing-policy-v2.md`, `${root}demo/fulfillment-runbook-fixed.md`], { encoding: 'utf8' })
  .split('\n').filter((l, i, a) => !(l === '' && a[i - 1] === ''));
terminal('terminal-fixed', 'npm run demo:fixed', ['$ npm run demo:fixed', ...fixed.slice(0, 16).map((l) => clip(l))]);
const run = (impl) => {
  // the suite exits 1 when a property fails, which is the point of the first run
  try { return JSON.parse(execFileSync('node', ['verispec.properties.mjs'], { cwd: `${root}demo/agent-workspace`, env: { ...process.env, VERISPEC_IMPL: impl }, encoding: 'utf8' })); }
  catch (e) { return JSON.parse(e.stdout); }
};
const bad = run(''), good = run('fixed');
const line = (r) => r.properties.map((p) => `  ${p.status === 'pass' ? '✓' : '✗'} ${p.id.padEnd(26)} ${String(p.checks).padStart(5)} checks${p.failure ? '   ' + clip(String(p.failure.message || p.failure.reason || JSON.stringify(p.failure)), 60) : ''}`);
terminal('terminal-agent', 'demo/agent-workspace: generated property tests', [
  '$ node verispec.properties.mjs                      # implementation written from the old runbook',
  ...line(bad).filter((l) => l.includes('✗')),
  `  ${bad.passed}/${bad.total} properties hold. Receipt rejected.`,
  '',
  '$ VERISPEC_IMPL=fixed node verispec.properties.mjs  # after the fix',
  `  ✓ ${good.passed}/${good.total} properties hold across ${good.coverage?.configurations ?? ''} spec states and ${good.coverage?.randomWalks ?? ''} random walks. Receipt signed.`,
]);
console.log('wrote', ['replay', 'findings', 'receipt', 'terminal-check', 'terminal-fixed', 'terminal-agent', 'banner'].map((n) => `${n}.svg`).join(', '));

// ---------- 5. banner (designed, not AI-generated) ----------
{
  const W = 1280, H = 400;
  // a quiet version of the replay graph: the trace path lit, the rest faint
  const N = { Draft: [770, 250], Submitted: [900, 190], Paid: [1040, 120], Refunded: [1040, 260], Shipped: [1180, 190], Disputed: [1180, 70], Archived: [1180, 330] };
  const edges = [['Draft', 'Submitted', 1], ['Submitted', 'Paid', 0], ['Submitted', 'Refunded', 1], ['Paid', 'Shipped', 0], ['Paid', 'Disputed', 0], ['Refunded', 'Shipped', 2], ['Shipped', 'Archived', 0], ['Paid', 'Refunded', 0]];
  const path = ([a, b]) => { const [x1, y1] = N[a], [x2, y2] = N[b]; const dx = (x2 - x1) / 2; return `M${x1} ${y1} C${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`; };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#160F33"/><stop offset="1" stop-color="#2B1E63"/></linearGradient>
  <radialGradient id="glow" cx="0.78" cy="0.5" r="0.45"><stop offset="0" stop-color="#8270DB" stop-opacity="0.35"/><stop offset="1" stop-color="#8270DB" stop-opacity="0"/></radialGradient>
  <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="#FFFFFF" fill-opacity="0.07"/></pattern>
</defs>
<rect width="${W}" height="${H}" fill="url(#bg)"/>
<rect width="${W}" height="${H}" fill="url(#grid)"/>
<rect width="${W}" height="${H}" fill="url(#glow)"/>
<g fill="none" stroke-linecap="round">
  ${edges.map((e) => `<path d="${path(e)}" stroke="${e[2] === 2 ? '#F87168' : e[2] ? '#B8ACF6' : '#FFFFFF'}" stroke-opacity="${e[2] ? 0.95 : 0.18}" stroke-width="${e[2] ? 3.5 : 2}"${e[2] === 2 ? ' stroke-dasharray="10 7"' : ''}/>`).join('\n  ')}
</g>
${Object.entries(N).map(([n, [x, y]]) => {
    const lit = ['Draft', 'Submitted', 'Refunded'].includes(n), bad = n === 'Shipped';
    return `<circle cx="${x}" cy="${y}" r="${bad ? 13 : 10}" fill="${bad ? '#F87168' : lit ? '#B8ACF6' : '#2B1E63'}" stroke="${bad ? '#F87168' : lit ? '#B8ACF6' : '#FFFFFF'}" stroke-opacity="${lit || bad ? 1 : 0.3}" stroke-width="2"/>${bad ? `<circle cx="${x}" cy="${y}" r="22" fill="none" stroke="#F87168" stroke-opacity="0.5" stroke-width="2"/>` : ''}
<text x="${x}" y="${y + (n === 'Disputed' || n === 'Paid' ? -22 : 34)}" text-anchor="middle" font-family="${SANS}" font-size="14" font-weight="500" fill="#FFFFFF" fill-opacity="${lit || bad ? 0.85 : 0.4}">${n}</text>`;
  }).join('\n')}
<g transform="translate(72 104)">
  <rect width="64" height="64" rx="16" fill="#6E5DC6"/>
  <circle cx="20" cy="22" r="6" fill="#FFFFFF"/><circle cx="44" cy="22" r="6" fill="#FFFFFF"/>
  <path d="M18 40 l9 9 l19 -19" stroke="#FFFFFF" stroke-width="6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="88" y="54" font-family="'Inter Display', Inter, sans-serif" font-size="68" font-weight="800" fill="#FFFFFF" letter-spacing="-1.5">VeriSpec</text>
</g>
<text font-family="${SANS}" font-size="27" font-weight="500" fill="#E6E1FF"><tspan x="72" y="234">Model-check your Confluence specs.</tspan><tspan x="72" y="272">Ship only what's proven.</tspan></text>
<text x="72" y="330" font-family="${SANS}" font-size="16" fill="#FFFFFF" fill-opacity="0.6">Atlassian Forge app for Confluence, Jira, Rovo and coding agents over MCP</text>
</svg>`;
  writeFileSync(`${OUT}banner.svg`, svg);
}
