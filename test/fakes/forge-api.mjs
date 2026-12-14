// A tiny fake Atlassian site: Confluence pages and Jira issues in memory.
import { site } from './site.mjs';

export const route = (strings, ...values) =>
  strings.reduce((acc, s, i) => acc + s + (i < values.length ? encodeURIComponent(String(values[i])) : ''), '');

const response = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
  json: async () => body,
});

function client(mode) {
  const call = (product) => async (path, init = {}) => {
    if (mode === 'user' && site.userAuthFails) {
      const e = new Error('Authentication required');
      e.name = 'NEEDS_AUTHENTICATION_ERR';
      throw e;
    }
    site.calls.push({ mode, product, method: init.method || 'GET', path });
    const body = init.body ? JSON.parse(init.body) : undefined;
    const [status, out] = site.handle(product, init.method || 'GET', path, body, mode);
    return response(status, out);
  };
  return { requestJira: call('jira'), requestConfluence: call('confluence') };
}

const api = { asUser: () => client('user'), asApp: () => client('app') };
export default api;
