// Builds a local preview of the Custom UI with real data from the demo specs,
// produced by running the app against the in-memory fake site.
// Run: npm run preview, then open static/ui/preview/macro.html or panel.html.
import { mkdirSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { site } from '../test/fakes/site.mjs';
import * as app from '../src/index.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const demo = (n) => readFileSync(`${root}demo/${n}`, 'utf8');
const USER = 'preview-user';
site.reset();
site.permittedAccounts.add(USER);
site.base = 'https://your-site.atlassian.net/wiki';
site.addPage('2000', 'Billing Policy v2', demo('billing-policy-v2.md').replace('FULFILLMENT_RUNBOOK_URL', `${site.base}/spaces/SHOP/pages/2001/Fulfillment+Runbook`));
site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook.md'));
site.addIssue('SHOP-42', 'Implement order state machine');

const call = (functionKey, payload, extension = {}) => app.handler({ call: { functionKey, payload }, context: { extension } }, { principal: { accountId: USER } });
const ctx = { principal: { accountId: USER } };
const out = {};
out.macro = await call('analyzePage', { pageId: '2000' }, { content: { id: '2000' } });
out.projects = await call('listProjects', {});
// Record one contradiction blocker so the dashboard preview shows it too.
const inv4Finding = out.macro.data.check.findings.find((f) => f.invariantId === 'INV-4');
await call('fileBlocker', { pageId: '2000', findingId: inv4Finding.id, projectKey: 'SHOP', blocksIssueKey: 'SHOP-42' });
// Panel: fixed spec, one rejected and one accepted receipt.
site.addPage('2001', 'Fulfillment Runbook', demo('fulfillment-runbook-fixed.md'));
await call('linkSpec', { issueKey: 'SHOP-42', pageRef: '2000' });
const tests = await app.generatePropertyTests({ issueKey: 'SHOP-42' }, ctx);
const dir = mkdtempSync(join(tmpdir(), 'vs-preview-'));
for (const f of ['order.mjs', 'order.fixed.mjs', 'verispec.adapter.mjs']) copyFileSync(`${root}demo/agent-workspace/${f}`, join(dir, f));
writeFileSync(join(dir, tests.files[0].path), tests.files[0].content);
const run = (impl) => { try { return execFileSync(process.execPath, [tests.files[0].path], { cwd: dir, env: { ...process.env, VERISPEC_IMPL: impl }, encoding: 'utf8' }); } catch (e) { return e.stdout; } };
out.panelBlocked = await call('issueState', { issueKey: 'SHOP-42' }, { issue: { key: 'SHOP-42' } });
await app.submitProofReceipt({ issueKey: 'SHOP-42', results: run('buggy'), commit: '9f2c1ab', repository: 'acme/shop', agent: 'Claude Code' }, ctx);
await app.submitProofReceipt({ issueKey: 'SHOP-42', results: run('fixed'), commit: '4be07d3', repository: 'acme/shop', agent: 'Claude Code' }, ctx);
out.panel = await call('issueState', { issueKey: 'SHOP-42' }, { issue: { key: 'SHOP-42' } });
out.contractView = await call('contractView', { issueKey: 'SHOP-42' }, { issue: { key: 'SHOP-42' } });
out.tests = await call('propertyTests', { issueKey: 'SHOP-42' }, { issue: { key: 'SHOP-42' } });
out.dashboard = await call('projectDashboard', { projectKey: 'SHOP' }, { project: { key: 'SHOP' } });

const shim = `window.__VERISPEC_DATA__ = ${JSON.stringify(out)};
(function () {
  var D = window.__VERISPEC_DATA__;
  var panelMode = /panel/.test(location.pathname) || /panel/.test(location.search);
  var dashMode = /dashboard/.test(location.pathname) || /dashboard/.test(location.search);
  var blocked = /blocked/.test(location.search);
  window.__VERISPEC_PREVIEW__ = {
    context: dashMode
      ? { siteUrl: 'https://your-site.atlassian.net', extension: { type: 'jira:projectPage', project: { key: 'SHOP' } } }
      : panelMode
        ? { siteUrl: 'https://your-site.atlassian.net', extension: { type: 'jira:issuePanel', issue: { key: 'SHOP-42' } } }
        : { siteUrl: 'https://your-site.atlassian.net', extension: { type: 'macro', content: { id: '2000' } } },
    invoke: function (name) {
      var map = {
        analyzePage: D.macro, cachedAnalysis: D.macro, listProjects: D.projects,
        issueState: blocked ? D.panelBlocked : D.panel, contractView: D.contractView, propertyTests: D.tests,
        projectDashboard: D.dashboard,
        fileBlocker: { ok: true, data: { key: 'SHOP-101', linked: 'SHOP-42' } },
        attachToIssue: { ok: true, data: { issueKey: 'SHOP-42' } },
        recheckIssue: { ok: true, data: {} }, linkSpec: { ok: true, data: {} },
        loadDemoSpecs: D.macro,
        toggleDemoRunbook: D.contractView
      };
      return new Promise(function (r) { setTimeout(function () { r(map[name] || { ok: false, error: 'Not in preview: ' + name }); }, 150); });
    }
  };
})();`;
const dest = `${root}static/ui/preview/`;
mkdirSync(dest, { recursive: true });
writeFileSync(`${dest}preview-data.js`, shim);
const html = readFileSync(`${root}static/ui/src/index.html`, 'utf8')
  .replace('href="styles.css"', 'href="../build/styles.css"')
  .replace('<script src="main.js"></script>', '<script src="preview-data.js"></script>\n  <script src="main.js"></script>');
writeFileSync(`${dest}macro.html`, html);
writeFileSync(`${dest}panel.html`, html);
writeFileSync(`${dest}dashboard.html`, html);
console.log('Preview written: static/ui/preview/macro.html, panel.html and dashboard.html (add ?blocked to panel.html for the blocked state)');
