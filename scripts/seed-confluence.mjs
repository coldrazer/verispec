#!/usr/bin/env node
// Create the two demo pages on your Confluence site, so the demo matches the video.
//
//   CONFLUENCE_SITE=your-site.atlassian.net \
//   CONFLUENCE_EMAIL=you@example.com \
//   CONFLUENCE_API_TOKEN=<token from id.atlassian.com/manage-profile/security/api-tokens> \
//   CONFLUENCE_SPACE=DEMO \
//   node scripts/seed-confluence.mjs            # creates Fulfillment Runbook, then Billing Policy v2
//   node scripts/seed-confluence.mjs --fix      # replaces the runbook with the corrected version
//   node scripts/seed-confluence.mjs --dry-run  # prints the page bodies, sends nothing
//
// It runs from your own computer with your own token. Nothing here is part of the Forge app.
import { readFileSync } from 'node:fs';
import { textToAdf } from '../src/core/adf.js';

const args = new Set(process.argv.slice(2));
const dry = args.has('--dry-run');
const fix = args.has('--fix');
const RUNBOOK = 'Fulfillment Runbook';
const POLICY = 'Billing Policy v2';
const read = (f) => readFileSync(new URL(`../demo/${f}`, import.meta.url), 'utf8').replace(/^#\s+.+\n/, '');

const env = (k) => {
  const v = process.env[k];
  if (!v && !dry) { console.error(`Set ${k} first (see the comment at the top of this file).`); process.exit(1); }
  return v;
};
const site = (env('CONFLUENCE_SITE') || 'example.atlassian.net').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
const auth = 'Basic ' + Buffer.from(`${env('CONFLUENCE_EMAIL')}:${env('CONFLUENCE_API_TOKEN')}`).toString('base64');
const spaceKey = env('CONFLUENCE_SPACE') || 'DEMO';

async function api(method, path, body) {
  const res = await fetch(`https://${site}/wiki${path}`, {
    method,
    headers: { Authorization: auth, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} failed (${res.status}): ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}
const adfBody = (md) => ({ representation: 'atlas_doc_format', value: JSON.stringify(textToAdf(md)) });

async function findPage(spaceId, title) {
  const r = await api('GET', `/api/v2/spaces/${spaceId}/pages?title=${encodeURIComponent(title)}&body-format=storage`);
  return r.results?.[0] || null;
}

async function upsert(spaceId, title, md) {
  const existing = await findPage(spaceId, title);
  if (existing) {
    const full = await api('GET', `/api/v2/pages/${existing.id}`);
    const page = await api('PUT', `/api/v2/pages/${existing.id}`, {
      id: existing.id, status: 'current', title, body: adfBody(md),
      version: { number: (full.version?.number || 1) + 1, message: 'VeriSpec demo seed' },
    });
    return { page, action: 'updated' };
  }
  const page = await api('POST', '/api/v2/pages', { spaceId, status: 'current', title, body: adfBody(md) });
  return { page, action: 'created' };
}
const urlOf = (p) => `${p._links?.base || `https://${site}/wiki`}${p._links?.webui || `/pages/${p.id}`}`;

const runbookMd = read(fix ? 'fulfillment-runbook-fixed.md' : 'fulfillment-runbook.md');
if (dry) {
  console.log(`--- ${RUNBOOK}${fix ? ' (fixed)' : ''} ---\n${JSON.stringify(textToAdf(runbookMd), null, 1).slice(0, 1500)}…`);
  console.log(`--- ${POLICY} ---\n${read('billing-policy-v2.md').replace('FULFILLMENT_RUNBOOK_URL', `https://${site}/wiki/spaces/${spaceKey}/pages/<runbook id>`)}`);
  process.exit(0);
}

const spaces = await api('GET', `/api/v2/spaces?keys=${encodeURIComponent(spaceKey)}`);
const space = spaces.results?.[0];
if (!space) { console.error(`No space with key ${spaceKey} on ${site}. Create it in Confluence first, or set CONFLUENCE_SPACE.`); process.exit(1); }

const rb = await upsert(space.id, RUNBOOK, runbookMd);
console.log(`${rb.action} ${RUNBOOK}${fix ? ' (corrected version)' : ''}: ${urlOf(rb.page)}`);
if (!fix) {
  const policyMd = read('billing-policy-v2.md').replace('FULFILLMENT_RUNBOOK_URL', urlOf(rb.page));
  const bp = await upsert(space.id, POLICY, policyMd);
  console.log(`${bp.action} ${POLICY}: ${urlOf(bp.page)}`);
  console.log(`\nNext: open ${POLICY}, type /VeriSpec to insert the macro, and publish.`);
} else {
  console.log('\nNext: press "Check spec again" in the macro or the Jira panel. The contradiction should be gone.');
}
