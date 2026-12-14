#!/usr/bin/env node
// VeriSpec property tests for SHOP-42: Order
// contract 8ced240bc4c37d2ca7c1471df24dd2921503a85048e6348e98a88786c2088bdd
// suite    1e1bbcd6b2def6651f83daf50df185319d2519e9924d587030f7c25f88fc7df2
// Generated deterministically from the verified spec. Do not edit: regenerate with
// the generate_property_tests tool if the spec changes.
//
// 1. Implement ./verispec.adapter.mjs (see the template that came with this file).
// 2. Run:  node verispec.properties.mjs [--adapter ./verispec.adapter.mjs] [--walks 300] [--seed 1]
// 3. Submit the JSON it prints with the submit_proof_receipt tool.
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const CONTRACT_HASH = "8ced240bc4c37d2ca7c1471df24dd2921503a85048e6348e98a88786c2088bdd";
const SUITE_HASH = "1e1bbcd6b2def6651f83daf50df185319d2519e9924d587030f7c25f88fc7df2";
const ENTITY = "Order";
const INITIAL = "Draft";
const INITIAL_VARS = {"labelPrinted":false,"paymentCaptured":false};
const ROLES = ["Billing Admin","Customer","Support Agent","System","Warehouse"];
const VERBS = ["archive","capture payment","chargeback is received","print a label","refund","resolve a dispute","ship","submit"];
const RULES = [
  { id: "submit", verb: "submit", from: ["Draft"], to: "Submitted", roles: ["Customer"],
    guard: (s, once) => true,
    effect: (s, once) => ({  }) },
  { id: "capturePayment", verb: "capture payment", from: ["Submitted"], to: "Paid", roles: ["System"],
    guard: (s, once) => true,
    effect: (s, once) => ({ "paymentCaptured": true }) },
  { id: "printALabel", verb: "print a label", from: ["Submitted"], to: "Submitted", roles: ["Warehouse"],
    guard: (s, once) => true,
    effect: (s, once) => ({ "labelPrinted": true }) },
  { id: "printALabel2", verb: "print a label", from: ["Paid"], to: "Paid", roles: ["Warehouse"],
    guard: (s, once) => true,
    effect: (s, once) => ({ "labelPrinted": true }) },
  { id: "ship", verb: "ship", from: ["Paid"], to: "Shipped", roles: ["Warehouse"],
    guard: (s, once) => s.vars["labelPrinted"],
    effect: (s, once) => ({  }) },
  { id: "refund", verb: "refund", from: ["Submitted","Paid"], to: "Refunded", roles: ["Billing Admin"],
    guard: (s, once) => true,
    effect: (s, once) => ({  }) },
  { id: "chargebackIsReceived", verb: "chargeback is received", from: ["Paid"], to: "Disputed", roles: ["System"],
    guard: (s, once) => true,
    effect: (s, once) => ({  }) },
  { id: "resolveADispute", verb: "resolve a dispute", from: ["Disputed"], to: "Refunded", roles: ["Billing Admin"],
    guard: (s, once) => true,
    effect: (s, once) => ({  }) },
  { id: "archive", verb: "archive", from: ["Draft"], to: "Archived", roles: ["System"],
    guard: (s, once) => true,
    effect: (s, once) => ({  }) },
];
const INVARIANTS = [
  { id: "INV-1", kind: 'only_roles', verb: "refund", roles: ["Billing Admin"], text: "Only a Billing Admin can refund an Order" },
  { id: "INV-2", kind: "always", text: "An Order must never be Shipped unless paymentCaptured is true", holds: (s, once) => s.state !== "Shipped" || s.vars["paymentCaptured"] },
  { id: "INV-3", kind: "never_after", text: "A Disputed Order must never become Shipped", holds: (s, once) => !(s.state === "Shipped" && once("Disputed")) },
  { id: "INV-4", kind: "never_after", text: "A Refunded Order must never be Shipped", holds: (s, once) => !(s.state === "Shipped" && once("Refunded")) },
];
const PROPERTIES = [...INVARIANTS.map((i) => i.id), ...VERBS.map((v) => 'GUARD:' + v)];

const arg = (name, dflt) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : dflt; };
const adapterPath = resolve(arg('adapter', './verispec.adapter.mjs'));
const WALKS = Number(arg('walks', 300));
const WALK_LEN = Number(arg('length', 40));
let seed = Number(arg('seed', 1)) >>> 0;
const rand = () => { seed = (seed + 0x6D2B79F5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

const COMMANDS = VERBS.flatMap((verb) => ROLES.map((role) => ({ verb, role })));
const keyOf = (m) => m.state + '|' + JSON.stringify(m.vars) + '|' + [...m.visited].sort().join(',');
const onceOf = (m) => (name) => m.visited.has(name);
const enabledRules = (m, c) => RULES.filter((r) => r.verb === c.verb && r.roles.includes(c.role) && r.from.includes(m.state) && r.guard(m, onceOf(m)));
const stepModel = (m, r) => { const vars = { ...m.vars, ...r.effect(m, onceOf(m)) }; const visited = new Set(m.visited); visited.add(r.to); return { state: r.to, vars, visited }; };

const results = Object.fromEntries(PROPERTIES.map((p) => [p, { id: p, status: 'pass', checks: 0, failure: null }]));
const witnesses = {};
const fail = (prop, seq, message) => { const r = results[prop]; if (r && r.status === 'pass') { r.status = 'fail'; r.failure = { sequence: seq.map((c) => c.role + ':' + c.verb), message }; } };

async function run(seq, adapterFactory) {
  const impl = await adapterFactory();
  let m = { state: INITIAL, vars: { ...INITIAL_VARS }, visited: new Set([INITIAL]) };
  const done = [];
  for (const c of seq) {
    done.push(c);
    const allowed = enabledRules(m, c);
    let accepted;
    try { accepted = (await impl.apply(c.verb, c.role)) === true; } catch { accepted = false; }
    const obs = await impl.snapshot();
    const obsVars = { ...m.vars, ...(obs.vars || {}) };
    results['GUARD:' + c.verb].checks++;
    if (!allowed.length) {
      if (accepted) {
        fail('GUARD:' + c.verb, done, 'Implementation accepted "' + c.verb + '" by ' + c.role + ' in ' + m.state + ', which the spec forbids.');
        for (const inv of INVARIANTS) if (inv.kind === 'only_roles' && inv.verb === c.verb && !inv.roles.includes(c.role)) fail(inv.id, done, c.role + ' was able to ' + c.verb + ': ' + inv.text);
        const after = new Set(m.visited); after.add(obs.state);
        for (const inv of INVARIANTS) if (inv.holds && !inv.holds({ state: obs.state, vars: obsVars }, (n) => after.has(n))) fail(inv.id, done, 'Reached ' + obs.state + ' ' + JSON.stringify(obsVars) + ', which breaks ' + inv.id + ': ' + inv.text);
        return { ok: false };
      }
      if (obs.state !== m.state) { fail('GUARD:' + c.verb, done, 'Implementation rejected "' + c.verb + '" but still changed state to ' + obs.state + '.'); return { ok: false }; }
    } else if (accepted) {
      const match = allowed.find((r) => r.to === obs.state && Object.entries(r.effect(m, onceOf(m))).every(([k, v]) => !(obs.vars && k in obs.vars) || obs.vars[k] === v));
      if (!match) { fail('GUARD:' + c.verb, done, '"' + c.verb + '" moved the ' + ENTITY + ' to ' + obs.state + ' with ' + JSON.stringify(obsVars) + ', but the spec allows ' + allowed.map((r) => r.to).join(' or ') + '.'); return { ok: false }; }
      m = stepModel(m, match);
      if (!witnesses[match.id]) witnesses[match.id] = { rule: match.id, trace: done.map((x) => ({ role: x.role, verb: x.verb })), finalState: obs.state, finalVars: { ...obsVars } };
    } else if (obs.state !== m.state) { fail('GUARD:' + c.verb, done, 'Implementation rejected "' + c.verb + '" but still changed state to ' + obs.state + '.'); return { ok: false }; }
    const s = { state: obs.state, vars: obsVars };
    for (const inv of INVARIANTS) {
      if (inv.kind === 'only_roles') { results[inv.id].checks++; continue; }
      results[inv.id].checks++;
      if (!inv.holds(s, onceOf(m))) { fail(inv.id, done, 'Reached ' + obs.state + ' ' + JSON.stringify(obsVars) + ', which breaks ' + inv.id + ': ' + inv.text); return { ok: false }; }
    }
    if (!accepted && allowed.length) return { ok: true, refined: true, m };
  }
  return { ok: true, m };
}

async function main() {
  const mod = await import(pathToFileURL(adapterPath).href);
  const factory = mod.createAdapter || mod.default;
  if (typeof factory !== 'function') throw new Error('The adapter must export createAdapter().');
  // Systematic coverage: shortest path to every reachable spec configuration, then every command there.
  const start = { state: INITIAL, vars: { ...INITIAL_VARS }, visited: new Set([INITIAL]) };
  const paths = new Map([[keyOf(start), { m: start, path: [] }]]);
  const queue = [keyOf(start)];
  for (let qi = 0; qi < queue.length && paths.size < 5000; qi++) {
    const { m, path } = paths.get(queue[qi]);
    for (const c of COMMANDS) for (const r of enabledRules(m, c)) {
      const n = stepModel(m, r); const k = keyOf(n);
      if (!paths.has(k)) { paths.set(k, { m: n, path: [...path, c] }); queue.push(k); }
    }
  }
  let tried = 0; let implUnreachable = 0;
  for (const { path } of paths.values()) {
    const pre = await run(path, factory);
    if (pre.refined) { implUnreachable++; continue; }
    if (!pre.ok) continue;
    for (const c of COMMANDS) { tried++; await run([...path, c], factory); }
  }
  for (let w = 0; w < WALKS; w++) {
    const seq = Array.from({ length: 1 + Math.floor(rand() * WALK_LEN) }, () => COMMANDS[Math.floor(rand() * COMMANDS.length)]);
    await run(seq, factory);
  }
  const props = PROPERTIES.map((p) => results[p]);
  const passed = props.filter((p) => p.status === 'pass').length;
  const summary = {
    verispec: 1, entity: ENTITY, contractHash: CONTRACT_HASH, suiteHash: SUITE_HASH, language: 'javascript',
    total: props.length, passed,
    coverage: { configurations: paths.size, commandsTried: tried, randomWalks: WALKS, implUnreachable },
    witnesses: Object.values(witnesses),
    properties: props,
  };
  console.log(JSON.stringify(summary, null, 2));
  process.exitCode = passed === props.length ? 0 : 1;
}
main().catch((e) => { console.error(e); process.exitCode = 2; });
