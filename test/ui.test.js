// Smoke test of the built Custom UI in a simulated browser, using the preview
// data (real output of the app run against the fake site).
// Needs: npm run preview (the test script runs it first if missing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const root = fileURLToPath(new URL('../', import.meta.url));
const ready = existsSync(`${root}static/ui/preview/preview-data.js`) && existsSync(`${root}static/ui/preview/main.js`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(page) {
  const dom = new JSDOM('<!doctype html><main id="root" class="vs"></main>', { url: `file:///preview/${page}`, runScripts: 'outside-only', pretendToBeVisual: true });
  const errors = [];
  dom.window.addEventListener('error', (e) => errors.push(e.message));
  dom.window.console.error = (...a) => errors.push(a.join(' '));
  dom.window.open = () => null;
  dom.window.eval(readFileSync(`${root}static/ui/preview/preview-data.js`, 'utf8'));
  dom.window.eval(readFileSync(`${root}static/ui/preview/main.js`, 'utf8'));
  await wait(500);
  return { dom, doc: dom.window.document, errors };
}
const byText = (doc, sel, re) => [...doc.querySelectorAll(sel)].find((n) => re.test(n.textContent));

test('macro renders the verdict, graph and replays the counterexample', { skip: !ready && 'run npm run preview first' }, async () => {
  const { doc, errors } = await open('macro.html?');
  assert.deepEqual(errors, []);
  assert.match(doc.querySelector('.vs-head h2').textContent, /problems in this spec/);
  assert.equal(doc.querySelectorAll('.vs-graph .vs-node').length, 7);
  assert.ok(doc.querySelector('.vs-finding.is-selected'), 'first error is selected');
  assert.match(doc.querySelector('.vs-step-count').textContent, /Start: Draft/);
  for (let i = 0; i < 4; i++) { byText(doc, '.vs-controls button', /^Next$/).click(); await wait(20); }
  assert.match(doc.querySelector('.vs-step-count').textContent, /Step 4 of 4/);
  assert.match(doc.querySelector('.vs-breaks').textContent, /INV-4 breaks here/);
  assert.doesNotMatch(doc.querySelector('#root').textContent, /null|undefined|NaN/);
  assert.ok(doc.querySelector('.vs-node.is-bad'), 'violating state marked');
  assert.ok(doc.querySelector('.vs-edge.is-hot'), 'current step edge highlighted');
  assert.match(doc.querySelector('.vs-unparsed summary').textContent, /1 sentence could not be formalized/);
});

test('macro files a contradiction blocker', { skip: !ready && 'run npm run preview first' }, async () => {
  const { doc } = await open('macro.html?');
  byText(doc, 'button', /File contradiction blocker/).click();
  await wait(300);
  assert.ok(doc.querySelector('#vs-project option'));
  doc.querySelector('#vs-blocks').value = 'shop-42';
  doc.querySelector('.vs-blocker form').dispatchEvent(new doc.defaultView.Event('submit', { cancelable: true }));
  await wait(300);
  assert.match(doc.querySelector('.vs-blocker').textContent, /Filed SHOP-101, blocking SHOP-42/);
});

test('Jira panel shows the open gate and the signed receipt', { skip: !ready && 'run npm run preview first' }, async () => {
  const { doc, errors } = await open('panel.html');
  assert.deepEqual(errors, []);
  assert.match(doc.querySelector('.vs-gate h2').textContent, /Ready for Done/);
  assert.match(doc.querySelector('.vs-receipt').textContent, /(\d+)\/\1 properties proven/);
  assert.match(doc.querySelector('.vs-receipt').textContent, /HMAC-SHA256, valid/);
  assert.doesNotMatch(doc.querySelector('#root').textContent, /null|undefined|NaN/);
  byText(doc, 'button', /Show state machine/).click();
  await wait(300);
  assert.match(doc.querySelector('.vs-head h2').textContent, /Every invariant holds/);
  byText(doc, 'button', /JavaScript tests/).click();
  await wait(300);
  assert.equal(doc.querySelectorAll('.vs-file textarea').length, 2);
});

test('Jira panel shows the blocked gate before any receipt', { skip: !ready && 'run npm run preview first' }, async () => {
  const { doc } = await open('panel.html?blocked');
  assert.match(doc.querySelector('.vs-gate h2').textContent, /Done is blocked/);
  assert.match(doc.querySelector('.vs-receipt').textContent, /No Verification Receipt yet/);
});

test('Jira project dashboard shows checked specs, receipt scores and blockers', { skip: !ready && 'run npm run preview first' }, async () => {
  const { doc, errors } = await open('dashboard.html');
  assert.deepEqual(errors, []);
  assert.match(doc.querySelector('.vs-head h2').textContent, /VeriSpec · SHOP/);
  assert.match(doc.querySelector('.vs-spec-card').textContent, /Billing Policy v2/);
  assert.match(doc.querySelector('.vs-spec-card').textContent, /12\/12 proven/);
  assert.match(doc.querySelector('.vs-blockers').textContent, /SHOP-100/);
  assert.doesNotMatch(doc.querySelector('#root').textContent, /null|undefined|NaN/);
});
