import { textToAdf } from '../../src/core/adf.js';

export const site = (globalThis.__site ||= createSite());

function createSite() {
  const s = {
    base: 'https://acme.atlassian.net/wiki',
    pages: new Map(),
    issues: new Map(),
    links: [],
    calls: [],
    userAuthFails: false,
    permittedAccounts: new Set(['user-1']),
    nextIssue: 100,
  };
  s.reset = () => {
    s.pages.clear(); s.issues.clear(); s.links = []; s.calls = []; s.userAuthFails = false;
    s.permittedAccounts = new Set(['user-1']); s.nextIssue = 100;
    const k = (globalThis.__kvs ||= { values: new Map(), secrets: new Map() }); k.values.clear(); k.secrets.clear();
  };
  s.addPage = (id, title, markdown) => {
    const prev = s.pages.get(String(id));
    s.pages.set(String(id), { id: String(id), title, adf: textToAdf(markdown), version: (prev?.version || 0) + 1 });
  };
  s.addIssue = (key, summary) => {
    const id = String(10000 + s.issues.size);
    s.issues.set(key, { id, key, summary, status: 'In Progress', properties: {}, comments: [], remoteLinks: [], projectKey: key.split('-')[0] });
    return id;
  };
  s.issue = (idOrKey) => s.issues.get(idOrKey) || [...s.issues.values()].find((i) => i.id === idOrKey);
  s.handle = (product, method, rawPath, body) => {
    const [path, qs] = rawPath.split('?');
    const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
    if (product === 'confluence') {
      if (method === 'GET' && seg[2] === 'v2' && seg[3] === 'pages') {
        const p = s.pages.get(seg[4]);
        if (!p) return [404, { errors: [{ title: 'Page not found' }] }];
        return [200, { id: p.id, title: p.title, version: { number: p.version }, spaceId: '1',
          body: { atlas_doc_format: { value: JSON.stringify(p.adf), representation: 'atlas_doc_format' } },
          _links: { base: s.base, webui: `/spaces/SHOP/pages/${p.id}/${encodeURIComponent(p.title)}` } }];
      }
      if (method === 'POST' && seg.at(-1) === 'check') return [200, { hasPermission: s.permittedAccounts.has(body?.subject?.identifier) }];
      return [404, { message: `no fake for ${method} ${path}` }];
    }
    // Jira
    const r = seg.slice(3); // after rest/api/3
    if (r[0] === 'issue' && r.length === 2 && method === 'GET') {
      const i = s.issue(r[1]);
      if (!i) return [404, { errorMessages: ['Issue does not exist or you do not have permission to see it.'] }];
      return [200, { id: i.id, key: i.key, fields: { summary: i.summary, status: { name: i.status, statusCategory: { key: 'indeterminate' } }, project: { key: i.projectKey, id: '1' } } }];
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
