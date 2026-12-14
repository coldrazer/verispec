// Generate deterministic, zero-dependency property tests from a VeriSpec IR.
//
// The generated runner drives the implementation through an adapter
// ({ apply(verb, role) -> boolean, snapshot() -> { state, vars } }) and checks:
//   * every invariant on every observed configuration, and
//   * conformance: the implementation never accepts an action the spec forbids
//     (wrong state, wrong role, guard false) and never lands somewhere the spec
//     does not allow.
// Coverage is systematic, not just random: it replays a shortest path to every
// reachable spec configuration and tries every (verb, role) command there, then
// adds seeded random walks. Output is a JSON summary the coding agent submits
// with submit_proof_receipt.

import { buildModel, contractHash, sha256 } from './ir.js';
import { print } from './expr.js';

const SUITE_PLACEHOLDER = '__VERISPEC_SUITE_HASH__';

function specParts(ir) {
  const { model, errors } = buildModel(ir);
  if (errors.length) throw new Error(`Spec does not type-check: ${errors.map((e) => e.message).join('; ')}`);
  const verbs = [...new Set(model.events.map((e) => e.verb))].sort();
  return { model, verbs };
}

export function propertyIds(ir) {
  const { model, verbs } = specParts(ir);
  return [...model.invariants.map((i) => i.id), ...verbs.map((v) => `GUARD:${v}`)];
}

function jsSuite(ir, meta) {
  const { model, verbs } = specParts(ir);
  const rules = model.events.map((e) => `  { id: ${JSON.stringify(e.id)}, verb: ${JSON.stringify(e.verb)}, from: ${JSON.stringify(e.from)}, to: ${JSON.stringify(e.to)}, roles: ${JSON.stringify(e.roles)},
    guard: (s, once) => ${e.guardAst ? print(e.guardAst, 'js') : 'true'},
    effect: (s, once) => ({ ${e.effectsAst.map((f) => `${JSON.stringify(f.var)}: ${print(f.ast, 'js')}`).join(', ')} }) },`).join('\n');
  const invs = model.invariants.map((i) => (i.kind === 'only_roles'
    ? `  { id: ${JSON.stringify(i.id)}, kind: 'only_roles', verb: ${JSON.stringify(i.verb)}, roles: ${JSON.stringify(i.roles)}, text: ${JSON.stringify(i.text)} },`
    : `  { id: ${JSON.stringify(i.id)}, kind: ${JSON.stringify(i.kind)}, text: ${JSON.stringify(i.text)}, holds: (s, once) => ${print(i.ast, 'js')} },`)).join('\n');
  const vars = Object.fromEntries(model.vars.map((v) => [v.name, v.init]));
  const roles = [...model.roles].sort();
  return `#!/usr/bin/env node
// VeriSpec property tests${meta.issueKey ? ` for ${meta.issueKey}` : ''}: ${model.entity}
// contract ${meta.contractHash}
// suite    ${SUITE_PLACEHOLDER}
// Generated deterministically from the verified spec. Do not edit: regenerate with
// the generate_property_tests tool if the spec changes.
//
// 1. Implement ./verispec.adapter.mjs (see the template that came with this file).
// 2. Run:  node verispec.properties.mjs [--adapter ./verispec.adapter.mjs] [--walks 300] [--seed 1]
// 3. Submit the JSON it prints with the submit_proof_receipt tool.
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const CONTRACT_HASH = ${JSON.stringify(meta.contractHash)};
const SUITE_HASH = ${JSON.stringify(SUITE_PLACEHOLDER)};
const ENTITY = ${JSON.stringify(model.entity)};
const INITIAL = ${JSON.stringify(model.initial)};
const INITIAL_VARS = ${JSON.stringify(vars)};
const ROLES = ${JSON.stringify(roles)};
const VERBS = ${JSON.stringify(verbs)};
const RULES = [
${rules}
];
const INVARIANTS = [
${invs}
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
`;
}

function jsAdapterTemplate(ir) {
  const { model, verbs } = specParts(ir);
  return `// verispec.adapter.mjs — connects the generated VeriSpec tests to your ${model.entity} code.
// createAdapter() must return a FRESH ${model.entity} each time.
//   apply(verb, role)  -> true if your code accepted the action, false if it refused it
//   snapshot()         -> { state, vars } using the spec's names
// Verbs: ${verbs.join(', ')}
// Roles: ${[...model.roles].sort().join(', ')}
// Vars:  ${model.vars.map((v) => `${v.name} (${v.type})`).join(', ') || 'none'}
// import { ${model.entity} } from './src/${model.entity.toLowerCase()}.js';

export async function createAdapter() {
  const subject = null; // e.g. new ${model.entity}()
  return {
    async apply(verb, role) {
      try {
        switch (verb) {
${verbs.map((v) => `          case ${JSON.stringify(v)}: /* subject.${v.replace(/\W+(\w)/g, (_, c) => c.toUpperCase())}({ role }) */ throw new Error('TODO');`).join('\n')}
          default: return false;
        }
        return true;
      } catch {
        return false;
      }
    },
    async snapshot() {
      return { state: subject.state, vars: { ${model.vars.map((v) => `${JSON.stringify(v.name)}: subject.${v.name}`).join(', ')} } };
    },
  };
}
`;
}

function pySuite(ir, meta) {
  const { model, verbs } = specParts(ir);
  const pyStr = (s) => JSON.stringify(s);
  const pyVal = (v) => (v === true ? 'True' : v === false ? 'False' : JSON.stringify(v));
  const rules = model.events.map((e) => `    {"id": ${pyStr(e.id)}, "verb": ${pyStr(e.verb)}, "from": ${JSON.stringify(e.from)}, "to": ${pyStr(e.to)}, "roles": ${JSON.stringify(e.roles)},
     "guard": lambda s, once: ${e.guardAst ? print(e.guardAst, 'py') : 'True'},
     "effect": lambda s, once: {${e.effectsAst.map((f) => `${pyStr(f.var)}: ${print(f.ast, 'py')}`).join(', ')}}},`).join('\n');
  const invs = model.invariants.map((i) => (i.kind === 'only_roles'
    ? `    {"id": ${pyStr(i.id)}, "kind": "only_roles", "verb": ${pyStr(i.verb)}, "roles": ${JSON.stringify(i.roles)}, "text": ${pyStr(i.text)}},`
    : `    {"id": ${pyStr(i.id)}, "kind": ${pyStr(i.kind)}, "text": ${pyStr(i.text)}, "holds": lambda s, once: ${print(i.ast, 'py')}},`)).join('\n');
  const vars = `{${model.vars.map((v) => `${pyStr(v.name)}: ${pyVal(v.init)}`).join(', ')}}`;
  return `#!/usr/bin/env python3
# VeriSpec property tests${meta.issueKey ? ` for ${meta.issueKey}` : ''}: ${model.entity}
# contract ${meta.contractHash}
# suite    ${SUITE_PLACEHOLDER}
# Generated deterministically from the verified spec. Do not edit.
# 1. Implement verispec_adapter.py with create_adapter().
# 2. Run:  python3 verispec_properties.py [--walks 300] [--seed 1]
# 3. Submit the JSON it prints with the submit_proof_receipt tool.
import json, sys, importlib

CONTRACT_HASH = ${pyStr(meta.contractHash)}
SUITE_HASH = ${pyStr(SUITE_PLACEHOLDER)}
ENTITY = ${pyStr(model.entity)}
INITIAL = ${pyStr(model.initial)}
INITIAL_VARS = ${vars}
ROLES = ${JSON.stringify([...model.roles].sort())}
VERBS = ${JSON.stringify(verbs)}
RULES = [
${rules}
]
INVARIANTS = [
${invs}
]
PROPERTIES = [i["id"] for i in INVARIANTS] + ["GUARD:" + v for v in VERBS]

def arg(name, dflt):
    return sys.argv[sys.argv.index("--" + name) + 1] if "--" + name in sys.argv else dflt

WALKS = int(arg("walks", 300)); WALK_LEN = int(arg("length", 40)); SEED = [int(arg("seed", 1)) & 0xFFFFFFFF]
def rand():
    SEED[0] = (SEED[0] * 1664525 + 1013904223) & 0xFFFFFFFF
    return SEED[0] / 4294967296

COMMANDS = [{"verb": v, "role": r} for v in VERBS for r in ROLES]
def key_of(m): return m["state"] + "|" + json.dumps(m["vars"], sort_keys=True) + "|" + ",".join(sorted(m["visited"]))
def once_of(m): return lambda name: name in m["visited"]
def enabled(m, c): return [r for r in RULES if r["verb"] == c["verb"] and c["role"] in r["roles"] and m["state"] in r["from"] and r["guard"](m, once_of(m))]
def step(m, r):
    v = dict(m["vars"]); v.update(r["effect"](m, once_of(m)))
    return {"state": r["to"], "vars": v, "visited": m["visited"] | {r["to"]}}

results = {p: {"id": p, "status": "pass", "checks": 0, "failure": None} for p in PROPERTIES}
witnesses = {}
def fail(prop, seq, msg):
    r = results.get(prop)
    if r and r["status"] == "pass":
        r["status"] = "fail"; r["failure"] = {"sequence": [c["role"] + ":" + c["verb"] for c in seq], "message": msg}

def run(seq, factory):
    impl = factory()
    m = {"state": INITIAL, "vars": dict(INITIAL_VARS), "visited": {INITIAL}}
    done = []
    for c in seq:
        done.append(c)
        allowed = enabled(m, c)
        try: accepted = impl.apply(c["verb"], c["role"]) is True
        except Exception: accepted = False
        obs = impl.snapshot(); ov = dict(m["vars"]); ov.update(obs.get("vars") or {})
        results["GUARD:" + c["verb"]]["checks"] += 1
        if not allowed:
            if accepted:
                fail("GUARD:" + c["verb"], done, "Implementation accepted %r by %s in %s, which the spec forbids." % (c["verb"], c["role"], m["state"]))
                for inv in INVARIANTS:
                    if inv["kind"] == "only_roles" and inv["verb"] == c["verb"] and c["role"] not in inv["roles"]:
                        fail(inv["id"], done, "%s was able to %s: %s" % (c["role"], c["verb"], inv["text"]))
                after = m["visited"] | {obs["state"]}
                for inv in INVARIANTS:
                    if "holds" in inv and not inv["holds"]({"state": obs["state"], "vars": ov}, lambda n: n in after):
                        fail(inv["id"], done, "Reached %s %s, which breaks %s: %s" % (obs["state"], json.dumps(ov), inv["id"], inv["text"]))
                return {"ok": False}
            if obs["state"] != m["state"]:
                fail("GUARD:" + c["verb"], done, "Implementation rejected %r but changed state." % c["verb"]); return {"ok": False}
        elif accepted:
            match = [r for r in allowed if r["to"] == obs["state"] and all(k not in (obs.get("vars") or {}) or obs["vars"][k] == v for k, v in r["effect"](m, once_of(m)).items())]
            if not match:
                fail("GUARD:" + c["verb"], done, "%r moved the %s to %s, but the spec allows %s." % (c["verb"], ENTITY, obs["state"], " or ".join(r["to"] for r in allowed))); return {"ok": False}
            m = step(m, match[0])
            if match[0]["id"] not in witnesses:
                witnesses[match[0]["id"]] = {"rule": match[0]["id"], "trace": [{"role": x["role"], "verb": x["verb"]} for x in done], "finalState": obs["state"], "finalVars": dict(ov)}
        elif obs["state"] != m["state"]:
            fail("GUARD:" + c["verb"], done, "Implementation rejected %r but changed state." % c["verb"]); return {"ok": False}
        s = {"state": obs["state"], "vars": ov}
        for inv in INVARIANTS:
            results[inv["id"]]["checks"] += 1
            if inv["kind"] != "only_roles" and not inv["holds"](s, once_of(m)):
                fail(inv["id"], done, "Reached %s %s, which breaks %s: %s" % (obs["state"], json.dumps(ov), inv["id"], inv["text"])); return {"ok": False}
        if not accepted and allowed: return {"ok": True, "refined": True}
    return {"ok": True}

def main():
    sys.path.insert(0, ".")
    mod = importlib.import_module(arg("adapter", "verispec_adapter"))
    factory = mod.create_adapter
    start = {"state": INITIAL, "vars": dict(INITIAL_VARS), "visited": {INITIAL}}
    paths = {key_of(start): (start, [])}; queue = [key_of(start)]; qi = 0
    while qi < len(queue) and len(paths) < 5000:
        m, path = paths[queue[qi]]; qi += 1
        for c in COMMANDS:
            for r in enabled(m, c):
                n = step(m, r); k = key_of(n)
                if k not in paths: paths[k] = (n, path + [c]); queue.append(k)
    tried = 0; unreachable = 0
    for _, path in list(paths.values()):
        pre = run(path, factory)
        if pre.get("refined"): unreachable += 1; continue
        if not pre["ok"]: continue
        for c in COMMANDS: tried += 1; run(path + [c], factory)
    for _ in range(WALKS):
        seq = [COMMANDS[int(rand() * len(COMMANDS))] for _ in range(1 + int(rand() * WALK_LEN))]
        run(seq, factory)
    props = [results[p] for p in PROPERTIES]
    passed = sum(1 for p in props if p["status"] == "pass")
    print(json.dumps({"verispec": 1, "entity": ENTITY, "contractHash": CONTRACT_HASH, "suiteHash": SUITE_HASH, "language": "python",
        "total": len(props), "passed": passed,
        "coverage": {"configurations": len(paths), "commandsTried": tried, "randomWalks": WALKS, "implUnreachable": unreachable},
        "witnesses": list(witnesses.values()),
        "properties": props}, indent=2))
    sys.exit(0 if passed == len(props) else 1)

if __name__ == "__main__":
    main()
`;
}

function pyAdapterTemplate(ir) {
  const { model, verbs } = specParts(ir);
  return `# verispec_adapter.py: connects the generated VeriSpec tests to your ${model.entity} code.
# create_adapter() must return a FRESH ${model.entity} each time.
#   apply(verb, role) -> True if your code accepted the action, False if it refused it
#   snapshot()        -> {"state": ..., "vars": {...}} using the spec's names
# Verbs: ${verbs.join(', ')}
# Roles: ${[...model.roles].sort().join(', ')}

class _Adapter:
    def __init__(self):
        self.subject = None  # e.g. ${model.entity}()

    def apply(self, verb, role):
        try:
            # dispatch on verb, e.g. if verb == "${verbs[0] || 'submit'}": self.subject.${(verbs[0] || 'submit').replace(/\W+/g, '_')}(role=role)
            raise NotImplementedError(verb)
        except Exception:
            return False

    def snapshot(self):
        return {"state": self.subject.state, "vars": {${model.vars.map((v) => `"${v.name}": self.subject.${v.name}`).join(', ')}}}

def create_adapter():
    return _Adapter()
`;
}

// Returns { language, filename, content, adapterFilename, adapterTemplate, suiteHash, contractHash, properties }
export function generatePropertyTests(ir, { language = 'javascript', issueKey = null } = {}) {
  const lang = /^py/i.test(language) ? 'python' : 'javascript';
  const hash = contractHash(ir);
  const meta = { contractHash: hash, issueKey };
  const raw = lang === 'python' ? pySuite(ir, meta) : jsSuite(ir, meta);
  const suiteHash = sha256(raw);
  return {
    language: lang,
    filename: lang === 'python' ? 'verispec_properties.py' : 'verispec.properties.mjs',
    content: raw.split(SUITE_PLACEHOLDER).join(suiteHash),
    adapterFilename: lang === 'python' ? 'verispec_adapter.py' : 'verispec.adapter.mjs',
    adapterTemplate: lang === 'python' ? pyAdapterTemplate(ir) : jsAdapterTemplate(ir),
    suiteHash,
    contractHash: hash,
    properties: propertyIds(ir),
    run: lang === 'python' ? 'python3 verispec_properties.py > verispec-results.json' : 'node verispec.properties.mjs > verispec-results.json',
  };
}

export function suiteHashes(ir, issueKey = null) {
  return ['javascript', 'python'].map((l) => generatePropertyTests(ir, { language: l, issueKey }).suiteHash);
}
