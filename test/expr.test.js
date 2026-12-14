import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, check, evaluate, print, ExprError } from '../src/core/expr.js';

const scope = { states: new Set(['Draft', 'Paid']), vars: new Map([['n', { type: 'int' }], ['ok', { type: 'bool' }]]) };

test('parses precedence and words', () => {
  const { ast } = check('ok and n >= 2 or not ok', scope);
  assert.equal(print(ast), 'ok && n >= 2 || !ok');
  assert.equal(evaluate(ast, { state: 'Draft', vars: { ok: true, n: 3 }, once: () => false }), true);
  assert.equal(evaluate(ast, { state: 'Draft', vars: { ok: true, n: 1 }, once: () => false }), false);
});

test('state constants, once() and printing to js/py', () => {
  const { ast, onceStates } = check('state == Paid && !once(Draft)', scope);
  assert.deepEqual([...onceStates], ['Draft']);
  assert.equal(print(ast, 'js'), 's.state === "Paid" && !once("Draft")');
  assert.equal(print(ast, 'py'), 's["state"] == "Paid" and (not once("Draft"))');
});

test('type errors are reported', () => {
  assert.throws(() => check('n && ok', scope), ExprError);
  assert.throws(() => check('state == 3', scope), ExprError);
  assert.throws(() => check('missing', scope), /Unknown name/);
  assert.throws(() => parse('(ok'), ExprError);
});

test('arithmetic', () => {
  const { ast } = check('n + 1 <= 3 - 1', scope);
  assert.equal(evaluate(ast, { state: 'Draft', vars: { n: 1 }, once: () => false }), true);
  assert.equal(evaluate(ast, { state: 'Draft', vars: { n: 2 }, once: () => false }), false);
});
