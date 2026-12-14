import { textToAdf } from '../../src/core/adf.js';

export const site = (globalThis.__site ||= createSite());

function createSite() {
  const s = {
    base: 'https://acme.atlassian.net/wiki',
    pages: new Map(),
    pageComments: [],
    issues: new Map(),
    links: [],
    calls: [],
    userAuthFails: false,
    permittedAccounts: new Set(['user-1']),
    nextIssue: 100,
    nextPage: 3000,
    allowReopen: true,
  };
  s.reset = () => {
    s.pages.clear(); s.pageComments = []; s.issues.clear(); s.links = []; s.calls = []; s.userAuthFails = false;
    s.permittedAccounts = new Set(['user-1']); s.nextIssue = 100; s.nextPage = 3000; s.allowReopen = true;
    const k = (globalThis.__kvs ||= { values: new Map(), secrets: new Map() }); k.values.clear(); k.secrets.clear();
  };
  s.addPage = (id, title, markdownOrAdf) => {
    const prev = s.pages.get(String(id));
    const adf = typeof markdownOrAdf === 'string' ? textToAdf(markdownOrAdf) : markdownOrAdf;
    s.pages.set(String(id), { id: String(id), title, spaceId: prev?.spaceId || '1', adf, version: (prev?.version || 0) + 1 });
  };
  s.addIssue = (key, summary, extra = {}) => {
    const id = String(10000 + s.issues.size);
    s.issues.set(key, {
      id, key, summary, status: extra.status || 'In Progress', statusCategory: extra.statusCategory || 'indeterminate',
      assignee: extra.assignee || null,
      properties: {}, comments: [], remoteLinks: [], projectKey: key.split('-')[0],
    });
    return id;
  };
  s.issue = (idOrKey) => s.issues.get(idOrKey) || [...s.issues.values()].find((i) => i.id === idOrKey);
  s.handle = (product, method, rawPath, body) => {
    const [path, qs] = rawPath.split('?');
    const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
    if (product === 'confluence') {
      const pagePayload = (p) => ({
        id: p.id, title: p.title, version: { number: p.version }, spaceId: p.spaceId || '1',
        body: { atlas_doc_format: { value: JSON.stringify(p.adf), representation: 'atlas_doc_format' } },
        _links: { base: s.base, webui: `/spaces/SHOP/pages/${p.id}/${encodeURIComponent(p.title)}` },
      });
      if (method === 'GET' && seg[2] === 'v2' && seg[3] === 'pages') {
        const p = s.pages.get(seg[4]);
        if (!p) return [404, { errors: [{ title: 'Page not found' }] }];
        return [200, pagePayload(p)];
      }
      if (method === 'GET' && seg[2] === 'v2' && seg[3] === 'spaces' && seg[5] === 'pages') {
        const spaceId = seg[4];
        const params = new URLSearchParams(qs || '');
        const title = params.get('title');
        const results = [...s.pages.values()]
          .filter((p) => (p.spaceId || '1') === spaceId && (!title || p.title === title))
          .map(pagePayload);
        return [200, { results }];
      }
      if (method === 'POST' && seg[2] === 'v2' && seg[3] === 'pages') {
        const id = String(s.nextPage++);
        const raw = body?.body?.value;
        const adf = typeof raw === 'string' ? JSON.parse(raw) : raw || { type: 'doc', content: [] };
        const p = { id, title: body.title, spaceId: String(body.spaceId || '1'), adf, version: 1 };
        s.pages.set(id, p);
        return [200, pagePayload(p)];
      }
      if (method === 'PUT' && seg[2] === 'v2' && seg[3] === 'pages') {
        const p = s.pages.get(seg[4]);
        if (!p) return [404, { errors: [{ title: 'Page not found' }] }];
        const nextVer = body?.version?.number;
        if (nextVer !== p.version + 1) {
          return [409, { errors: [{ title: `Version conflict: expected ${p.version + 1}, got ${nextVer}` }] }];
        }
        const raw = body?.body?.value;
        const adf = typeof raw === 'string' ? JSON.parse(raw) : raw || { type: 'doc', content: [] };
        const updated = { ...p, title: body.title || p.title, adf, version: nextVer };
        s.pages.set(p.id, updated);
        return [200, pagePayload(updated)];
      }
      if (method === 'POST' && seg[2] === 'v2' && seg[3] === 'footer-comments') {
        const entry = { id: `fc-${s.pageComments.length + 1}`, pageId: String(body.pageId), body: body.body };
        s.pageComments.push(entry);
        return [201, entry];
      }
      if (method === 'POST' && seg.at(-1) === 'check') return [200, { hasPermission: s.permittedAccounts.has(body?.subject?.identifier) }];
      return [404, { message: `no fake for ${method} ${path}` }];
    }
    // Jira
    const r = seg.slice(3); // after rest/api/3
    if (r[0] === 'issue' && r.length === 2 && method === 'GET') {
      const i = s.issue(r[1]);
      if (!i) return [404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] }];
      return [200, {
        id: i.id, key: i.key,
        fields: {
          summary: i.summary,
          status: { name: i.status, statusCategory: { key: i.statusCategory || 'indeterminate' } },
          project: { key: i.projectKey, id: '1' },
          assignee: i.assignee,
        },
      }];
    }
    if (r[0] === 'issue' && r[2] === 'transitions' && method === 'GET') {
      const transitions = s.allowReopen
        ? [{ id: '21', name: 'In Progress', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } }]
        : [];
      return [200, { transitions }];
    }
    if (r[0] === 'issue' && r[2] === 'transitions' && method === 'POST') {
      const i = s.issue(r[1]);
      if (!i) return [404, { errorMessages: ['Issue not found'] }];
      if (String(body?.transition?.id) === '21') { i.status = 'In Progress'; i.statusCategory = 'indeterminate'; }
      return [204, null];
    }
    if (r[0] === 'issue' && r[2] === 'properties' && method === 'PUT') { s.issue(r[1]).properties[r[3]] = body; return [200, {}]; }
    if (r[0] === 'issue' && r[2] === 'comment' && method === 'POST') { s.issue(r[1]).comments.push(body.body); return [201, { id: 'c1' }]; }
    if (r[0] === 'issue' && r[2] === 'remotelink' && method === 'POST') { s.issue(r[1]).remoteLinks.push(body.object); return [201, { id: 1 }]; }
    if (r[0] === 'project' && r[1] === 'search') return [200, { values: [{ id: '1', key: 'SHOP', name: 'Shop', style: 'classic' }] }];
    if (r[0] === 'issue' && r[1] === 'createmeta') return [200, { issueTypes: [{ id: '1', name: 'Task', subtask: false }, { id: '2', name: 'Bug', subtask: false }, { id: '3', name: 'Sub-task', subtask: true }] }];
    if (r[0] === 'issue' && r.length === 1 && method === 'POST') {
      const key = `${body.fields.project.key}-${s.nextIssue++}`;
      const id = s.addIssue(key, body.fields.summary);
      Object.assign(s.issue(key), { fields: body.fields });
      return [201, { id, key }];
    }
    if (r[0] === 'issueLink' && method === 'POST') { s.links.push(body); return [201, {}]; }
    if (r[0] === 'permissions' && r[1] === 'check' && method === 'POST') {
      const ok = s.permittedAccounts.has(body.accountId);
      return [200, { projectPermissions: body.projectPermissions[0].permissions.map((p) => ({ permission: p, issues: ok ? body.projectPermissions[0].issues : [] })) }];
    }
    return [404, { errorMessages: [`no fake for ${method} ${path}${qs ? `?${qs}` : ''}`] }];
  };
  return s;
}
