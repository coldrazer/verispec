import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { textToAdf } from '../src/core/adf.js';

export const demo = (name) => readFileSync(fileURLToPath(new URL(`../demo/${name}`, import.meta.url)), 'utf8');
export const doc = (text, i = 0) => ({
  pageId: String(100 + i), title: (/^#\s+(.+)$/m.exec(text) || [, `Page ${i}`])[1], url: `https://x.atlassian.net/wiki/p/${100 + i}`, version: 1, adf: textToAdf(text),
});
