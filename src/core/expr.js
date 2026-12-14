// VeriSpec guard / invariant expression language.
//
// A deliberately small, total, side-effect-free language so the model checker
// is deterministic and every expression can be printed back to JavaScript and
// Python for generated property tests.
//
//   expr   := or
//   or     := and (('||' | 'or') and)*
//   and    := not (('&&' | 'and') not)*
//   not    := ('!' | 'not') not | cmp
//   cmp    := sum (('==' | '!=' | '<' | '<=' | '>' | '>=') sum)?
//   sum    := atom (('+' | '-') atom)*
//   atom   := number | true | false | ident | once(State) | '(' expr ')'
//
// Identifiers resolve to, in order: `state` (current state), a declared
// variable, or a declared state name (an enum constant).
// `once(S)` is true when the run has visited state S at any point so far.

export class ExprError extends Error {}

const TOKEN_RE = /\s*(?:(\d+)|(&&|\|\||==|!=|<=|>=|[()!<>+\-,])|([A-Za-z_][A-Za-z0-9_]*))/y;

export function tokenize(src) {
  const tokens = [];
  TOKEN_RE.lastIndex = 0;
  let pos = 0;
  const s = String(src);
  while (pos < s.length) {
    if (/^\s*$/.test(s.slice(pos))) break;
    TOKEN_RE.lastIndex = pos;
    const m = TOKEN_RE.exec(s);
    if (!m) throw new ExprError(`Unexpected character at ${pos} in "${s}"`);
    pos = TOKEN_RE.lastIndex;
    if (m[1] !== undefined) tokens.push({ k: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) tokens.push({ k: 'op', v: m[2] });
    else {
      const w = m[3];
      const lw = w.toLowerCase();
      if (lw === 'and') tokens.push({ k: 'op', v: '&&' });
      else if (lw === 'or') tokens.push({ k: 'op', v: '||' });
      else if (lw === 'not') tokens.push({ k: 'op', v: '!' });
      else if (lw === 'true' || lw === 'false') tokens.push({ k: 'bool', v: lw === 'true' });
      else tokens.push({ k: 'id', v: w });
    }
  }
  return tokens;
}

export function parse(src) {
  const toks = tokenize(src);
  let i = 0;
  const peek = () => toks[i];
  const isOp = (v) => toks[i] && toks[i].k === 'op' && toks[i].v === v;
  const expect = (v) => {
    if (!isOp(v)) throw new ExprError(`Expected "${v}" in "${src}"`);
    i++;
  };
  function or() {
    let a = and();
    while (isOp('||')) { i++; a = { t: 'bin', op: '||', a, b: and() }; }
    return a;
  }
  function and() {
    let a = not();
    while (isOp('&&')) { i++; a = { t: 'bin', op: '&&', a, b: not() }; }
    return a;
  }
  function not() {
    if (isOp('!')) { i++; return { t: 'un', op: '!', a: not() }; }
    return cmp();
  }
  function cmp() {
    const a = sum();
    const t = peek();
    if (t && t.k === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(t.v)) {
      i++;
      return { t: 'bin', op: t.v, a, b: sum() };
    }
    return a;
  }
  function sum() {
    let a = atom();
    while (isOp('+') || isOp('-')) {
      const op = toks[i++].v;
      a = { t: 'bin', op, a, b: atom() };
    }
    return a;
  }
  function atom() {
    const t = toks[i++];
    if (!t) throw new ExprError(`Unexpected end of expression "${src}"`);
    if (t.k === 'num') return { t: 'lit', v: t.v };
    if (t.k === 'bool') return { t: 'lit', v: t.v };
    if (t.k === 'op' && t.v === '(') { const e = or(); expect(')'); return e; }
    if (t.k === 'op' && t.v === '-') { const e = atom(); return { t: 'bin', op: '-', a: { t: 'lit', v: 0 }, b: e }; }
    if (t.k === 'id') {
      if (t.v === 'once' && isOp('(')) {
        i++;
        const s = toks[i++];
        if (!s || s.k !== 'id') throw new ExprError(`once(...) needs a state name in "${src}"`);
        expect(')');
        return { t: 'once', s: s.v };
      }
      return { t: 'id', n: t.v };
    }
    throw new ExprError(`Unexpected token "${t.v}" in "${src}"`);
  }
  const e = or();
  if (i < toks.length) throw new ExprError(`Unexpected "${toks[i].v}" in "${src}"`);
  return e;
}

// Resolve identifiers against a model scope and type-check.
// scope = { states: Set<string>, vars: Map<name, {type,min,max}> }
// Returns { ast, type, onceStates: Set<string> }.
export function check(src, scope) {
  const ast = typeof src === 'string' ? parse(src) : src;
  const onceStates = new Set();
  function walk(n) {
    switch (n.t) {
      case 'lit': return typeof n.v === 'boolean' ? 'bool' : 'int';
      case 'once':
        if (!scope.states.has(n.s)) throw new ExprError(`once(${n.s}): unknown state`);
        onceStates.add(n.s);
        return 'bool';
      case 'id': {
        if (n.n === 'state') { n.r = 'state'; return 'state'; }
        if (scope.vars.has(n.n)) { n.r = 'var'; return scope.vars.get(n.n).type; }
        if (scope.states.has(n.n)) { n.r = 'const'; return 'state'; }
        throw new ExprError(`Unknown name "${n.n}"`);
      }
      case 'un': {
        const ta = walk(n.a);
        if (ta !== 'bool') throw new ExprError(`"!" needs a boolean`);
        return 'bool';
      }
      case 'bin': {
        const ta = walk(n.a), tb = walk(n.b);
        if (n.op === '&&' || n.op === '||') {
          if (ta !== 'bool' || tb !== 'bool') throw new ExprError(`"${n.op}" needs booleans`);
          return 'bool';
        }
        if (n.op === '==' || n.op === '!=') {
          if (ta !== tb) throw new ExprError(`Cannot compare ${ta} with ${tb}`);
          return 'bool';
        }
        if (ta !== 'int' || tb !== 'int') throw new ExprError(`"${n.op}" needs numbers`);
        return n.op === '+' || n.op === '-' ? 'int' : 'bool';
      }
      default: throw new ExprError(`Bad node`);
    }
  }
  const type = walk(ast);
  return { ast, type, onceStates };
}

// env = { state: string, vars: object, once: (stateName) => boolean }
export function evaluate(n, env) {
  switch (n.t) {
    case 'lit': return n.v;
    case 'once': return env.once(n.s);
    case 'id':
      if (n.r === 'state') return env.state;
      if (n.r === 'var') return env.vars[n.n];
      return n.n; // state constant
    case 'un': return !evaluate(n.a, env);
    case 'bin': {
      if (n.op === '&&') return evaluate(n.a, env) && evaluate(n.b, env);
      if (n.op === '||') return evaluate(n.a, env) || evaluate(n.b, env);
      const a = evaluate(n.a, env), b = evaluate(n.b, env);
      switch (n.op) {
        case '==': return a === b;
        case '!=': return a !== b;
        case '<': return a < b;
        case '<=': return a <= b;
        case '>': return a > b;
        case '>=': return a >= b;
        case '+': return a + b;
        case '-': return a - b;
      }
    }
  }
  throw new ExprError('Bad node');
}

const PREC = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '<=': 4, '>': 4, '>=': 4, '+': 5, '-': 5 };

// Print a resolved AST. `lang` is 'spec' | 'js' | 'py'.
// For js/py, generated code exposes `s` (snapshot {state, vars}) and `once(name)`.
export function print(n, lang = 'spec', parentPrec = 0) {
  const P = (x, p) => print(x, lang, p);
  switch (n.t) {
    case 'lit':
      if (typeof n.v === 'boolean') return lang === 'py' ? (n.v ? 'True' : 'False') : String(n.v);
      return String(n.v);
    case 'once':
      return lang === 'spec' ? `once(${n.s})` : `once(${JSON.stringify(n.s)})`;
    case 'id':
      if (lang === 'spec') return n.n;
      if (n.r === 'state') return lang === 'py' ? 's["state"]' : 's.state';
      if (n.r === 'var') return lang === 'py' ? `s["vars"][${JSON.stringify(n.n)}]` : `s.vars[${JSON.stringify(n.n)}]`;
      return JSON.stringify(n.n);
    case 'un': {
      const inner = P(n.a, 6);
      return lang === 'py' ? `(not ${inner})` : `!${inner}`;
    }
    case 'bin': {
      const p = PREC[n.op];
      let op = n.op;
      if (lang === 'py') op = n.op === '&&' ? 'and' : n.op === '||' ? 'or' : n.op;
      if (lang === 'js') op = n.op === '==' ? '===' : n.op === '!=' ? '!==' : n.op;
      const out = `${P(n.a, p)} ${op} ${P(n.b, p + 1)}`;
      return p < parentPrec ? `(${out})` : out;
    }
  }
  throw new ExprError('Bad node');
}
