// Flatten an Atlassian Document Format (ADF) document into citable blocks.
//
// Each block keeps its position in the page so every compiled rule can point
// back to the exact paragraph, list item, table row or code block it came from.

const textOf = (node) => {
  if (!node) return '';
  if (node.type === 'text') {
    const code = (node.marks || []).some((m) => m.type === 'code');
    return code ? `\`${node.text}\`` : node.text;
  }
  if (node.type === 'hardBreak') return ' ';
  if (node.type === 'mention') return node.attrs?.text || '@someone';
  if (node.type === 'inlineCard') return node.attrs?.url || '';
  if (node.type === 'emoji') return node.attrs?.text || '';
  if (node.type === 'status') return node.attrs?.text || '';
  if (node.type === 'date') return node.attrs?.timestamp || '';
  return (node.content || []).map(textOf).join('');
};

const linksOf = (node, out = []) => {
  if (!node) return out;
  for (const m of node.marks || []) if (m.type === 'link' && m.attrs?.href) out.push(m.attrs.href);
  if ((node.type === 'inlineCard' || node.type === 'blockCard' || node.type === 'embedCard') && node.attrs?.url) out.push(node.attrs.url);
  for (const c of node.content || []) linksOf(c, out);
  return out;
};

export function adfToBlocks(adf) {
  const doc = typeof adf === 'string' ? JSON.parse(adf) : adf;
  const blocks = [];
  const tables = [];
  let heading = null;
  const push = (b) => { b.block = blocks.length + 1; b.heading = heading; blocks.push(b); return b; };

  const walk = (node, ctx = {}) => {
    if (!node) return;
    switch (node.type) {
      case 'doc':
        (node.content || []).forEach((c) => walk(c, ctx));
        return;
      case 'heading': {
        const t = textOf(node).trim();
        heading = t;
        push({ kind: 'heading', text: t, localId: node.attrs?.localId || null, level: node.attrs?.level });
        return;
      }
      case 'paragraph': {
        const t = textOf(node).trim();
        if (t) push({ kind: ctx.listItem ? 'listItem' : 'paragraph', text: t, localId: node.attrs?.localId || null });
        return;
      }
      case 'codeBlock':
        push({ kind: 'code', lang: (node.attrs?.language || '').toLowerCase(), text: textOf(node), localId: node.attrs?.localId || null });
        return;
      case 'bulletList':
      case 'orderedList':
        (node.content || []).forEach((li) => walk(li, ctx));
        return;
      case 'listItem':
        (node.content || []).forEach((c) => walk(c, { ...ctx, listItem: true }));
        return;
      case 'table': {
        const rows = (node.content || []).filter((r) => r.type === 'tableRow').map((r) =>
          (r.content || []).map((cell) => textOf(cell).trim()));
        if (!rows.length) return;
        const header = rows[0];
        const table = { header, rows: [] };
        for (const row of rows.slice(1)) {
          const b = push({ kind: 'tableRow', text: row.join(' | '), cells: row, header, localId: null });
          table.rows.push(b);
        }
        tables.push(table);
        return;
      }
      default:
        if (node.content) node.content.forEach((c) => walk(c, ctx));
    }
  };
  walk(doc);
  return { blocks, tables, links: [...new Set(linksOf(doc))] };
}

// Pull Confluence page IDs out of links found in a page (fallback for
// discovering linked specs when the Teamwork Graph is unavailable).
export function confluencePageIdsFromLinks(links) {
  const ids = new Set();
  for (const url of links) {
    const m = /\/wiki\/spaces\/[^/]+\/pages\/(\d+)/.exec(url) || /[?&]pageId=(\d+)/.exec(url);
    if (m) ids.add(m[1]);
  }
  return [...ids];
}

// Build a tiny ADF document from plain text (used by tests and the demo CLI).
export function textToAdf(text) {
  const content = [];
  const lines = text.split('\n');
  let list = null;
  let code = null;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (code) {
      if (line.startsWith('```')) { content.push({ type: 'codeBlock', attrs: { language: code.lang }, content: [{ type: 'text', text: code.lines.join('\n') }] }); code = null; }
      else code.lines.push(raw);
      continue;
    }
    if (line.startsWith('```')) { code = { lang: line.slice(3).trim(), lines: [] }; list = null; continue; }
    if (!line.trim()) { list = null; continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { list = null; content.push({ type: 'heading', attrs: { level: h[1].length }, content: inline(h[2]) }); continue; }
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (li) {
      if (!list) { list = { type: 'bulletList', content: [] }; content.push(list); }
      list.content.push({ type: 'listItem', content: [{ type: 'paragraph', content: inline(li[1]) }] });
      continue;
    }
    if (/^\|.*\|$/.test(line.trim())) {
      const cells = line.trim().slice(1, -1).split('|').map((c) => c.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
      let table = content[content.length - 1];
      if (!table || table.type !== 'table') { table = { type: 'table', content: [] }; content.push(table); }
      table.content.push({ type: 'tableRow', content: cells.map((c) => ({ type: 'tableCell', content: [{ type: 'paragraph', content: inline(c) }] })) });
      list = null;
      continue;
    }
    list = null;
    content.push({ type: 'paragraph', content: inline(line) });
  }
  return { type: 'doc', version: 1, content };
}

function inline(s) {
  const out = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  let m;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push({ type: 'text', text: s.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ type: 'text', text: m[1], marks: [{ type: 'code' }] });
    else if (m[2] !== undefined) out.push({ type: 'text', text: m[2], marks: [{ type: 'strong' }] });
    else out.push({ type: 'text', text: m[3], marks: [{ type: 'link', attrs: { href: m[4] } }] });
    last = re.lastIndex;
  }
  if (last < s.length) out.push({ type: 'text', text: s.slice(last) });
  return out.length ? out : [{ type: 'text', text: ' ' }];
}

// Build a Jira ADF comment that starts with an optional @mention of the
// assignee so Jira sends them a native notification when a receipt expires.
export function mentionCommentAdf(assignee, text) {
  const doc = textToAdf(text);
  if (assignee?.accountId && doc.content.length && doc.content[0].type === 'paragraph') {
    doc.content[0].content.unshift(
      { type: 'mention', attrs: { id: String(assignee.accountId), text: `@${assignee.displayName || 'assignee'}` } },
      { type: 'text', text: ' ' },
    );
  }
  return doc;
}
