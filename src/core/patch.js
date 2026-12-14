// In-memory spec patching and plain-English counterexample explanations.
//
// Used by the Rovo verify_proposed_fix action: the agent proposes a minimal
// patch to resolve a contradiction, VeriSpec applies it in memory and runs
// the deterministic model checker before the agent ever presents it to the user.

const clone = (x) => JSON.parse(JSON.stringify(x));

const str = (x) => (x == null ? null : String(x).slice(0, 200));
const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]).map((s) => String(s).slice(0, 80));

function sanitizeRule(r, fallbackId) {
  return {
    id: str(r.id || r.verb || fallbackId)?.replace(/\W+/g, '_'),
    verb: str(r.verb),
    from: arr(r.from),
    to: str(r.to),
    roles: arr(r.roles),
    guard: r.guard ? str(r.guard) : null,
    effects: (Array.isArray(r.effects) ? r.effects : []).map((e) => ({ var: str(e.var), expr: str(e.expr) })),
    cite: r.cite || { pageTitle: 'Proposed fix', block: null, quote: str(r.note || r.reason || 'Proposed by VeriSpec Formalizer'), origin: 'proposed' },
  };
}

function sanitizeInvariant(i, idx) {
  return {
    id: str(i.id) || `INV-P${idx + 1}`,
    kind: ['always', 'never_after', 'only_roles'].includes(i.kind) ? i.kind : 'always',
    text: str(i.text) || str(i.id),
    expr: i.expr ? str(i.expr) : undefined,
    after: i.after ? str(i.after) : undefined,
    state: i.state ? str(i.state) : undefined,
    verb: i.verb ? str(i.verb) : undefined,
    roles: i.roles ? arr(i.roles) : undefined,
    cite: i.cite || { pageTitle: 'Proposed fix', block: null, quote: str(i.text || 'Proposed invariant'), origin: 'proposed' },
  };
}

function matchRule(ev, selector) {
  if (typeof selector === 'string') return ev.id === selector || ev.verb === selector;
  if (!selector || typeof selector !== 'object') return false;
  if (selector.id && ev.id !== selector.id) return false;
  if (selector.verb && ev.verb !== selector.verb) return false;
  if (selector.to && ev.to !== selector.to) return false;
  if (selector.from) {
    const want = arr(selector.from);
    if (!want.every((s) => ev.from.includes(s))) return false;
  }
  return Boolean(selector.id || selector.verb || selector.to || selector.from);
}

// Apply a structured patch to a compiled IR without mutating the original.
// Returns { ir, changes, warnings }.
export function applySpecPatch(ir, patch = {}) {
  const out = clone(ir);
  const changes = [];
  const warnings = [];

  for (const v of Array.isArray(patch.addVars) ? patch.addVars : []) {
    if (!v?.name) continue;
    if (out.vars.some((x) => x.name === v.name)) { warnings.push(`Variable ${v.name} already exists.`); continue; }
    out.vars.push({
      name: str(v.name),
      type: v.type === 'int' ? 'int' : 'bool',
      min: v.min ?? undefined,
      max: v.max ?? undefined,
      init: v.init ?? (v.type === 'int' ? 0 : false),
    });
    changes.push({ op: 'add_var', target: v.name, summary: `Add variable ${v.name}` });
  }

  for (const sel of Array.isArray(patch.removeRules) ? patch.removeRules : []) {
    const removed = out.events.filter((ev) => matchRule(ev, sel));
    if (!removed.length) { warnings.push(`No rule matched removal selector ${JSON.stringify(sel)}.`); continue; }
    out.events = out.events.filter((ev) => !removed.includes(ev));
    for (const ev of removed) {
      changes.push({
        op: 'remove_rule',
        target: ev.id,
        summary: `Remove rule "${ev.verb}" (${ev.roles.join('/')} from ${ev.from.join('/')} to ${ev.to})`,
        source: ev.cite ? `${ev.cite.pageTitle || 'page'} ¶${ev.cite.block ?? '?'}: "${ev.cite.quote}"` : null,
      });
    }
  }

  for (const upd of Array.isArray(patch.updateRules) ? patch.updateRules : []) {
    const target = out.events.find((ev) => matchRule(ev, upd.id || upd));
    if (!target) { warnings.push(`No rule matched update selector ${JSON.stringify(upd.id || upd)}.`); continue; }
    const before = `${target.roles.join('/')} ${target.verb}: ${target.from.join('/')} -> ${target.to}${target.guard ? ` when ${target.guard}` : ''}`;
    if (upd.from !== undefined) target.from = arr(upd.from);
    if (upd.to !== undefined) target.to = str(upd.to);
    if (upd.roles !== undefined) target.roles = arr(upd.roles);
    if (upd.guard !== undefined) target.guard = upd.guard ? str(upd.guard) : null;
    if (upd.effects !== undefined) target.effects = (Array.isArray(upd.effects) ? upd.effects : []).map((e) => ({ var: str(e.var), expr: str(e.expr) }));
    const after = `${target.roles.join('/')} ${target.verb}: ${target.from.join('/')} -> ${target.to}${target.guard ? ` when ${target.guard}` : ''}`;
    changes.push({
      op: 'update_rule',
      target: target.id,
      summary: `Update rule "${target.id}": ${before}  =>  ${after}`,
      source: target.cite ? `${target.cite.pageTitle || 'page'} ¶${target.cite.block ?? '?'}: "${target.cite.quote}"` : null,
    });
  }

  for (const [idx, raw] of (Array.isArray(patch.addRules) ? patch.addRules : []).entries()) {
    if (!raw?.verb || !raw?.to) { warnings.push('Skipped malformed addRules entry (missing verb or to).'); continue; }
    const rule = sanitizeRule(raw, `proposed_${idx + 1}`);
    out.events.push(rule);
    changes.push({
      op: 'add_rule',
      target: rule.id,
      summary: `Add rule "${rule.verb}" (${rule.roles.join('/')} from ${rule.from.join('/')} to ${rule.to}${rule.guard ? ` when ${rule.guard}` : ''})`,
      source: null,
    });
  }

  for (const id of Array.isArray(patch.removeInvariants) ? patch.removeInvariants : []) {
    const before = out.invariants.length;
    out.invariants = out.invariants.filter((i) => i.id !== id);
    if (out.invariants.length < before) changes.push({ op: 'remove_invariant', target: id, summary: `Remove invariant ${id}` });
    else warnings.push(`No invariant matched removal id ${id}.`);
  }

  for (const [idx, raw] of (Array.isArray(patch.addInvariants) ? patch.addInvariants : []).entries()) {
    if (!raw?.text && !raw?.expr) continue;
    const inv = sanitizeInvariant(raw, idx);
    out.invariants.push(inv);
    changes.push({ op: 'add_invariant', target: inv.id, summary: `Add invariant ${inv.id}: ${inv.text}` });
  }

  return { ir: out, changes, warnings };
}

// Render a counterexample finding into plain English for non-engineers.
export function plainEnglishFinding(entity, finding) {
  if (!finding) return null;
  const steps = finding.trace?.steps || [];
  const narrative = steps.map((s, i) => {
    const page = s.cite?.pageTitle ? ` (allowed by ${s.cite.pageTitle})` : '';
    const changed = Object.keys(s.vars || {}).filter((k) => s.vars[k] !== s.varsBefore?.[k])
      .map((k) => `${k} becomes ${s.vars[k]}`);
    const note = changed.length ? `, so ${changed.join(' and ')}` : '';
    return `${i + 1}. ${s.role} runs "${s.verb}", moving the ${entity} from ${s.from} to ${s.to}${note}${page}.`;
  });
  return {
    id: finding.id,
    title: finding.title,
    summary: finding.message,
    startState: finding.trace?.start?.state || null,
    steps: narrative,
    conflictingQuotes: (finding.cites || []).map((c) => ({
      page: c.pageTitle || 'Spec page',
      paragraph: c.block,
      quote: c.quote,
    })),
  };
}
