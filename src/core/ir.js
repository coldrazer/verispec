// VeriSpec typed specification IR.
//
// {
//   version: 1,
//   entity: 'Order',
//   states:   [{ name, cite? }],
//   initial:  'Draft',  initialCite?
//   finals:   [{ name, cite? }],
//   roles:    [{ name, cite? }],
//   vars:     [{ name, type: 'bool'|'int', min?, max?, init, cite? }],
//   events:   [{ id, verb, from: [state], to: state, roles: [role], guard: string|null,
//                effects: [{ var, expr }], cite? }],
//   invariants: [{ id, kind: 'always'|'never_after'|'only_roles', text,
//                  expr?        (always)
//                  after?, state? (never_after: once in `after`, never in `state`)
//                  verb?, roles? (only_roles: only these roles may perform `verb`)
//                  cite? }],
//   sources:  [{ pageId, title, url, version }],
//   unparsed: [{ text, cite, reason }]
// }
//
// A citation is { pageId, pageTitle, url, block, localId?, quote }.

import { createHash } from 'node:crypto';
import { check, print, ExprError } from './expr.js';

export const SYSTEM_ROLE = 'System';

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

// The semantic part of a spec: what the model checker and generated tests
// depend on. Citations, prose and parse leftovers are excluded, so re-wording a
// paragraph without changing its meaning keeps the same contract hash.
export function semanticCore(ir) {
  return {
    entity: ir.entity,
    states: ir.states.map((s) => s.name).sort(),
    initial: ir.initial,
    finals: (ir.finals || []).map((s) => s.name).sort(),
    roles: (ir.roles || []).map((r) => r.name).sort(),
    vars: (ir.vars || []).map(({ name, type, min, max, init }) => ({ name, type, min, max, init }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    events: (ir.events || []).map(({ id, verb, from, to, roles, guard, effects }) => ({
      id, verb, from: [...from].sort(), to, roles: [...(roles || [])].sort(), guard: guard || null,
      effects: (effects || []).map(({ var: v, expr }) => ({ var: v, expr })),
    })),
    invariants: (ir.invariants || []).map(({ id, kind, expr, after, state, verb, roles }) => ({
      id, kind, expr, after, state, verb, roles: roles ? [...roles].sort() : undefined,
    })),
  };
}

export function contractHash(ir) {
  return sha256(canonical(semanticCore(ir)));
}

// Type-check an IR and build the executable model used by the checker.
// Never throws for spec problems: returns { model, errors }.
export function buildModel(ir) {
  const errors = [];
  const err = (message, cite) => errors.push({ message, cite: cite || null });
  const states = ir.states.map((s) => s.name);
  const stateSet = new Set(states);
  if (stateSet.size !== states.length) err('A state is declared twice.');
  if (!stateSet.has(ir.initial)) err(`Initial state "${ir.initial}" is not a declared state.`, ir.initialCite);
  const finals = new Set();
  for (const f of ir.finals || []) {
    if (!stateSet.has(f.name)) err(`Final state "${f.name}" is not a declared state.`, f.cite);
    else finals.add(f.name);
  }
  const roleSet = new Set((ir.roles || []).map((r) => r.name));
  roleSet.add(SYSTEM_ROLE);

  const varMap = new Map();
  const vars = [];
  for (const v of ir.vars || []) {
    if (varMap.has(v.name)) { err(`Variable "${v.name}" is declared twice.`, v.cite); continue; }
    if (stateSet.has(v.name) || v.name === 'state') { err(`Variable "${v.name}" clashes with a state name.`, v.cite); continue; }
    if (v.type !== 'bool' && v.type !== 'int') { err(`Variable "${v.name}" has unsupported type "${v.type}".`, v.cite); continue; }
    const spec = { name: v.name, type: v.type, init: v.init, cite: v.cite };
    if (v.type === 'int') {
      spec.min = Number.isInteger(v.min) ? v.min : 0;
      spec.max = Number.isInteger(v.max) ? v.max : 10;
      if (spec.max - spec.min > 1000) err(`Variable "${v.name}" has a range wider than 1000 values.`, v.cite);
      if (!Number.isInteger(v.init)) spec.init = spec.min;
    } else if (typeof v.init !== 'boolean') spec.init = false;
    varMap.set(v.name, spec);
    vars.push(spec);
  }
  const scope = { states: stateSet, vars: varMap };
  const onceStates = new Set();

  const compileExpr = (src, want, cite, where) => {
    try {
      const r = check(src, scope);
      if (want && r.type !== want) throw new ExprError(`expected a ${want}, got ${r.type}`);
      r.onceStates.forEach((s) => onceStates.add(s));
      return r.ast;
    } catch (e) {
      err(`${where}: ${e.message}`, cite);
      return null;
    }
  };

  const events = [];
  for (const e of ir.events || []) {
    const bad = [...e.from, e.to].filter((s) => !stateSet.has(s));
    if (bad.length) { err(`Rule "${e.id}" uses unknown state(s) ${bad.join(', ')}.`, e.cite); continue; }
    const roles = e.roles && e.roles.length ? e.roles : [SYSTEM_ROLE];
    const unknownRoles = roles.filter((r) => !roleSet.has(r));
    if (unknownRoles.length) err(`Rule "${e.id}" uses undeclared role(s) ${unknownRoles.join(', ')}.`, e.cite);
    const guard = e.guard ? compileExpr(e.guard, 'bool', e.cite, `Guard of "${e.id}"`) : null;
    if (e.guard && !guard) continue;
    const effects = [];
    let ok = true;
    for (const fx of e.effects || []) {
      const v = varMap.get(fx.var);
      if (!v) { err(`Rule "${e.id}" assigns unknown variable "${fx.var}".`, e.cite); ok = false; continue; }
      const ast = compileExpr(fx.expr, v.type, e.cite, `Effect "${fx.var} := ${fx.expr}" of "${e.id}"`);
      if (!ast) { ok = false; continue; }
      effects.push({ var: fx.var, ast, expr: fx.expr });
    }
    if (!ok) continue;
    events.push({ ...e, roles, guardAst: guard, effectsAst: effects });
  }

  const invariants = [];
  for (const inv of ir.invariants || []) {
    let ast = null;
    if (inv.kind === 'always') {
      ast = compileExpr(inv.expr, 'bool', inv.cite, `Invariant ${inv.id}`);
    } else if (inv.kind === 'never_after') {
      if (!stateSet.has(inv.after) || !stateSet.has(inv.state)) {
        err(`Invariant ${inv.id} refers to unknown state(s).`, inv.cite);
      } else {
        ast = compileExpr(`!(state == ${inv.state} && once(${inv.after}))`, 'bool', inv.cite, `Invariant ${inv.id}`);
      }
    } else if (inv.kind === 'only_roles') {
      const unknown = (inv.roles || []).filter((r) => !roleSet.has(r));
      if (unknown.length) err(`Invariant ${inv.id} uses undeclared role(s) ${unknown.join(', ')}.`, inv.cite);
      if (!(ir.events || []).some((e) => e.verb === inv.verb)) {
        err(`Invariant ${inv.id} restricts "${inv.verb}", but no rule performs it.`, inv.cite);
      }
      invariants.push({ ...inv, ast: null });
      continue;
    } else {
      err(`Invariant ${inv.id} has unknown kind "${inv.kind}".`, inv.cite);
    }
    if (ast) invariants.push({ ...inv, ast, exprText: print(ast) });
  }

  return {
    model: {
      entity: ir.entity,
      states,
      initial: ir.initial,
      finals,
      roles: [...roleSet],
      vars,
      events,
      invariants,
      onceStates: [...onceStates].sort(),
      ir,
    },
    errors,
  };
}

const slug = (s) => String(s || 'doc').replace(/[^A-Za-z0-9]+/g, '').slice(0, 10) || 'doc';

// Compose the specs of several Confluence pages into one model.
// Conflicting declarations become findings rather than silent overrides.
export function mergeIRs(irs) {
  if (irs.length === 1) return { ir: irs[0], findings: [] };
  const findings = [];
  const out = {
    version: 1,
    entity: irs[0].entity,
    states: [], initial: irs[0].initial, initialCite: irs[0].initialCite,
    finals: [], roles: [], vars: [], events: [], invariants: [], sources: [], unparsed: [],
  };
  const byName = (list, item) => list.find((x) => x.name === item.name);
  const usedInv = new Set();
  const usedEv = new Set();
  for (const ir of irs) {
    const docTag = slug(ir.sources?.[0]?.title);
    if (ir.initial && ir.initial !== out.initial && ir.states.some((s) => s.name === ir.initial) && ir.initialCite) {
      findings.push({
        kind: 'conflict', severity: 'error',
        title: 'Two documents disagree on the initial state',
        message: `One document starts in "${out.initial}", another starts in "${ir.initial}".`,
        cites: [out.initialCite, ir.initialCite].filter(Boolean),
      });
    }
    for (const s of ir.states) if (!byName(out.states, s)) out.states.push(s);
    for (const f of ir.finals || []) if (!byName(out.finals, f)) out.finals.push(f);
    for (const r of ir.roles || []) if (!byName(out.roles, r)) out.roles.push(r);
    for (const v of ir.vars || []) {
      const prev = byName(out.vars, v);
      if (!prev) { out.vars.push(v); continue; }
      if (prev.type !== v.type || prev.init !== v.init) {
        findings.push({
          kind: 'conflict', severity: 'error',
          title: `Two documents define "${v.name}" differently`,
          message: `"${v.name}" is ${prev.type} starting at ${prev.init} in one document and ${v.type} starting at ${v.init} in another.`,
          cites: [prev.cite, v.cite].filter(Boolean),
        });
      }
    }
    for (const e of ir.events || []) {
      let id = e.id;
      if (usedEv.has(id)) id = `${docTag}:${id}`;
      usedEv.add(id);
      out.events.push({ ...e, id });
    }
    for (const inv of ir.invariants || []) {
      let id = inv.id;
      if (usedInv.has(id)) id = `${docTag}:${id}`;
      usedInv.add(id);
      out.invariants.push({ ...inv, id });
    }
    out.sources.push(...(ir.sources || []));
    out.unparsed.push(...(ir.unparsed || []));
  }
  return { ir: out, findings };
}

// A compact, size-bounded copy for storage in a Jira issue property (32 KB cap).
export function compactIR(ir, quoteLen = 160) {
  const c = (cite) => cite && {
    pageId: cite.pageId, pageTitle: cite.pageTitle, url: cite.url, block: cite.block,
    quote: cite.quote && cite.quote.length > quoteLen ? `${cite.quote.slice(0, quoteLen)}…` : cite.quote,
  };
  return {
    version: 1,
    entity: ir.entity,
    states: ir.states.map((s) => ({ name: s.name, cite: c(s.cite) })),
    initial: ir.initial,
    initialCite: c(ir.initialCite),
    finals: (ir.finals || []).map((s) => ({ name: s.name, cite: c(s.cite) })),
    roles: (ir.roles || []).map((r) => ({ name: r.name, cite: c(r.cite) })),
    vars: (ir.vars || []).map((v) => ({ ...v, cite: c(v.cite) })),
    events: (ir.events || []).map((e) => ({ ...e, cite: c(e.cite) })),
    invariants: (ir.invariants || []).map((i) => ({ ...i, cite: c(i.cite) })),
    sources: ir.sources || [],
    unparsed: [],
  };
}
