(() => {
  // static/ui/src/bridge-stub.js
  var off = () => {
    throw new Error("Not available in the local preview.");
  };
  var invoke = off;
  var requestTeamworkGraph = off;
  var showFlag = () => {
  };
  var router = { open: async () => {
  }, navigate: async () => {
  } };
  var view = { getContext: off, theme: { enable: async () => {
  } } };

  // static/ui/src/api.js
  var preview = typeof window !== "undefined" && window.__VERISPEC_PREVIEW__;
  async function call(name, payload = {}) {
    const r = preview ? await preview.invoke(name, payload) : await invoke(name, payload);
    if (!r?.ok) throw new Error(r?.error || "VeriSpec did not answer. Reload the page and try again.");
    return r.data;
  }
  var getContext = () => preview ? preview.context : view.getContext();
  var enableTheme = () => preview ? Promise.resolve() : view.theme.enable().catch(() => {
  });
  var openUrl = (url) => preview ? window.open(url, "_blank") : router.open(url).catch(() => {
  });
  var flag = (title, description, type = "success") => {
    if (preview) return console.log("[flag]", title, description);
    try {
      showFlag({ id: `vs-${Date.now()}`, title, description, type, isAutoDismiss: true });
    } catch {
    }
  };
  async function linkedPagesFromGraph(cloudId, pageId) {
    if (preview || !cloudId || !pageId) return { ids: [], source: "none" };
    const query = `query VeriSpecLinkedPages($id: ID!) {
    confluencePageLinkedConfluencePages(id: $id, first: 25) {
      edges { node { ... on ConfluencePage { id title } } }
    }
  }`;
    try {
      const res = await requestTeamworkGraph(query, { id: `ari:cloud:confluence:${cloudId}:page/${pageId}` });
      if (res?.errors?.length) return { ids: [], source: "error", error: res.errors[0]?.message };
      const ids = /* @__PURE__ */ new Set();
      const walk = (o) => {
        if (!o || typeof o !== "object") return;
        if (typeof o.id === "string") {
          const m = /page\/(\d+)$/.exec(o.id) || /^(\d+)$/.exec(o.id);
          if (m && m[1] !== String(pageId)) ids.add(m[1]);
        }
        Object.values(o).forEach(walk);
      };
      walk(res?.data);
      return { ids: [...ids], source: "teamwork-graph" };
    } catch (e) {
      return { ids: [], source: "error", error: e.message };
    }
  }

  // static/ui/src/dom.js
  function h(tag, props = {}, ...children) {
    const [name, ...classes] = tag.split(".");
    const n = document.createElement(name || "div");
    if (classes.length) n.className = classes.join(" ");
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = [n.className, v].filter(Boolean).join(" ");
      else if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "style" && typeof v === "object") Object.assign(n.style, v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    append(n, children);
    return n;
  }
  function append(n, children) {
    for (const c of children.flat(Infinity)) {
      if (c == null || c === false) continue;
      n.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return n;
  }
  var clear = (n) => {
    while (n.firstChild) n.removeChild(n.firstChild);
    return n;
  };
  var plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  function ago(iso) {
    if (!iso) return "";
    const s = Math.round((Date.now() - new Date(iso).getTime()) / 1e3);
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    return new Date(iso).toLocaleDateString();
  }
  var put = (n, ...children) => append(n, children);

  // static/ui/src/graph.js
  var SVG = "http://www.w3.org/2000/svg";
  var NODE_H = 32;
  var GAP_Y = 22;
  var GAP_X = 74;
  var PAD = 28;
  var textWidth = (s) => 22 + String(s).length * 7.4;
  function layout(graph) {
    var _a;
    const names = graph.nodes.map((n) => n.name);
    const initial = graph.nodes.find((n) => n.initial)?.name || names[0];
    const out = new Map(names.map((n) => [n, /* @__PURE__ */ new Set()]));
    const inn = new Map(names.map((n) => [n, /* @__PURE__ */ new Set()]));
    for (const e of graph.edges) if (e.from !== e.to && out.has(e.from) && out.has(e.to)) {
      out.get(e.from).add(e.to);
      inn.get(e.to).add(e.from);
    }
    const depth = /* @__PURE__ */ new Map([[initial, 0]]);
    const queue = [initial];
    while (queue.length) {
      const n = queue.shift();
      for (const m of out.get(n) || []) if (!depth.has(m)) {
        depth.set(m, depth.get(n) + 1);
        queue.push(m);
      }
    }
    const maxD = Math.max(0, ...depth.values());
    for (const n of names) if (!depth.has(n)) depth.set(n, maxD + 1);
    const layers = [];
    for (const n of names) (layers[_a = depth.get(n)] || (layers[_a] = [])).push(n);
    const pos = /* @__PURE__ */ new Map();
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
    const labelWidth = (s) => String(s).length * 6.2 + 30;
    const gaps = layers.map(() => GAP_X);
    const verbs = /* @__PURE__ */ new Map();
    for (const e of graph.edges) {
      const a = depth.get(e.from);
      const b = depth.get(e.to);
      if (a === void 0 || b !== a + 1) continue;
      const k = `${e.from}>${e.to}`;
      if (!verbs.has(k)) verbs.set(k, { d: a, list: [] });
      if (!verbs.get(k).list.includes(e.verb)) verbs.get(k).list.push(e.verb);
    }
    for (const { d, list } of verbs.values()) gaps[d] = Math.max(gaps[d], labelWidth(list.join(", ")));
    const nodes = /* @__PURE__ */ new Map();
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
    const groups = /* @__PURE__ */ new Map();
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
      const x12 = a.x + a.w;
      const y12 = a.y + a.h / 2;
      const x22 = b.x;
      const y22 = b.y + b.h / 2;
      const dx = Math.max(30, (x22 - x12) / 2);
      return { d: `M ${x12} ${y12} C ${x12 + dx} ${y12 + bend}, ${x22 - dx} ${y22 + bend}, ${x22} ${y22}`, mx: (x12 + x22) / 2, my: (y12 + y22) / 2 + bend * 0.75 };
    }
    const x1 = a.x + a.w / 2;
    const y1 = a.y + a.h;
    const x2 = b.x + b.w / 2;
    const y2 = b.y + b.h;
    const drop = 40 + Math.abs(x2 - x1) * 0.12 + bend;
    return { d: `M ${x1} ${y1} C ${x1} ${y1 + drop}, ${x2} ${y2 + drop}, ${x2} ${y2}`, mx: (x1 + x2) / 2, my: Math.max(y1, y2) + drop * 0.75 };
  }
  var el = (name, attrs = {}, text) => {
    const n = document.createElementNS(SVG, name);
    for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  };
  function renderGraph(lay, highlight = {}, { onEdge, onNode } = {}) {
    const svg = el("svg", { viewBox: `0 0 ${lay.width} ${lay.height}`, class: "vs-graph", role: "img", "aria-label": "State machine" });
    const defs = el("defs");
    for (const id of ["arrow", "arrow-hot", "arrow-done"]) {
      const m = el("marker", { id: `vs-${id}`, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" });
      m.appendChild(el("path", { d: "M 0 0 L 10 5 L 0 10 z", class: `vs-${id}` }));
      defs.appendChild(m);
    }
    svg.appendChild(defs);
    const steps = highlight.path || [];
    const stepOf = (g) => steps.findIndex((s, i) => `${s.from}>${s.to}` === g.key && i === highlight.active);
    const visited = (g) => steps.some((s, i) => `${s.from}>${s.to}` === g.key && i <= (highlight.active ?? -1));
    const bends = /* @__PURE__ */ new Map();
    const edgesLayer = el("g");
    const labelsLayer = el("g");
    const showLabels = lay.edges.length <= 16;
    for (const g of lay.edges) {
      const a = lay.nodes.get(g.from);
      const b = lay.nodes.get(g.to);
      if (!a || !b) continue;
      const pairKey = [g.from, g.to].sort().join("|");
      const n = bends.get(pairKey) || 0;
      bends.set(pairKey, n + 1);
      const { d, mx, my } = edgePath(a, b, n * 18);
      const hot = stepOf(g) >= 0;
      const done = !hot && visited(g);
      const unfired = g.edges.every((e) => !e.fired);
      const cls = `vs-edge${hot ? " is-hot" : ""}${done ? " is-done" : ""}${unfired ? " is-dead" : ""}`;
      const p = el("path", { d, class: cls, "marker-end": `url(#vs-${hot ? "arrow-hot" : done ? "arrow-done" : "arrow"})` });
      const title = el("title", {}, g.edges.map((e) => `${e.roles.join(" or ")} can ${e.verb}${e.guard ? ` when ${e.guard}` : ""}${e.fired ? "" : " (never fires)"}`).join("\n"));
      p.appendChild(title);
      const hit = el("path", { d, class: "vs-edge-hit", tabindex: onEdge ? 0 : null });
      hit.appendChild(title.cloneNode(true));
      if (onEdge) {
        hit.addEventListener("click", () => onEdge(g));
        hit.addEventListener("keydown", (ev) => ev.key === "Enter" && onEdge(g));
      }
      edgesLayer.append(p, hit);
      if (showLabels || hot) {
        const label = g.edges.map((e) => e.verb).filter((v, i, arr) => arr.indexOf(v) === i).join(", ");
        labelsLayer.appendChild(el("text", { x: mx, y: my - 4, class: `vs-edge-label${hot ? " is-hot" : ""}`, "text-anchor": "middle" }, label));
      }
    }
    svg.append(edgesLayer, labelsLayer);
    const pathStates = /* @__PURE__ */ new Map();
    if (steps.length) {
      pathStates.set(steps[0].from, [0]);
      steps.forEach((s, i) => {
        if (i <= (highlight.active ?? -1)) pathStates.set(s.to, [...pathStates.get(s.to) || [], i + 1]);
      });
    }
    for (const node of lay.nodes.values()) {
      const bad = highlight.bad === node.name && (highlight.active ?? -1) >= steps.length - 1;
      const here = steps.length && (highlight.active ?? -1) >= 0 ? steps[highlight.active].to === node.name : steps.length && highlight.active === -1 && steps[0].from === node.name;
      const cls = [
        "vs-node",
        node.initial && "is-initial",
        node.final && "is-final",
        !node.reachable && "is-unreachable",
        node.deadlock && "is-deadlock",
        here && "is-here",
        bad && "is-bad",
        highlight.focus === node.name && "is-focus"
      ].filter(Boolean).join(" ");
      const g = el("g", { class: cls, transform: `translate(${node.x} ${node.y})`, tabindex: onNode ? 0 : null });
      g.appendChild(el("title", {}, `${node.name}${node.initial ? " (initial)" : ""}${node.final ? " (final)" : ""}${!node.reachable ? " (unreachable)" : ""}${node.deadlock ? " (deadlock)" : ""}`));
      if (node.final) g.appendChild(el("rect", { x: -4, y: -4, width: node.w + 8, height: node.h + 8, rx: node.h / 2 + 4, class: "vs-node-ring" }));
      g.appendChild(el("rect", { width: node.w, height: node.h, rx: node.h / 2, class: "vs-node-body" }));
      g.appendChild(el("text", { x: node.w / 2, y: node.h / 2 + 4.5, "text-anchor": "middle", class: "vs-node-text" }, node.name));
      const nums = pathStates.get(node.name);
      if (nums) {
        const label = nums.length > 2 ? `${nums[0]}\u2026${nums.at(-1)}` : nums.join(",");
        const bw = 10 + label.length * 6.5;
        g.appendChild(el("rect", { x: node.w - bw / 2 - 4, y: -11, width: bw, height: 18, rx: 9, class: "vs-step-badge" }));
        g.appendChild(el("text", { x: node.w - 4, y: 2, "text-anchor": "middle", class: "vs-step-badge-text" }, label));
      }
      if (node.initial) g.appendChild(el("path", { d: `M -22 ${node.h / 2} L -6 ${node.h / 2}`, class: "vs-edge", "marker-end": "url(#vs-arrow)" }));
      if (onNode) {
        g.addEventListener("click", () => onNode(node));
        g.addEventListener("keydown", (ev) => ev.key === "Enter" && onNode(node));
      }
      svg.appendChild(g);
    }
    return svg;
  }

  // static/ui/src/replay.js
  var reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  function verdictLine(v) {
    const s = v.summary;
    if (s.verdict === "verified") return `Every invariant holds in all ${v.check.stats.states} reachable states`;
    if (s.verdict === "invalid") return "This spec does not type-check yet";
    if (s.verdict === "incomplete") return `No problems found in the first ${v.check.stats.states} states, but the check stopped early`;
    return `${plural(s.errors, "problem")} in this spec`;
  }
  var pageLink = (c, ctx, label) => c?.url ? h("a", { href: c.url, onClick: (e) => {
    e.preventDefault();
    openUrl(c.url);
  } }, label) : h("span", {}, label);
  function citation(c, ctx) {
    if (!c) return null;
    return h(
      "figure.vs-cite",
      {},
      h("blockquote", {}, c.quote),
      h("figcaption", {}, pageLink(c, ctx, c.pageTitle || "Spec page"), c.block != null ? `, paragraph ${c.block}` : "", c.origin === "rovo" ? ", formalized by Rovo" : "")
    );
  }
  function varsDiff(step) {
    const changed = Object.keys(step.vars || {}).filter((k) => step.vars[k] !== step.varsBefore?.[k]);
    if (!changed.length) return null;
    return h("p.vs-vars", {}, ...changed.map((k) => h("code", {}, `${k}: ${step.varsBefore[k]} \u2192 ${step.vars[k]}`)));
  }
  function mountSpecView(root2, v, ctx, opts = {}) {
    const state = { finding: null, step: -1, timer: null };
    const lay = layout(v.check.graph);
    const errors = v.check.findings.filter((f) => f.severity === "error");
    const graphBox = h("div.vs-graph-box");
    const stepper = h("section.vs-stepper", { "aria-live": "polite" });
    const findingsList = h("ol.vs-findings", { "aria-label": "Findings" });
    const detail = h("div.vs-detail");
    function draw() {
      const f = state.finding;
      const steps = f?.trace?.steps || [];
      const svg = renderGraph(lay, {
        path: steps,
        active: state.step,
        bad: f?.trace ? steps.at(-1)?.to : null,
        focus: f && !f.trace ? f.state || (f.kind === "unreachable" ? /^(\S+)/.exec(f.title)?.[1] : null) : null
      }, {
        onNode: (n) => {
          const hit = v.check.findings.find((x) => x.state === n.name || x.kind === "unreachable" && x.title.startsWith(n.name));
          if (hit) select(hit);
        }
      });
      clear(graphBox).appendChild(svg);
      drawStepper();
    }
    function stop() {
      clearInterval(state.timer);
      state.timer = null;
    }
    function go(i) {
      const n = state.finding?.trace?.steps.length || 0;
      state.step = Math.max(-1, Math.min(n - 1, i));
      draw();
    }
    function play() {
      if (state.timer) {
        stop();
        drawStepper();
        return;
      }
      if (state.step >= state.finding.trace.steps.length - 1) state.step = -1;
      if (reduceMotion()) {
        go(state.finding.trace.steps.length - 1);
        return;
      }
      state.timer = setInterval(() => {
        if (state.step >= state.finding.trace.steps.length - 1) {
          stop();
          drawStepper();
          return;
        }
        go(state.step + 1);
      }, 1100);
      go(state.step + 1);
    }
    function drawStepper() {
      clear(stepper);
      const f = state.finding;
      if (!f) {
        put(stepper, h("p.vs-muted", {}, errors.length ? "Pick a finding to replay its counterexample." : "Nothing to replay. Click a state or rule to see where it comes from."));
        return;
      }
      if (!f.trace) {
        put(stepper, h("p.vs-muted", {}, "This finding has no counterexample to replay."));
        return;
      }
      const steps = f.trace.steps;
      const last = steps.length - 1;
      const controls = h(
        "div.vs-controls",
        {},
        h("button.vs-btn", { onClick: () => {
          stop();
          go(-1);
        }, disabled: state.step === -1, "aria-label": "Back to start" }, "Start"),
        h("button.vs-btn", { onClick: () => {
          stop();
          go(state.step - 1);
        }, disabled: state.step === -1 }, "Previous"),
        h("button.vs-btn.vs-primary", { onClick: play }, state.timer ? "Pause" : state.step >= last ? "Replay" : "Play"),
        h("button.vs-btn", { onClick: () => {
          stop();
          go(state.step + 1);
        }, disabled: state.step >= last }, "Next"),
        h("span.vs-step-count", {}, state.step < 0 ? `Start: ${f.trace.start.state}` : `Step ${state.step + 1} of ${steps.length}`)
      );
      put(stepper, controls);
      if (state.step < 0) {
        put(stepper, h("p", {}, `A new ${v.entity} starts in `, h("strong", {}, f.trace.start.state), ". ", `The shortest path to the problem takes ${plural(steps.length, "step")}.`));
        return;
      }
      const s = steps[state.step];
      put(
        stepper,
        h("p.vs-step-title", {}, h("strong", {}, s.role), ` can ${s.verb}: `, h("span.vs-state", {}, s.from), " \u2192 ", h("span.vs-state", {}, s.to)),
        varsDiff(s),
        citation(s.cite, ctx)
      );
      if (state.step === last && (f.kind === "invariant" || f.kind === "privilege")) {
        const inv = v.check.invariants.find((i) => i.id === f.invariantId);
        put(stepper, h(
          "div.vs-breaks",
          {},
          h("p", {}, h("strong", {}, `${f.invariantId} breaks here.`), " ", inv?.text || ""),
          citation(inv?.cite, ctx)
        ));
      }
    }
    function select(f) {
      stop();
      state.finding = f;
      state.step = f.trace ? -1 : -1;
      [...findingsList.children].forEach((li) => li.classList.toggle("is-selected", li.dataset.id === f.id));
      drawDetail();
      draw();
    }
    function drawDetail() {
      clear(detail);
      const f = state.finding;
      if (!f) return;
      put(detail, h("h3", {}, f.title), h("p", {}, f.message));
      if (f.cites?.length > 1) put(detail, h("p.vs-muted", {}, "These paragraphs conflict:"), ...f.cites.map((c) => citation(c, ctx)));
      else if (f.cites?.length) put(detail, citation(f.cites[0], ctx));
      if (opts.canFile && f.severity === "error") put(detail, blockerForm(f));
    }
    function blockerForm(f) {
      const box = h("div.vs-blocker");
      const open = h("button.vs-btn.vs-danger", { onClick: async () => {
        put(clear(box), h("p.vs-muted", {}, "Loading Jira projects\u2026"));
        let projects = [];
        try {
          projects = await call("listProjects");
        } catch (e) {
          put(clear(box), h("p.vs-error", {}, e.message));
          return;
        }
        if (!projects.length) {
          put(clear(box), h("p.vs-error", {}, "You cannot create issues in any Jira project on this site."));
          return;
        }
        const select2 = h("select", { id: "vs-project" }, ...projects.map((p) => h("option", { value: p.key }, `${p.name} (${p.key})`)));
        const blocks = h("input", { id: "vs-blocks", placeholder: "e.g. SHOP-42", autocomplete: "off", size: 12 });
        const submit = h("button.vs-btn.vs-danger", { type: "submit" }, "Create blocker");
        const status = h("p.vs-muted", { "aria-live": "polite" });
        let unlinkedWarned = false;
        blocks.addEventListener("input", () => {
          unlinkedWarned = false;
        });
        const form = h(
          "form.vs-form",
          { onSubmit: async (e) => {
            e.preventDefault();
            if (!blocks.value.trim() && !unlinkedWarned) {
              unlinkedWarned = true;
              status.textContent = "No blocks issue entered, so this blocker will not be linked to any issue. Type the issue key it blocks, or click Create blocker again to file it unlinked.";
              status.className = "vs-error";
              return;
            }
            submit.disabled = true;
            status.textContent = "Creating the issue\u2026";
            try {
              const r = await call("fileBlocker", { pageId: v.rootPageId, findingId: f.id, projectKey: select2.value, blocksIssueKey: blocks.value.trim().toUpperCase() || void 0 });
              const url = `${ctx.siteUrl || ""}/browse/${r.key}`;
              put(clear(box), h(
                "p.vs-ok",
                {},
                "Filed ",
                h("a", { href: url, onClick: (ev) => {
                  ev.preventDefault();
                  openUrl(url);
                } }, r.key),
                r.linked && !String(r.linked).startsWith("not") ? `, blocking ${r.linked}.` : ".",
                r.linked && String(r.linked).startsWith("not") ? ` ${r.linked}.` : ""
              ));
              flag(`Filed ${r.key}`, f.title);
            } catch (err) {
              status.textContent = err.message;
              status.className = "vs-error";
              submit.disabled = false;
            }
          } },
          h("label", { for: "vs-project" }, "Project"),
          select2,
          h("label", { for: "vs-blocks" }, "Blocks issue (optional, link is skipped when empty)"),
          blocks,
          submit,
          status
        );
        put(clear(box), form);
        select2.focus();
      } }, "File contradiction blocker in Jira");
      put(box, open);
      return box;
    }
    for (const f of v.check.findings) {
      const li = h(
        `li.vs-finding.is-${f.severity}`,
        { "data-id": f.id },
        h("button", { onClick: () => select(f) }, h("span.vs-finding-title", {}, f.title), h("span.vs-finding-msg", {}, f.message))
      );
      put(findingsList, li);
    }
    const via = v.sources.length > 1 ? v.discovered?.teamworkGraph > 0 ? " (via Teamwork Graph)" : " (via page links)" : "";
    const sourcesLine = h(
      "p.vs-sources",
      {},
      "Checked ",
      ...v.sources.flatMap((s, i) => [i ? i === v.sources.length - 1 ? " and " : ", " : "", pageLink(s, ctx, s.title)]),
      `${via}. ${v.check.stats.states} reachable configurations, ${v.check.stats.transitions} transitions, ${v.check.complete ? "every one explored" : "stopped at the budget"} in ${v.check.stats.ms} ms.${v.checkedAt ? ` Last checked ${ago(v.checkedAt)}.` : ""}`
    );
    const invList = h("ul.vs-invariants", {}, ...v.check.invariants.map((i) => h(
      `li.is-${i.status}`,
      {},
      h("span.vs-chip", {}, i.status),
      h("span", {}, h("strong", {}, i.id), ` ${i.text}`)
    )));
    const unparsed = v.unparsed?.length ? h(
      "details.vs-unparsed",
      {},
      h("summary", {}, `${plural(v.unparsed.length, "sentence")} could not be formalized`),
      h("p.vs-muted", {}, "These read like requirements but are not in the model, so nothing above covers them. Reword them in the VeriSpec patterns, or ask the VeriSpec Formalizer agent in Rovo to formalize them with verbatim citations."),
      h("ul", {}, ...v.unparsed.map((u) => h("li", {}, h("q", {}, u.text), h("span.vs-muted", {}, ` ${u.cite?.pageTitle || ""}: ${u.reason}`))))
    ) : null;
    const attach = opts.canAttach ? (() => {
      const input = h("input", { id: "vs-issue", placeholder: "e.g. SHOP-42", autocomplete: "off", size: 12 });
      const status = h("span.vs-muted", { "aria-live": "polite" });
      const attachBtn = h("button.vs-btn", { type: "submit", disabled: true }, "Attach");
      input.addEventListener("input", () => {
        attachBtn.disabled = !input.value.trim();
      });
      return h("form.vs-attach", { onSubmit: async (e) => {
        e.preventDefault();
        if (!input.value.trim()) {
          status.textContent = "Give a Jira issue key, for example SHOP-42.";
          status.className = "vs-error";
          return;
        }
        status.textContent = "Attaching\u2026";
        try {
          const r = await call("attachToIssue", { pageId: v.rootPageId, issueKey: input.value.trim().toUpperCase() });
          status.textContent = `Attached to ${r.issueKey}. Its Done gate now follows this spec.`;
          status.className = "vs-ok";
        } catch (err) {
          status.textContent = err.message;
          status.className = "vs-error";
        }
      } }, h("label", { for: "vs-issue" }, "Attach this contract to a Jira issue"), input, attachBtn, status);
    })() : null;
    const headActions = opts.onRecheck || opts.onToggleDemo && v.demo ? h(
      "div.vs-head-actions",
      {},
      opts.onToggleDemo && v.demo ? h(
        "button.vs-btn",
        { onClick: () => opts.onToggleDemo(v.demo.variant === "fixed" ? "buggy" : "fixed") },
        v.demo.variant === "fixed" ? "Switch Runbook to buggy" : "Switch Runbook to fixed"
      ) : null,
      opts.onRecheck ? h("button.vs-btn", { onClick: opts.onRecheck }, "Check again") : null
    ) : null;
    put(
      clear(root2),
      h(
        `header.vs-head.is-${v.summary.verdict}`,
        {},
        h("h2", {}, verdictLine(v)),
        headActions
      ),
      sourcesLine,
      h(
        "div.vs-main",
        {},
        h("div.vs-left", {}, graphBox, stepper),
        h("div.vs-right", {}, v.check.findings.length ? findingsList : h("p.vs-ok", {}, "No findings."), detail)
      ),
      h("section.vs-section", {}, h("h3", {}, "Invariants"), invList),
      unparsed,
      attach,
      h("p.vs-foot", {}, `Contract ${v.contractHash.slice(0, 16)}. Checked by an explicit-state model checker; no language model decides the verdict.`)
    );
    if (errors[0]) select(errors[0]);
    else draw();
    return { stop };
  }

  // static/ui/src/panel.js
  async function mountPanel(root2, ctx) {
    const issueKey = ctx.extension?.issue?.key;
    put(clear(root2), h("p.vs-muted", {}, "Loading VeriSpec\u2026"));
    let s;
    try {
      s = await call("issueState", { issueKey });
    } catch (e) {
      put(clear(root2), h("p.vs-error", {}, e.message));
      return;
    }
    const reload = () => mountPanel(root2, ctx);
    if (!s.contract) {
      const input = h("input", { id: "vs-page", placeholder: "Confluence page link", autocomplete: "off" });
      const status = h("p.vs-muted", { "aria-live": "polite" });
      const btn = h("button.vs-btn.vs-primary", { type: "submit" }, "Link spec");
      put(clear(root2), h(
        "section.vs-empty",
        {},
        h("h2", {}, "Link the spec this issue implements"),
        h("p", {}, "VeriSpec model-checks the Confluence spec, then requires a passing Verification Receipt for it before this issue can move to Done."),
        h("form.vs-form", { onSubmit: async (e) => {
          e.preventDefault();
          btn.disabled = true;
          status.className = "vs-muted";
          status.textContent = "Reading and checking the spec\u2026";
          try {
            const pageId = (/\/pages\/(\d+)/.exec(input.value) || /^(\d+)$/.exec(input.value.trim()) || [])[1];
            const linked = pageId ? await linkedPagesFromGraph(ctx.cloudId, pageId) : { ids: [] };
            await call("linkSpec", { issueKey, pageRef: input.value.trim(), linkedPageIds: linked.ids });
            reload();
          } catch (err) {
            status.className = "vs-error";
            status.textContent = `${err.message} You can also attach the contract from the VeriSpec macro on the Confluence page.`;
            btn.disabled = false;
          }
        } }, h("label", { for: "vs-page" }, "Spec page"), input, btn, status)
      ));
      return;
    }
    const c = s.contract;
    const r = s.receipt;
    const gate = h(
      `section.vs-gate.is-${s.gate.allowed ? "open" : "closed"}`,
      {},
      h("h2", {}, s.gate.allowed ? "Ready for Done" : "Done is blocked"),
      h("p", {}, s.gate.reason.replace(/^VeriSpec:\s*/, ""))
    );
    const receipt = r ? h(
      `section.vs-receipt.is-${r.status}${r.stale ? ".is-stale" : ""}`,
      {},
      h("p.vs-receipt-score", {}, h("span.vs-big", {}, `${r.passed}/${r.total}`), h("span", {}, r.status === "accepted" ? " properties proven" : " properties passed")),
      h(
        "dl",
        {},
        h("dt", {}, "Signature"),
        h("dd", {}, r.signatureValid ? `${r.signature.alg}, valid` : "Invalid. Do not trust this receipt."),
        h("dt", {}, "Contract"),
        h("dd", {}, r.stale ? "An older version of the spec. Run the tests again." : h("code", {}, r.contractHash.slice(0, 16))),
        r.commit ? [h("dt", {}, "Commit"), h("dd", {}, h("code", {}, String(r.commit).slice(0, 12)), r.repository ? ` in ${r.repository}` : "")] : null,
        r.agent ? [h("dt", {}, "Run by"), h("dd", {}, r.agent)] : null,
        r.coverage ? [h("dt", {}, "Coverage"), h("dd", {}, `${r.coverage.configurations} spec states, ${r.coverage.commandsTried} commands, ${r.coverage.randomWalks} random walks${r.witnessesChecked ? `, ${r.witnessesChecked} witnesses replayed` : ""}`)] : null,
        h("dt", {}, "Issued"),
        h("dd", {}, ago(r.issuedAt))
      ),
      r.reasons?.length ? h("ul.vs-reasons", {}, ...r.reasons.slice(0, 6).map((x) => h("li", {}, x))) : null
    ) : h("section.vs-receipt.is-none", {}, h("p", {}, "No Verification Receipt yet. A coding agent can fetch the contract and tests through the VeriSpec MCP server, or a developer can download the tests below."));
    const graphHolder = h("div");
    const testsHolder = h("div");
    const toggleGraph = h("button.vs-btn", { onClick: async () => {
      if (graphHolder.firstChild) {
        clear(graphHolder);
        toggleGraph.textContent = "Show state machine";
        return;
      }
      put(graphHolder, h("p.vs-muted", {}, "Loading\u2026"));
      try {
        const view2 = await call("contractView", { issueKey });
        if (!view2) {
          put(clear(graphHolder), h("p.vs-muted", {}, "Recheck the spec to load the state machine."));
          return;
        }
        mountSpecView(clear(graphHolder), view2, ctx, {});
        toggleGraph.textContent = "Hide state machine";
      } catch (e) {
        put(clear(graphHolder), h("p.vs-error", {}, e.message));
      }
    } }, "Show state machine");
    const recheck = h("button.vs-btn", { onClick: async () => {
      recheck.disabled = true;
      recheck.textContent = "Checking\u2026";
      try {
        await call("recheckIssue", { issueKey });
        reload();
      } catch (e) {
        recheck.textContent = "Check spec again";
        recheck.disabled = false;
        testsHolder.replaceChildren(h("p.vs-error", {}, e.message));
      }
    } }, "Check spec again");
    const tests = (lang) => h("button.vs-btn", { onClick: async () => {
      put(clear(testsHolder), h("p.vs-muted", {}, "Generating\u2026"));
      try {
        const t = await call("propertyTests", { issueKey, language: lang });
        put(
          clear(testsHolder),
          h("p", {}, `Save both files, fill in the adapter, then run `, h("code", {}, t.run), ". Submit the output with the submit_proof_receipt tool."),
          ...t.files.map((f) => h(
            "details.vs-file",
            {},
            h("summary", {}, f.path, h("span.vs-muted", {}, ` ${f.note}`)),
            h("textarea", { readonly: true, rows: 14, spellcheck: "false", onFocus: (e) => e.target.select() }, f.content)
          ))
        );
      } catch (e) {
        put(clear(testsHolder), h("p.vs-error", {}, e.message));
      }
    } }, lang === "python" ? "Python tests" : "JavaScript tests");
    put(
      clear(root2),
      gate,
      receipt,
      h(
        "section.vs-section",
        {},
        h("h3", {}, "Spec contract"),
        h(
          "p",
          {},
          c.specUrl ? h("a", { href: c.specUrl, onClick: (e) => {
            e.preventDefault();
            openUrl(c.specUrl);
          } }, c.specTitle) : c.specTitle,
          `: ${c.verdict === "verified" ? "verified" : c.verdict}, ${c.summary.proven}/${c.summary.invariants} invariants proven, ${plural(c.properties.length, "property", "properties")} to test.`
        ),
        h("ul.vs-invariants", {}, ...c.ir.invariants.map((i) => h("li", {}, h("strong", {}, i.id), ` ${i.text}`))),
        h("div.vs-row", {}, recheck, toggleGraph, tests("javascript"), tests("python")),
        testsHolder,
        graphHolder
      ),
      s.history?.length > 1 ? h(
        "details.vs-section",
        {},
        h("summary", {}, "Earlier receipts"),
        h("ul.vs-history", {}, ...s.history.slice(1).map((x) => h("li", {}, `${x.passed}/${x.total} ${x.status}`, x.commit ? `, ${String(x.commit).slice(0, 8)}` : "", `, ${ago(x.issuedAt)}`)))
      ) : null,
      h("p.vs-foot", {}, `Coding agents: connect the VeriSpec MCP server and call get_formal_contract with ${s.issue.key}.`)
    );
  }

  // static/ui/src/dashboard.js
  var issueLink = (key, ctx) => {
    const url = `${ctx.siteUrl || ""}/browse/${key}`;
    return h("a", { href: url, onClick: (e) => {
      e.preventDefault();
      openUrl(url);
    } }, key);
  };
  var specLink = (url, title) => url ? h("a", { href: url, onClick: (e) => {
    e.preventDefault();
    openUrl(url);
  } }, title) : h("span", {}, title);
  function receiptBadge(row) {
    const r = row.receipt;
    if (!r) return h("span.vs-chip", {}, "No receipt");
    if (r.stale) return h("span.vs-chip.is-warn", {}, `Stale (${r.passed}/${r.total})`);
    if (r.status === "accepted" && r.signatureValid) return h("span.vs-chip.is-proof", {}, `${r.passed}/${r.total} proven`);
    return h("span.vs-chip.is-bad", {}, `${r.passed}/${r.total} rejected`);
  }
  async function mountDashboard(root2, ctx) {
    const projectKey = ctx.extension?.project?.key || "";
    const load = async () => {
      put(clear(root2), h("p.vs-muted", {}, "Loading VeriSpec project dashboard\u2026"));
      let d;
      try {
        d = await call("projectDashboard", { projectKey });
      } catch (e) {
        put(clear(root2), h("p.vs-error", {}, e.message), h("button.vs-btn", { onClick: load }, "Try again"));
        return;
      }
      const s = d.summary;
      const head = h(
        "header.vs-head.is-verified",
        {},
        h("h2", {}, `VeriSpec \xB7 ${d.projectKey}`),
        h("div.vs-head-actions", {}, h("button.vs-btn", { onClick: load }, "Refresh"))
      );
      const kpis = h(
        "div.vs-kpis",
        {},
        h(
          "div.vs-kpi",
          {},
          h("span.vs-kpi-num", {}, String(s.specs)),
          h("span.vs-kpi-label", {}, `${plural(s.specs, "checked spec").replace(/^\d+\s+/, "")} (${s.verifiedSpecs} verified)`)
        ),
        h(
          "div.vs-kpi.is-ok",
          {},
          h("span.vs-kpi-num", {}, String(s.readyIssues)),
          h("span.vs-kpi-label", {}, "Ready for Done")
        ),
        h(
          `div.vs-kpi${s.blockedIssues ? ".is-bad" : ""}`,
          {},
          h("span.vs-kpi-num", {}, String(s.blockedIssues)),
          h("span.vs-kpi-label", {}, "Blocked on proof")
        ),
        h(
          `div.vs-kpi${s.blockers ? ".is-warn" : ""}`,
          {},
          h("span.vs-kpi-num", {}, String(s.blockers)),
          h("span.vs-kpi-label", {}, "Contradiction blockers")
        )
      );
      if (!d.specs.length && !d.blockers.length) {
        put(clear(root2), head, kpis, h(
          "section.vs-empty",
          {},
          h("h3", {}, "No specs linked to this project yet"),
          h("p", {}, "Insert the /VeriSpec macro on a Confluence spec page (or click Load sample demo) and attach its contract to an issue in this project, or link a Confluence spec directly from any issue\u2019s VeriSpec panel.")
        ));
        return;
      }
      const specCards = d.specs.map((sp) => {
        const verdictCls = sp.verdict === "verified" ? "is-proof" : sp.verdict === "incomplete" ? "is-warn" : "is-bad";
        const rows = sp.issues.map((row) => {
          const recheckBtn = h("button.vs-btn", { onClick: async () => {
            recheckBtn.disabled = true;
            recheckBtn.textContent = "Checking\u2026";
            try {
              await call("recheckIssue", { issueKey: row.issueKey });
              flag(`Rechecked ${row.issueKey}`, sp.specTitle);
              load();
            } catch (err) {
              flag("Recheck failed", err.message, "error");
              recheckBtn.disabled = false;
              recheckBtn.textContent = "Recheck";
            }
          } }, "Recheck");
          return h(
            "tr",
            {},
            h("td", {}, issueLink(row.issueKey, ctx), row.summary ? h("span.vs-muted", {}, ` ${row.summary}`) : null),
            h("td", {}, receiptBadge(row)),
            h("td", {}, h(`span.vs-chip.${row.gate.allowed ? "is-ok" : "is-bad"}`, {}, row.gate.allowed ? "Open" : "Blocked")),
            h("td", {}, row.receipt?.issuedAt ? ago(row.receipt.issuedAt) : "\u2014"),
            h("td.vs-td-right", {}, recheckBtn)
          );
        });
        return h(
          "article.vs-spec-card",
          {},
          h(
            "div.vs-spec-card-head",
            {},
            h(
              "div",
              {},
              h("h3", {}, specLink(sp.specUrl, sp.specTitle)),
              h(
                "p.vs-muted",
                {},
                `${sp.proven}/${sp.invariants} invariants proven \xB7 contract `,
                h("code", {}, sp.contractHash.slice(0, 12)),
                sp.blockers.length ? ` \xB7 ${plural(sp.blockers.length, "blocker")} filed` : ""
              )
            ),
            h(`span.vs-chip.${verdictCls}`, {}, sp.verdict)
          ),
          h(
            "table.vs-table",
            {},
            h("thead", {}, h(
              "tr",
              {},
              h("th", {}, "Issue"),
              h("th", {}, "Receipt"),
              h("th", {}, "Done gate"),
              h("th", {}, "Last receipt"),
              h("th", {}, "")
            )),
            h("tbody", {}, ...rows)
          )
        );
      });
      const blockersSection = d.blockers.length ? h(
        "section.vs-section",
        {},
        h("h3", {}, "Filed contradiction blockers"),
        h("ul.vs-blockers", {}, ...d.blockers.map((b) => h(
          "li",
          {},
          issueLink(b.key, ctx),
          " ",
          h("strong", {}, b.findingTitle || b.summary),
          b.specTitle ? h("span.vs-muted", {}, ` \xB7 ${b.specTitle}`) : null,
          b.blocksIssueKey ? h("span.vs-muted", {}, " \xB7 blocks ", issueLink(b.blocksIssueKey, ctx)) : null,
          b.createdAt ? h("span.vs-muted", {}, ` \xB7 ${ago(b.createdAt)}`) : null
        )))
      ) : null;
      put(
        clear(root2),
        head,
        kpis,
        d.specs.length ? h("section.vs-section", {}, h("h3", {}, "Checked specs"), ...specCards) : null,
        blockersSection,
        h("p.vs-foot", {}, "Live verdicts and signed Verification Receipts read directly from Forge app storage.")
      );
    };
    await load();
  }

  // static/ui/src/main.js
  var root = document.getElementById("root");
  async function macro(ctx) {
    const pageId = ctx.extension?.content?.id;
    const loadDemo = async () => {
      put(clear(root), h("p.vs-muted", {}, "Creating Fulfillment Runbook and loading Billing Policy v2 onto this page\u2026"));
      try {
        const v = await call("loadDemoSpecs", { pageId });
        flag("Sample demo loaded", "Fulfillment Runbook created and linked. Refresh Confluence to view the seeded page body.");
        render(v);
      } catch (e) {
        put(clear(root), h("p.vs-error", {}, e.message), h("button.vs-btn", { onClick: () => run(true) }, "Back"));
      }
    };
    const toggleDemo = async (variant) => {
      put(clear(root), h("p.vs-muted", {}, variant === "fixed" ? "Updating Fulfillment Runbook to the fixed version and re-checking\u2026" : "Switching Fulfillment Runbook back to the buggy version and re-checking\u2026"));
      try {
        const v = await call("toggleDemoRunbook", { pageId, variant });
        flag("Runbook updated", variant === "fixed" ? "Fulfillment Runbook switched to the fixed version." : "Fulfillment Runbook switched to the buggy version.");
        render(v);
      } catch (e) {
        put(clear(root), h("p.vs-error", {}, e.message), h("button.vs-btn", { onClick: () => run(true) }, "Back"));
      }
    };
    const render = (v) => {
      const empty = !v?.ir?.states?.length && !v?.ir?.events?.length;
      if (empty) {
        put(clear(root), h(
          "section.vs-empty",
          {},
          h("h2", {}, "No VeriSpec model on this page yet"),
          h("p", {}, "Write state-machine rules on this page and click Check again, or load the built-in sample onto this page (Billing Policy v2 + linked Fulfillment Runbook) to try VeriSpec end to end."),
          h(
            "div.vs-row",
            {},
            h("button.vs-btn.vs-primary", { onClick: loadDemo }, "Load sample demo"),
            h("button.vs-btn", { onClick: () => run(true) }, "Check again")
          )
        ));
        return;
      }
      mountSpecView(root, v, ctx, {
        canFile: true,
        canAttach: true,
        onRecheck: () => run(true),
        onToggleDemo: v.demo ? (nextVariant) => toggleDemo(nextVariant) : null
      });
    };
    const run = async (fresh) => {
      put(clear(root), h("p.vs-muted", {}, fresh ? "Reading the spec and its linked pages, then checking every reachable state\u2026" : "Loading the last check\u2026"));
      try {
        let v = fresh ? null : await call("cachedAnalysis", { pageId }).catch(() => null);
        if (!v) {
          const linked = await linkedPagesFromGraph(ctx.cloudId, pageId);
          v = await call("analyzePage", { pageId, linkedPageIds: linked.ids });
          v.graphSource = linked.source;
        }
        render(v);
      } catch (e) {
        put(clear(root), h("p.vs-error", {}, e.message), h("button.vs-btn", { onClick: () => run(true) }, "Try again"));
      }
    };
    run(false);
  }
  (async () => {
    await enableTheme();
    const ctx = await getContext();
    const type = ctx.extension?.type || ctx.moduleKey || "";
    if (/projectPage|dashboard/i.test(type) || ctx.extension?.project && !ctx.extension?.issue) await mountDashboard(root, ctx);
    else if (/issuePanel/.test(type) || ctx.extension?.issue) await mountPanel(root, ctx);
    else await macro(ctx);
  })();
})();
