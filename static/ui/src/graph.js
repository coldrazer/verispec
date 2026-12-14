// Layered state-graph layout and SVG rendering (no dependencies).

const SVG = 'http://www.w3.org/2000/svg';
const NODE_H = 32;
const GAP_Y = 22;
const GAP_X = 74;
const PAD = 28;

const textWidth = (s) => 22 + String(s).length * 7.4;

export function layout(graph) {
  const names = graph.nodes.map((n) => n.name);
  const initial = graph.nodes.find((n) => n.initial)?.name || names[0];
  const out = new Map(names.map((n) => [n, new Set()]));
  const inn = new Map(names.map((n) => [n, new Set()]));
  for (const e of graph.edges) if (e.from !== e.to && out.has(e.from) && out.has(e.to)) { out.get(e.from).add(e.to); inn.get(e.to).add(e.from); }

  const depth = new Map([[initial, 0]]);
  const queue = [initial];
  while (queue.length) {
    const n = queue.shift();
    for (const m of out.get(n) || []) if (!depth.has(m)) { depth.set(m, depth.get(n) + 1); queue.push(m); }
  }
  const maxD = Math.max(0, ...depth.values());
  for (const n of names) if (!depth.has(n)) depth.set(n, maxD + 1);

  const layers = [];
  for (const n of names) (layers[depth.get(n)] ||= []).push(n);
  const pos = new Map();
  const place = () => layers.forEach((layer) => layer.forEach((n, i) => pos.set(n, i - (layer.length - 1) / 2)));
  place();
  for (let sweep = 0; sweep < 3; sweep++) {
    for (const layer of layers.slice(1)) {
      const bary = (n) => {
        const ps = [...inn.get(n)].filter((p) => depth.get(p) < depth.get(n));
        return ps.length ? ps.reduce((a, p) => a + pos.get(p), 0) / ps.length : pos.get(n);
      };
      layer.sort((a, b) => bary(a) - bary(b));
    }
    place();
  }

  // Leave room between two columns for the longest edge label that sits between them.
  const labelWidth = (s) => String(s).length * 6.2 + 30;
  const gaps = layers.map(() => GAP_X);
  const verbs = new Map();
  for (const e of graph.edges) {
    const a = depth.get(e.from); const b = depth.get(e.to);
    if (a === undefined || b !== a + 1) continue;
    const k = `${e.from}>${e.to}`;
    if (!verbs.has(k)) verbs.set(k, { d: a, list: [] });
    if (!verbs.get(k).list.includes(e.verb)) verbs.get(k).list.push(e.verb);
  }
  for (const { d, list } of verbs.values()) gaps[d] = Math.max(gaps[d], labelWidth(list.join(', ')));

  const nodes = new Map();
  let x = PAD;
  const tallest = Math.max(...layers.map((l) => l.length));
  const height = PAD * 2 + tallest * NODE_H + (tallest - 1) * GAP_Y + 30;
  for (const layer of layers) {
    const w = Math.max(...layer.map(textWidth));
    const span = layer.length * NODE_H + (layer.length - 1) * GAP_Y;
    layer.forEach((n, i) => {
      const meta = graph.nodes.find((g) => g.name === n);
      nodes.set(n, { ...meta, x: x + (w - textWidth(n)) / 2, y: (height - span) / 2 + i * (NODE_H + GAP_Y), w: textWidth(n), h: NODE_H, depth: depth.get(n) });
    });
    x += w + gaps[layers.indexOf(layer)];
  }

  const groups = new Map();
  for (const e of graph.edges) {
    const k = `${e.from}>${e.to}`;
    if (!groups.has(k)) groups.set(k, { key: k, from: e.from, to: e.to, edges: [] });
    groups.get(k).edges.push(e);
  }
  return { nodes, edges: [...groups.values()], width: x - gaps[layers.length - 1] + PAD, height };
}

function edgePath(a, b, bend) {
  if (a === b) {
    const cx = a.x + a.w / 2;
    return { d: `M ${cx - 12} ${a.y} C ${cx - 26} ${a.y - 34}, ${cx + 26} ${a.y - 34}, ${cx + 12} ${a.y}`, mx: cx, my: a.y - 30 };
  }
  const forward = b.depth > a.depth;
  if (forward) {
    const x1 = a.x + a.w; const y1 = a.y + a.h / 2;
    const x2 = b.x; const y2 = b.y + b.h / 2;
    const dx = Math.max(30, (x2 - x1) / 2);
    return { d: `M ${x1} ${y1} C ${x1 + dx} ${y1 + bend}, ${x2 - dx} ${y2 + bend}, ${x2} ${y2}`, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 + bend * 0.75 };
  }
  // Backward or same-layer edges arc underneath.
  const x1 = a.x + a.w / 2; const y1 = a.y + a.h;
  const x2 = b.x + b.w / 2; const y2 = b.y + b.h;
  const drop = 40 + Math.abs(x2 - x1) * 0.12 + bend;
  return { d: `M ${x1} ${y1} C ${x1} ${y1 + drop}, ${x2} ${y2 + drop}, ${x2} ${y2}`, mx: (x1 + x2) / 2, my: Math.max(y1, y2) + drop * 0.75 };
}

const el = (name, attrs = {}, text) => {
  const n = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
};

// highlight: { path: [{from,to,step}], active: index, bad: stateName, focus: stateName }
export function renderGraph(lay, highlight = {}, { onEdge, onNode } = {}) {
  const svg = el('svg', { viewBox: `0 0 ${lay.width} ${lay.height}`, class: 'vs-graph', role: 'img', 'aria-label': 'State machine' });
  const defs = el('defs');
  for (const id of ['arrow', 'arrow-hot', 'arrow-done']) {
    const m = el('marker', { id: `vs-${id}`, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
    m.appendChild(el('path', { d: 'M 0 0 L 10 5 L 0 10 z', class: `vs-${id}` }));
    defs.appendChild(m);
  }
  svg.appendChild(defs);

  const steps = highlight.path || [];
  const stepOf = (g) => steps.findIndex((s, i) => `${s.from}>${s.to}` === g.key && i === highlight.active);
  const visited = (g) => steps.some((s, i) => `${s.from}>${s.to}` === g.key && i <= (highlight.active ?? -1));
  const bends = new Map();
  const edgesLayer = el('g');
  const labelsLayer = el('g');
  const showLabels = lay.edges.length <= 16;
  for (const g of lay.edges) {
    const a = lay.nodes.get(g.from); const b = lay.nodes.get(g.to);
    if (!a || !b) continue;
    const pairKey = [g.from, g.to].sort().join('|');
    const n = bends.get(pairKey) || 0; bends.set(pairKey, n + 1);
    const { d, mx, my } = edgePath(a, b, n * 18);
    const hot = stepOf(g) >= 0;
    const done = !hot && visited(g);
    const unfired = g.edges.every((e) => !e.fired);
    const cls = `vs-edge${hot ? ' is-hot' : ''}${done ? ' is-done' : ''}${unfired ? ' is-dead' : ''}`;
    const p = el('path', { d, class: cls, 'marker-end': `url(#vs-${hot ? 'arrow-hot' : done ? 'arrow-done' : 'arrow'})` });
    const title = el('title', {}, g.edges.map((e) => `${e.roles.join(' or ')} can ${e.verb}${e.guard ? ` when ${e.guard}` : ''}${e.fired ? '' : ' (never fires)'}`).join('\n'));
    p.appendChild(title);
    const hit = el('path', { d, class: 'vs-edge-hit', tabindex: onEdge ? 0 : null });
    hit.appendChild(title.cloneNode(true));
    if (onEdge) { hit.addEventListener('click', () => onEdge(g)); hit.addEventListener('keydown', (ev) => ev.key === 'Enter' && onEdge(g)); }
    edgesLayer.append(p, hit);
    if (showLabels || hot) {
      const label = g.edges.map((e) => e.verb).filter((v, i, arr) => arr.indexOf(v) === i).join(', ');
      labelsLayer.appendChild(el('text', { x: mx, y: my - 4, class: `vs-edge-label${hot ? ' is-hot' : ''}`, 'text-anchor': 'middle' }, label));
    }
  }
  svg.append(edgesLayer, labelsLayer);

  const pathStates = new Map();
  if (steps.length) {
    pathStates.set(steps[0].from, [0]);
    steps.forEach((s, i) => { if (i <= (highlight.active ?? -1)) pathStates.set(s.to, [...(pathStates.get(s.to) || []), i + 1]); });
  }
  for (const node of lay.nodes.values()) {
    const bad = highlight.bad === node.name && (highlight.active ?? -1) >= steps.length - 1;
    const here = steps.length && (highlight.active ?? -1) >= 0 ? steps[highlight.active].to === node.name : steps.length && highlight.active === -1 && steps[0].from === node.name;
    const cls = ['vs-node', node.initial && 'is-initial', node.final && 'is-final', !node.reachable && 'is-unreachable',
      node.deadlock && 'is-deadlock', here && 'is-here', bad && 'is-bad', highlight.focus === node.name && 'is-focus'].filter(Boolean).join(' ');
    const g = el('g', { class: cls, transform: `translate(${node.x} ${node.y})`, tabindex: onNode ? 0 : null });
    g.appendChild(el('title', {}, `${node.name}${node.initial ? ' (initial)' : ''}${node.final ? ' (final)' : ''}${!node.reachable ? ' (unreachable)' : ''}${node.deadlock ? ' (deadlock)' : ''}`));
    if (node.final) g.appendChild(el('rect', { x: -4, y: -4, width: node.w + 8, height: node.h + 8, rx: node.h / 2 + 4, class: 'vs-node-ring' }));
    g.appendChild(el('rect', { width: node.w, height: node.h, rx: node.h / 2, class: 'vs-node-body' }));
    g.appendChild(el('text', { x: node.w / 2, y: node.h / 2 + 4.5, 'text-anchor': 'middle', class: 'vs-node-text' }, node.name));
    const nums = pathStates.get(node.name);
    if (nums) {
      const label = nums.length > 2 ? `${nums[0]}…${nums.at(-1)}` : nums.join(',');
      const bw = 10 + label.length * 6.5;
      g.appendChild(el('rect', { x: node.w - bw / 2 - 4, y: -11, width: bw, height: 18, rx: 9, class: 'vs-step-badge' }));
      g.appendChild(el('text', { x: node.w - 4, y: 2, 'text-anchor': 'middle', class: 'vs-step-badge-text' }, label));
    }
    if (node.initial) g.appendChild(el('path', { d: `M -22 ${node.h / 2} L -6 ${node.h / 2}`, class: 'vs-edge', 'marker-end': 'url(#vs-arrow)' }));
    if (onNode) { g.addEventListener('click', () => onNode(node)); g.addEventListener('keydown', (ev) => ev.key === 'Enter' && onNode(node)); }
    svg.appendChild(g);
  }
  return svg;
}
