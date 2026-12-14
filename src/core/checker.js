// VeriSpec explicit-state model checker.
//
// Breadth-first exploration of every reachable (state, variables, history)
// configuration. Because the search is breadth-first, the first violation
// found for any property is a shortest counterexample. No randomness, no LLM:
// the same spec always gives the same verdict and the same traces.

import { evaluate } from './expr.js';

const DEFAULTS = { maxStates: 200000, maxMs: 15000 };
const art = (w) => `${/^[aeiou]/i.test(String(w)) ? 'an' : 'a'} ${w}`;

export function modelCheck(model, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const t0 = Date.now();
  const varNames = model.vars.map((v) => v.name);
  const onceIndex = new Map(model.onceStates.map((s, i) => [s, i]));
  const bit = (s) => (onceIndex.has(s) ? 1 << onceIndex.get(s) : 0);
  const finals = model.finals;

  const always = model.invariants.filter((i) => i.ast);
  const onlyRoles = model.invariants.filter((i) => i.kind === 'only_roles');

  const toVars = (v) => {
    const o = {};
    varNames.forEach((n, i) => { o[n] = v[i]; });
    return o;
  };
  const keyOf = (s, v, h) => `${s}|${v.join(',')}|${h}`;
  const envOf = (node) => ({
    state: node.s,
    vars: toVars(node.v),
    once: (name) => (node.h & bit(name)) !== 0,
  });

  const nodes = new Map();
  const parent = new Map();
  const initV = model.vars.map((v) => v.init);
  const initNode = { s: model.initial, v: initV, h: bit(model.initial), depth: 0 };
  const initKey = keyOf(initNode.s, initNode.v, initNode.h);
  nodes.set(initKey, initNode);
  const queue = [initKey];

  const seenStates = new Set([model.initial]);
  const firedRules = new Set();
  const invViolations = new Map();
  const roleViolations = new Map();
  const findings = [];
  const deadlockStates = new Set();
  const finalExitRules = new Set();
  const conflictPairs = new Set();
  const rangeRules = new Set();
  let transitions = 0;
  let maxDepth = 0;
  let complete = true;

  const traceTo = (key, lastStep) => {
    const steps = [];
    let k = key;
    while (parent.has(k)) {
      const p = parent.get(k);
      steps.push(p.step);
      k = p.from;
    }
    steps.reverse();
    if (lastStep) steps.push(lastStep);
    return {
      start: { state: model.initial, vars: toVars(initV) },
      steps,
      path: [model.initial, ...steps.map((s) => s.to)],
    };
  };

  const checkInvariantsAt = (key, node) => {
    for (const inv of always) {
      if (invViolations.has(inv.id)) continue;
      if (!evaluate(inv.ast, envOf(node))) invViolations.set(inv.id, traceTo(key));
    }
  };
  checkInvariantsAt(initKey, initNode);

  let qi = 0;
  while (qi < queue.length) {
    if (nodes.size >= opts.maxStates || Date.now() - t0 > opts.maxMs) { complete = false; break; }
    const key = queue[qi++];
    const node = nodes.get(key);
    const env = envOf(node);
    const enabled = [];

    for (const ev of model.events) {
      if (!ev.from.includes(node.s)) continue;
      if (ev.guardAst && !evaluate(ev.guardAst, env)) continue;
      const nv = node.v.slice();
      let outOfRange = null;
      for (const fx of ev.effectsAst) {
        const idx = varNames.indexOf(fx.var);
        const val = evaluate(fx.ast, env);
        const spec = model.vars[idx];
        if (spec.type === 'int' && (val < spec.min || val > spec.max)) outOfRange = { var: fx.var, val, spec };
        nv[idx] = val;
      }
      for (const role of ev.roles) {
        enabled.push({ ev, role, nv, outOfRange });
      }
    }

    if (!enabled.length && !finals.has(node.s) && !deadlockStates.has(node.s)) {
      deadlockStates.add(node.s);
      const stateDecl = model.ir.states.find((s) => s.name === node.s);
      findings.push({
        kind: 'deadlock', severity: 'error',
        title: `Deadlock: ${model.entity} gets stuck in ${node.s}`,
        message: `${node.s} is reachable, is not a final state, and no rule lets anyone move ${art(model.entity)} out of it.`,
        cites: [stateDecl?.cite].filter(Boolean),
        trace: traceTo(key),
        state: node.s,
      });
    }

    // Two rules that fire on the same event, for the same role, from the same
    // configuration but disagree on the outcome are contradictory.
    const groups = new Map();
    for (const t of enabled) {
      const g = `${t.ev.verb}|${t.role}`;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(t);
    }
    for (const list of groups.values()) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const a = list[i], b = list[j];
          if (a.ev.id === b.ev.id) continue;
          const sameOutcome = a.ev.to === b.ev.to && a.nv.join(',') === b.nv.join(',');
          const pair = [a.ev.id, b.ev.id].sort().join('~');
          if (sameOutcome || conflictPairs.has(pair)) continue;
          conflictPairs.add(pair);
          findings.push({
            kind: 'conflict', severity: 'error',
            title: `Contradictory rules for "${a.ev.verb}" from ${node.s}`,
            message: `When ${art(a.role)} tries to ${a.ev.verb} ${art(node.s)} ${model.entity}, one rule sends it to ${a.ev.to} and another sends it to ${b.ev.to}.`,
            cites: [a.ev.cite, b.ev.cite].filter(Boolean),
            trace: traceTo(key),
            rules: [a.ev.id, b.ev.id],
          });
        }
      }
    }

    for (const t of enabled) {
      const { ev, role, nv } = t;
      transitions++;
      firedRules.add(ev.id);
      const nh = node.h | bit(ev.to);
      const step = {
        rule: ev.id, verb: ev.verb, role, from: node.s, to: ev.to,
        varsBefore: toVars(node.v), vars: toVars(nv), cite: ev.cite || null,
      };

      if (t.outOfRange && !rangeRules.has(ev.id)) {
        rangeRules.add(ev.id);
        findings.push({
          kind: 'range', severity: 'error',
          title: `Rule pushes ${t.outOfRange.var} out of its declared range`,
          message: `"${ev.id}" sets ${t.outOfRange.var} to ${t.outOfRange.val}, outside ${t.outOfRange.spec.min}..${t.outOfRange.spec.max}.`,
          cites: [ev.cite, t.outOfRange.spec.cite].filter(Boolean),
          trace: traceTo(key, step),
        });
      }

      if (finals.has(node.s) && !finalExitRules.has(ev.id)) {
        finalExitRules.add(ev.id);
        const finalDecl = model.ir.finals.find((f) => f.name === node.s);
        findings.push({
          kind: 'conflict', severity: 'error',
          title: `A rule moves ${art(model.entity)} out of final state ${node.s}`,
          message: `${node.s} is declared final, but "${ev.verb}" lets ${art(role)} move it to ${ev.to}.`,
          cites: [finalDecl?.cite, ev.cite].filter(Boolean),
          trace: traceTo(key, step),
          rules: [ev.id],
        });
      }

      for (const inv of onlyRoles) {
        if (roleViolations.has(inv.id)) continue;
        if (ev.verb.toLowerCase() === String(inv.verb).toLowerCase() && !inv.roles.includes(role)) {
          roleViolations.set(inv.id, traceTo(key, step));
        }
      }

      if (t.outOfRange) continue; // out-of-range configurations are errors, not explored further
      const nk = keyOf(ev.to, nv, nh);
      if (nodes.has(nk)) continue;
      const nn = { s: ev.to, v: nv, h: nh, depth: node.depth + 1 };
      nodes.set(nk, nn);
      parent.set(nk, { from: key, step });
      seenStates.add(ev.to);
      if (nn.depth > maxDepth) maxDepth = nn.depth;
      checkInvariantsAt(nk, nn);
      queue.push(nk);
    }
  }

  const invariants = model.invariants.map((inv) => {
    const trace = invViolations.get(inv.id) || roleViolations.get(inv.id) || null;
    return {
      id: inv.id, kind: inv.kind, text: inv.text, cite: inv.cite || null,
      expr: inv.exprText || null, verb: inv.verb, roles: inv.roles,
      status: trace ? 'violated' : complete ? 'proven' : 'bounded',
      trace,
    };
  });

  for (const inv of invariants) {
    if (inv.status !== 'violated') continue;
    const last = inv.trace.steps[inv.trace.steps.length - 1];
    const ruleCite = last?.cite;
    const isRole = inv.kind === 'only_roles';
    findings.unshift({
      kind: isRole ? 'privilege' : 'invariant', severity: 'error',
      title: isRole
        ? `Privilege bypass: ${last.role} can ${last.verb} (${inv.id})`
        : `${inv.id} can be violated`,
      message: isRole
        ? `${inv.id} says only ${inv.roles.join(' or ')} may ${inv.verb}, but ${art(last.role)} can do it after ${inv.trace.steps.length - 1} earlier step(s).`
        : `${inv.trace.path.join(' → ')} breaks ${inv.id}: “${inv.text}”`,
      cites: [inv.cite, ruleCite].filter(Boolean),
      trace: inv.trace,
      invariantId: inv.id,
    });
  }

  const unreachable = complete ? model.states.filter((s) => !seenStates.has(s)) : [];
  for (const s of unreachable) {
    const decl = model.ir.states.find((x) => x.name === s);
    findings.push({
      kind: 'unreachable', severity: 'warning',
      title: `${s} can never be reached`,
      message: `No sequence of allowed actions takes ${art(model.entity)} from ${model.initial} to ${s}.`,
      cites: [decl?.cite].filter(Boolean),
      state: s,
    });
  }
  if (complete) {
    for (const ev of model.events) {
      if (firedRules.has(ev.id)) continue;
      const fromReachable = ev.from.some((s) => seenStates.has(s));
      if (!fromReachable) continue;
      findings.push({
        kind: 'dead-rule', severity: 'warning',
        title: `Rule "${ev.verb}" can never fire`,
        message: `Its guard (${ev.guard || 'true'}) is never true in any reachable ${ev.from.join('/')} configuration.`,
        cites: [ev.cite].filter(Boolean),
        rules: [ev.id],
      });
    }
  }

  const order = { invariant: 0, privilege: 1, conflict: 2, deadlock: 3, range: 4, unreachable: 5, 'dead-rule': 6 };
  findings.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
  findings.forEach((f, i) => { f.id = `F${i + 1}`; });

  return {
    complete,
    stats: { states: nodes.size, transitions, depth: maxDepth, ms: Date.now() - t0 },
    invariants,
    findings,
    deadlockStates: [...deadlockStates],
    unreachableStates: unreachable,
    graph: {
      nodes: model.states.map((s) => ({
        name: s,
        initial: s === model.initial,
        final: finals.has(s),
        reachable: seenStates.has(s),
        deadlock: deadlockStates.has(s),
      })),
      edges: model.events.flatMap((ev) => ev.from.map((from) => ({
        id: `${ev.id}@${from}`, rule: ev.id, from, to: ev.to, verb: ev.verb,
        roles: ev.roles, guard: ev.guard || null, fired: firedRules.has(ev.id), cite: ev.cite || null,
      }))),
    },
  };
}
