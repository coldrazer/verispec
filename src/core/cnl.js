// Confluence prose → VeriSpec IR.
//
// A deterministic controlled-English compiler. It reads ordinary sentences
// written in the style most PRDs and policies already use ("A Billing Admin can
// refund an Order from Paid to Refunded", "A Refunded Order must never be
// Shipped") plus transition tables and fenced `verispec` JSON blocks.
//
// Every rule it emits carries a citation to the exact block it came from.
// Any sentence that reads as a requirement but does not match a known pattern
// is reported in `unparsed`, never silently dropped. Those leftovers are what
// the Rovo agent helps formalize; whatever it proposes is type-checked and
// model-checked by the same deterministic code.

import { adfToBlocks } from './adf.js';

const NORMATIVE = /\b(must|shall|should|can|cannot|can't|may|only|never|always|required|prohibited|forbidden|not allowed)\b/i;
const ARTICLE = /^(?:the|a|an|any|every|each|all|new)\s+/i;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const stripArticles = (s) => { let t = s.trim(); while (ARTICLE.test(t)) t = t.replace(ARTICLE, ''); return t.trim(); };
const splitList = (s) => s.replace(/\.$/, '').split(/\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or|&)\s+/i)
  .map((x) => stripArticles(x).replace(/\s+states?$/i, '').replace(/[`"“”]/g, '').trim()).filter(Boolean);
const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());
const camel = (s) => {
  const words = s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  return words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('') || 'rule';
};

export function splitSentences(text) {
  const parts = [];
  let buf = '';
  let inCode = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    buf += ch;
    if (ch === '`') inCode = !inCode;
    if (!inCode && (ch === '.' || ch === ';') && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
      const next = text.slice(i + 1).trimStart();
      if (!next || /^[A-Z`"“(]/.test(next) || ch === ';') { parts.push(buf.trim()); buf = ''; }
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts.map((p) => p.replace(/[.;]\s*$/, '').trim()).filter(Boolean);
}

class Compiler {
  constructor() {
    this.ir = {
      version: 1, entity: null, states: [], initial: null, initialCite: null, finals: [],
      roles: [], vars: [], events: [], invariants: [], sources: [], unparsed: [],
    };
    this.stats = { blocks: 0, sentences: 0, normative: 0, formalized: 0 };
    this.handled = new Set();
  }

  // ---------- helpers ----------
  addState(name, cite) {
    const n = titleCase(stripArticles(name));
    if (!n || this.ir.states.some((s) => s.name.toLowerCase() === n.toLowerCase())) return;
    this.ir.states.push({ name: n, cite });
  }
  addRole(name, cite) {
    let n = titleCase(stripArticles(name));
    if (/^system$/i.test(n)) return;
    if (!n || this.ir.roles.some((r) => r.name.toLowerCase() === n.toLowerCase())) return;
    this.ir.roles.push({ name: n, cite });
  }
  stateName(raw) {
    const t = stripArticles(raw).replace(/\s+(state|status)$/i, '').toLowerCase();
    const s = this.ir.states.find((x) => x.name.toLowerCase() === t);
    return s ? s.name : null;
  }
  roleName(raw) {
    const t = stripArticles(raw).toLowerCase().replace(/s$/, '');
    if (t === 'system') return 'System';
    const r = this.ir.roles.find((x) => x.name.toLowerCase().replace(/s$/, '') === t);
    return r ? r.name : null;
  }
  varName(raw) {
    const t = raw.replace(/[`"]/g, '').trim();
    const v = this.ir.vars.find((x) => x.name.toLowerCase() === t.toLowerCase());
    return v ? v.name : null;
  }
  stateAlt() { return this.ir.states.map((s) => esc(s.name)).sort((a, b) => b.length - a.length).join('|') || '(?!x)x'; }
  roleAlt() {
    return ['System', ...this.ir.roles.map((r) => r.name)].map(esc).sort((a, b) => b.length - a.length).join('|');
  }
  entityAlt() {
    const e = this.ir.entity || 'Order';
    return `${esc(e)}s?|items?|records?|requests?|it|them`;
  }
  statesList(raw) {
    const list = splitList(raw);
    const names = list.map((x) => this.stateName(x));
    return names.every(Boolean) ? names : null;
  }
  nextInvId() {
    let n = 1;
    while (this.ir.invariants.some((i) => i.id === `INV-${n}`)) n++;
    return `INV-${n}`;
  }
  eventId(verb) {
    const base = camel(verb);
    let id = base;
    let k = 2;
    while (this.ir.events.some((e) => e.id === id)) id = `${base}${k++}`;
    return id;
  }

  // ---------- conditions & effects ----------
  condition(raw) {
    const text = raw.trim().replace(/\.$/, '');
    const code = /^`([^`]+)`$/.exec(text);
    if (code) return code[1];
    const ors = text.split(/\s+or\s+/i);
    const orParts = [];
    for (const o of ors) {
      const ands = o.split(/\s+and\s+/i);
      const andParts = [];
      for (const a of ands) {
        const e = this.atom(a);
        if (!e) return null;
        andParts.push(e);
      }
      orParts.push(andParts.length > 1 ? andParts.map((x) => `(${x})`).join(' && ') : andParts[0]);
    }
    return orParts.length > 1 ? orParts.map((x) => `(${x})`).join(' || ') : orParts[0];
  }

  atom(raw) {
    let t = stripArticles(raw.trim()).replace(/[“”"]/g, '');
    const code = /^`([^`]+)`$/.exec(t);
    if (code) return code[1];
    t = t.replace(/`/g, '');
    let m;
    const ent = this.entityAlt();
    if ((m = new RegExp(`^(?:${ent}\\s+)?(?:is|is currently)\\s+(?:in\\s+)?(?:the\\s+)?(${this.stateAlt()})(?:\\s+state)?$`, 'i').exec(t))) {
      return `state == ${this.stateName(m[1])}`;
    }
    if ((m = new RegExp(`^(?:${ent}\\s+)?(?:has|have)\\s+(?:already\\s+)?(?:been|reached)\\s+(?:the\\s+)?(${this.stateAlt()})(?:\\s+state)?$`, 'i').exec(t))
      || (m = new RegExp(`^(?:${ent}\\s+)?was\\s+(?:ever\\s+)?(${this.stateAlt()})$`, 'i').exec(t))) {
      return `once(${this.stateName(m[1])})`;
    }
    if ((m = /^(?:no|not)\s+(\w+)$/i.exec(t)) && this.varName(m[1])) return `!${this.varName(m[1])}`;
    if ((m = /^(\w+)\s+is\s+(not\s+)?(true|false|set|unset)$/i.exec(t)) && this.varName(m[1])) {
      let val = /true|set/i.test(m[3]) && !/unset/i.test(m[3]);
      if (m[2]) val = !val;
      return val ? this.varName(m[1]) : `!${this.varName(m[1])}`;
    }
    const cmps = [
      [/^(\w+)\s+(?:is\s+)?(?:at least|no less than|>=)\s+(\d+)$/i, '>='],
      [/^(\w+)\s+(?:is\s+)?(?:at most|no more than|<=)\s+(\d+)$/i, '<='],
      [/^(\w+)\s+(?:is\s+)?(?:greater than|more than|above|over|>)\s+(\d+)$/i, '>'],
      [/^(\w+)\s+(?:is\s+)?(?:less than|below|under|fewer than|<)\s+(\d+)$/i, '<'],
      [/^(\w+)\s+(?:is|equals|==)\s+(\d+)$/i, '=='],
      [/^(\w+)\s+(?:is not|does not equal|!=)\s+(\d+)$/i, '!='],
    ];
    for (const [re, op] of cmps) {
      if ((m = re.exec(t)) && this.varName(m[1])) return `${this.varName(m[1])} ${op} ${m[2]}`;
    }
    if (this.varName(t)) {
      const v = this.ir.vars.find((x) => x.name === this.varName(t));
      if (v.type === 'bool') return v.name;
    }
    return null;
  }

  effects(raw) {
    if (!raw) return [];
    const out = [];
    for (const part of raw.split(/\s*,\s*(?:and\s+)?|\s+and\s+/i)) {
      const p = part.trim().replace(/[`"]/g, '');
      if (!p) continue;
      let m;
      if ((m = /^(?:sets?\s+)?(\w+)\s+(?:to|=|:=)\s+(.+)$/i.exec(p)) && this.varName(m[1])) {
        out.push({ var: this.varName(m[1]), expr: m[2].trim().toLowerCase() === 'true' || m[2].trim().toLowerCase() === 'false' ? m[2].trim().toLowerCase() : m[2].trim() });
        continue;
      }
      if ((m = /^increments?\s+(\w+)$/i.exec(p)) && this.varName(m[1])) { out.push({ var: this.varName(m[1]), expr: `${this.varName(m[1])} + 1` }); continue; }
      if ((m = /^decrements?\s+(\w+)$/i.exec(p)) && this.varName(m[1])) { out.push({ var: this.varName(m[1]), expr: `${this.varName(m[1])} - 1` }); continue; }
      if ((m = /^(?:clears?|resets?)\s+(\w+)$/i.exec(p)) && this.varName(m[1])) {
        const v = this.ir.vars.find((x) => x.name === this.varName(m[1]));
        out.push({ var: v.name, expr: v.type === 'bool' ? 'false' : String(v.min ?? 0) });
        continue;
      }
      return null;
    }
    return out;
  }

  // ---------- pass 1: declarations ----------
  declare(sentence, cite) {
    let m;
    const s = sentence.replace(/^(?:note|definition)\s*:\s*/i, '');
    if ((m = /^(?:an?|the|each|every)?\s*([A-Za-z][\w ]*?)\s+(?:has|have|moves through|goes through)\s+(?:the\s+)?(?:following\s+)?(?:states|statuses|lifecycle states)\s*:?\s+(.+)$/i.exec(s))) {
      if (!this.ir.entity) this.ir.entity = titleCase(stripArticles(m[1])).replace(/\s+/g, '');
      splitList(m[2]).forEach((x) => this.addState(x, cite));
      return true;
    }
    if ((m = /^(?:states|statuses|lifecycle)\s*:\s*(.+)$/i.exec(s))) { splitList(m[1]).forEach((x) => this.addState(x, cite)); return true; }
    if ((m = /^(?:roles|actors|personas)\s*:\s*(.+)$/i.exec(s)) || (m = /^the\s+(?:roles|actors)\s+are\s+(.+)$/i.exec(s))) {
      splitList(m[1]).forEach((x) => this.addRole(x, cite));
      return true;
    }
    if ((m = /^(?:track|variable)\s+`?(\w+)`?\s+(?:as|is)\s+an?\s+(boolean|flag|bool|number|integer|int|count|counter)(?:\s+(?:from|between)\s+(\d+)\s+(?:to|and)\s+(\d+))?,?\s+(?:initially|starting at|that starts (?:as|at)|which starts (?:as|at))\s+`?(true|false|\d+)`?$/i.exec(s))) {
      const isBool = /bool|flag/i.test(m[2]);
      if (!this.ir.vars.some((v) => v.name === m[1])) {
        this.ir.vars.push(isBool
          ? { name: m[1], type: 'bool', init: m[5].toLowerCase() === 'true', cite }
          : { name: m[1], type: 'int', min: m[3] ? Number(m[3]) : 0, max: m[4] ? Number(m[4]) : 10, init: Number(m[5]) || 0, cite });
      }
      return true;
    }
    return false;
  }

  declareLate(sentence, cite) {
    let m;
    if ((m = /^(?:an?|each|every)?\s*(?:new\s+)?(\w+)\s+(?:starts|begins|is created)\s+(?:in|as)\s+(?:the\s+)?(.+?)(?:\s+state)?$/i.exec(sentence)) && this.stateName(m[2])) {
      this.ir.initial = this.stateName(m[2]);
      this.ir.initialCite = cite;
      return true;
    }
    if ((m = /^initial\s+state\s*:?\s*(.+)$/i.exec(sentence)) && this.stateName(m[1])) {
      this.ir.initial = this.stateName(m[1]); this.ir.initialCite = cite; return true;
    }
    if ((m = /^(.+?)\s+(?:are|is)\s+(?:the\s+)?(?:only\s+)?(?:final|terminal|end)\s+(?:states?|statuses)$/i.exec(sentence))
      || (m = /^(?:final|terminal|end)\s+states?\s*:\s*(.+)$/i.exec(sentence))) {
      const names = this.statesList(m[1]);
      if (names) {
        names.forEach((n) => { if (!this.ir.finals.some((f) => f.name === n)) this.ir.finals.push({ name: n, cite }); });
        return true;
      }
    }
    return false;
  }

  // ---------- pass 2: rules & invariants ----------
  rule(sentenceIn, cite, label) {
    const S = this.stateAlt();
    const R = this.roleAlt();
    const E = this.entityAlt();
    let sentence = sentenceIn.replace(/,?\s+(?:so that|so|because|since|to avoid|in order to)\b.*$/i, '').trim();
    let lead = null;
    let m = /^(?:if|when|whenever|once)\s+(.+?),\s+(.+)$/i.exec(sentence);
    if (m && new RegExp(`\\b(?:${R})\\b`, 'i').test(m[2])) { lead = m[1]; sentence = m[2]; }

    // Transition: "<Role> can <verb> an <Entity> from <A> [or B] to <C> [when <cond>] [, which sets x to y]"
    const tr = new RegExp(
      `^(?:the\\s+|a\\s+|an\\s+|any\\s+)?(${R})s?\\s+(?:can|may|will|shall|must|is allowed to|are allowed to)?\\s*(.+?)\\s+(?:(?:an?|the|any)\\s+)?(?:${E})\\s+from\\s+(?:the\\s+)?(.+?)\\s+(?:to|into)\\s+(?:the\\s+)?(${S})(?:\\s+state)?`
      + `(?:\\s+(?:when|if|only if|provided that|as long as|while)\\s+(.+?))?(?:,?\\s+(?:which|and)\\s+(?:sets?|setting)\\s+(.+))?$`, 'i');
    if ((m = tr.exec(sentence))) {
      const role = this.roleName(m[1]);
      const from = this.statesList(m[3]);
      const to = this.stateName(m[4]);
      if (!role || !from || !to) return 'bad';
      let verb = m[2].trim().toLowerCase().replace(/\s+(?:an?|the)$/, '').replace(/\s+(?:for|on|of|to)$/, '');
      const conds = [];
      if (/^(?:move|moves|transition|transitions|send|sends|put|puts|set|sets)$/.test(verb) && lead) verb = stripArticles(lead).toLowerCase();
      else if (lead) conds.push(lead);
      if (m[5]) conds.push(m[5]);
      return this.emitTransition({ role, verb, from, to, condRaw: conds, fxRaw: m[6], cite });
    }

    // Self-loop: "<Role> can <verb> for a <A> [or B] <Entity>[, which sets x to y] [when cond]"
    const loop = new RegExp(
      `^(?:the\\s+|a\\s+|an\\s+)?(${R})s?\\s+(?:can|may|will)\\s+(.+?)\\s+(?:for|on)\\s+(?:an?\\s+|the\\s+|any\\s+)?(.+?)\\s+(?:${E})`
      + `(?:,?\\s+(?:which|and)\\s+(?:sets?|setting)\\s+(.+?))?(?:\\s+(?:when|if|only if)\\s+(.+?))?$`, 'i');
    if ((m = loop.exec(sentence))) {
      const role = this.roleName(m[1]);
      const states = this.statesList(m[3]);
      if (!role || !states) return 'bad';
      const verb = m[2].trim().toLowerCase();
      let res = 'ok';
      for (const st of states) {
        const r = this.emitTransition({ role, verb, from: [st], to: st, condRaw: [lead, m[5]].filter(Boolean), fxRaw: m[4], cite });
        if (r !== 'ok') res = r;
      }
      return res;
    }
    return null;
  }

  emitTransition({ role, verb, from, to, condRaw, fxRaw, cite }) {
    const conds = [];
    for (const c of condRaw) {
      const e = this.condition(c);
      if (!e) return `could not read the condition "${c}"`;
      conds.push(e);
    }
    const effects = this.effects(fxRaw);
    if (effects === null) return `could not read the effect "${fxRaw}"`;
    this.ir.events.push({
      id: this.eventId(verb), verb, from, to, roles: [role],
      guard: conds.length ? conds.map((c) => (conds.length > 1 ? `(${c})` : c)).join(' && ') : null,
      effects, cite,
    });
    return 'ok';
  }

  invariant(sentence, cite, label) {
    const S = this.stateAlt();
    const R = this.roleAlt();
    const E = this.entityAlt();
    const id = label || this.nextInvId();
    let m;
    // "Only a Billing Admin can refund an Order"
    if ((m = new RegExp(`^only\\s+(?:the\\s+|a\\s+|an\\s+)?((?:${R})s?(?:\\s*(?:,|or|and)\\s*(?:the\\s+|a\\s+|an\\s+)?(?:${R})s?)*)\\s+(?:can|may|is allowed to|are allowed to)\\s+(.+?)(?:\\s+(?:an?|the|any)?\\s*(?:${E}))?$`, 'i').exec(sentence))) {
      const roles = splitList(m[1]).map((r) => this.roleName(r));
      if (!roles.every(Boolean)) return 'bad';
      const verb = this.matchVerb(m[2]);
      if (!verb) return `no rule performs "${m[2]}"`;
      this.ir.invariants.push({ id, kind: 'only_roles', verb, roles, text: sentence, cite });
      return 'ok';
    }
    // "A Refunded Order must never be Shipped" / "Once an Order is Refunded it must never become Shipped"
    if ((m = new RegExp(`^(?:an?\\s+|the\\s+|any\\s+)?(${S})\\s+(?:${E})\\s+(?:must|shall|can|may|will)\\s+(?:never|not)\\s+(?:later\\s+|again\\s+|subsequently\\s+)?(?:be|become|move to|be moved to|go to|transition to|return to|be marked)\\s+(?:as\\s+)?(${S})$`, 'i').exec(sentence))
      || (m = new RegExp(`^once\\s+(?:an?\\s+|the\\s+)?(?:${E})\\s+(?:is|has been|becomes)\\s+(${S}),?\\s+(?:it|they)\\s+(?:must|shall|can|may)\\s+(?:never|not)\\s+(?:be|become|move to|be moved to)\\s+(${S})$`, 'i').exec(sentence))) {
      const after = this.stateName(m[1]); const state = this.stateName(m[2]);
      this.ir.invariants.push({ id, kind: 'never_after', after, state, text: sentence, cite });
      return 'ok';
    }
    // "An Order must never be Shipped unless paymentCaptured is true" / "can only be Shipped if ..."
    if ((m = new RegExp(`^(?:an?\\s+|the\\s+|any\\s+)?(?:${E})\\s+(?:must|shall|can|may)\\s+(?:never|not)\\s+be\\s+(${S})\\s+unless\\s+(.+)$`, 'i').exec(sentence))
      || (m = new RegExp(`^(?:an?\\s+|the\\s+|any\\s+)?(?:${E})\\s+(?:can|may|must|shall)\\s+only\\s+be\\s+(${S})\\s+(?:if|when|while)\\s+(.+)$`, 'i').exec(sentence))) {
      const st = this.stateName(m[1]);
      const c = this.condition(m[2]);
      if (!c) return `could not read the condition "${m[2]}"`;
      this.ir.invariants.push({ id, kind: 'always', expr: `state != ${st} || (${c})`, text: sentence, cite });
      return 'ok';
    }
    // "An Order must never be Shipped while disputed is true"
    if ((m = new RegExp(`^(?:an?\\s+|the\\s+|any\\s+)?(?:${E})\\s+(?:must|shall|can|may)\\s+(?:never|not)\\s+be\\s+(${S})\\s+(?:while|when|if)\\s+(.+)$`, 'i').exec(sentence))) {
      const st = this.stateName(m[1]);
      const c = this.condition(m[2]);
      if (!c) return `could not read the condition "${m[2]}"`;
      this.ir.invariants.push({ id, kind: 'always', expr: `!(state == ${st} && (${c}))`, text: sentence, cite });
      return 'ok';
    }
    // "refundCount must never exceed 3"
    if ((m = /^`?(\w+)`?\s+(?:must|shall|can|may)\s+never\s+(?:exceed|be greater than|go above)\s+(\d+)$/i.exec(sentence)) && this.varName(m[1])) {
      this.ir.invariants.push({ id, kind: 'always', expr: `${this.varName(m[1])} <= ${m[2]}`, text: sentence, cite });
      return 'ok';
    }
    // "Always: `expr`" / "`expr` must always hold"
    if ((m = /^(?:always|invariant)\s*:?\s*`([^`]+)`$/i.exec(sentence)) || (m = /^`([^`]+)`\s+must\s+always\s+(?:hold|be true)$/i.exec(sentence))) {
      this.ir.invariants.push({ id, kind: 'always', expr: m[1], text: sentence, cite });
      return 'ok';
    }
    return null;
  }

  matchVerb(raw) {
    const want = stripArticles(raw).toLowerCase().replace(/\s+(?:an?|the)\s+.*$/, '');
    const verbs = [...new Set(this.ir.events.map((e) => e.verb))];
    const stem = (w) => w.replace(/(?:es|s)$/, '');
    const exact = verbs.find((v) => v === want);
    if (exact) return exact;
    const first = stem(want.split(/\s+/)[0]);
    const byFirst = verbs.filter((v) => stem(v.split(/\s+/)[0]) === first);
    if (byFirst.length) return byFirst[0];
    const lastWord = stem(want.split(/\s+/).pop());
    const byNoun = verbs.filter((v) => v.split(/\s+/).some((w) => stem(w) === lastWord));
    return byNoun[0] || null;
  }

  // ---------- tables ----------
  tableRow(block, cite) {
    const h = block.header.map((x) => x.toLowerCase());
    const col = (...names) => h.findIndex((x) => names.some((n) => x.includes(n)));
    const iFrom = col('from'), iTo = col('to'), iEv = col('event', 'action', 'verb', 'transition');
    const iRole = col('role', 'who', 'actor'), iWhen = col('when', 'guard', 'condition', 'if'), iFx = col('sets', 'effect', 'then');
    if (iFrom < 0 || iTo < 0 || iEv < 0) return null;
    const cells = block.cells;
    const from = this.statesList(cells[iFrom] || '');
    const to = this.stateName(cells[iTo] || '');
    if (!from || !to) return 'bad';
    const roles = iRole >= 0 && cells[iRole] ? splitList(cells[iRole]).map((r) => this.roleName(r)) : ['System'];
    if (!roles.every(Boolean)) return 'bad';
    const condRaw = iWhen >= 0 && cells[iWhen] && !/^(?:-|—|none|always|n\/a)$/i.test(cells[iWhen]) ? [cells[iWhen]] : [];
    const fxRaw = iFx >= 0 && cells[iFx] && !/^(?:-|—|none|n\/a)$/i.test(cells[iFx]) ? cells[iFx] : null;
    const verb = (cells[iEv] || 'move').toLowerCase();
    for (const role of roles) {
      const r = this.emitTransition({ role, verb, from, to, condRaw, fxRaw, cite });
      if (r !== 'ok') return r;
    }
    return 'ok';
  }

  // ---------- JSON blocks ----------
  jsonBlock(block, cite) {
    let data;
    try { data = JSON.parse(block.text); } catch (e) { return `the verispec block is not valid JSON (${e.message})`; }
    const spec = data.verispec || data;
    if (spec.entity && !this.ir.entity) this.ir.entity = spec.entity;
    for (const s of spec.states || []) this.addState(typeof s === 'string' ? s : s.name, cite);
    if (spec.initial) { this.ir.initial = spec.initial; this.ir.initialCite = cite; }
    for (const f of spec.finals || []) this.ir.finals.push({ name: typeof f === 'string' ? f : f.name, cite });
    for (const r of spec.roles || []) this.addRole(typeof r === 'string' ? r : r.name, cite);
    for (const v of spec.vars || []) this.ir.vars.push({ ...v, cite });
    for (const e of spec.events || []) {
      this.ir.events.push({ id: e.id || this.eventId(e.verb || 'event'), verb: e.verb || e.id, from: [].concat(e.from), to: e.to, roles: e.roles || ['System'], guard: e.guard || null, effects: e.effects || [], cite });
    }
    for (const inv of spec.invariants || []) this.ir.invariants.push({ id: inv.id || this.nextInvId(), text: inv.text || inv.expr || inv.id, ...inv, cite });
    return 'ok';
  }
}

const LABEL_RE = /^(?:invariant|inv|rule|req|requirement|policy)\s*[-#]?\s*(\d+[a-z]?)\s*[:.)-]\s*/i;

// docs: [{ pageId, title, url, version, adf }]
export function compileDocuments(docs) {
  const c = new Compiler();
  const units = [];
  for (const doc of docs) {
    const { blocks, links } = adfToBlocks(doc.adf);
    c.ir.sources.push({ pageId: doc.pageId, title: doc.title, url: doc.url, version: doc.version ?? null, links });
    c.stats.blocks += blocks.length;
    for (const b of blocks) {
      const cite = (quote) => ({ pageId: doc.pageId, pageTitle: doc.title, url: doc.url, block: b.block, localId: b.localId, heading: b.heading, quote });
      if (b.kind === 'heading') continue;
      if (b.kind === 'code') {
        if (b.lang === 'verispec' || /"verispec"\s*:/.test(b.text)) units.push({ type: 'json', block: b, cite: cite(b.text.slice(0, 200)) });
        continue;
      }
      if (b.kind === 'tableRow') { units.push({ type: 'row', block: b, cite: cite(b.text) }); continue; }
      for (const sentence of splitSentences(b.text)) units.push({ type: 'sentence', text: sentence, block: b, cite: cite(sentence) });
    }
  }

  // JSON blocks are authoritative declarations; read them first.
  for (const u of units.filter((x) => x.type === 'json')) {
    const r = c.jsonBlock(u.block, u.cite);
    if (r !== 'ok') c.ir.unparsed.push({ text: u.block.text.slice(0, 200), cite: u.cite, reason: r });
    else c.stats.formalized++;
  }
  const sentences = units.filter((x) => x.type === 'sentence');
  c.stats.sentences = sentences.length;
  // Pass 1: entity, states, roles, variables. Pass 1b: initial and final states.
  for (const u of sentences) if (c.declare(u.text.replace(LABEL_RE, ''), u.cite)) { c.handled.add(u); }
  for (const u of sentences) if (!c.handled.has(u) && c.declareLate(u.text.replace(LABEL_RE, ''), u.cite)) { c.handled.add(u); }
  if (!c.ir.entity) c.ir.entity = 'Order';
  if (!c.ir.initial && c.ir.states.length) { c.ir.initial = c.ir.states[0].name; c.ir.initialCite = c.ir.states[0].cite; }

  // Pass 2: transitions (tables and sentences), then invariants.
  for (const u of units.filter((x) => x.type === 'row')) {
    const r = c.tableRow(u.block, u.cite);
    if (r === 'ok') c.stats.formalized++;
    else if (r) c.ir.unparsed.push({ text: u.block.text, cite: u.cite, reason: r === 'bad' ? 'uses a state or role that is not declared' : r });
  }
  const pending = [];
  for (const u of sentences) {
    if (c.handled.has(u)) { c.stats.formalized++; continue; }
    const labelM = LABEL_RE.exec(u.text);
    const body = u.text.replace(LABEL_RE, '');
    const r = c.rule(body, u.cite, null);
    if (r === 'ok') { c.handled.add(u); c.stats.formalized++; continue; }
    if (r && r !== 'bad') { c.handled.add(u); c.ir.unparsed.push({ text: u.text, cite: u.cite, reason: r }); continue; }
    pending.push({ u, body, label: labelM && /^inv|^invariant/i.test(labelM[0]) ? `INV-${labelM[1].toUpperCase()}` : null, bad: r === 'bad' });
  }
  for (const { u, body, label, bad } of pending) {
    const r = c.invariant(body, u.cite, label);
    if (r === 'ok') { c.stats.formalized++; continue; }
    if (NORMATIVE.test(u.text) || label || bad) {
      c.stats.normative++;
      c.ir.unparsed.push({
        text: u.text, cite: u.cite,
        reason: r && r !== 'bad' ? r : bad ? 'mentions a state or role that is not declared' : 'reads like a requirement but does not match a VeriSpec pattern',
      });
    }
  }
  c.stats.normative += c.stats.formalized;
  return { ir: c.ir, stats: c.stats };
}
