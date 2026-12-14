// Thin wrappers over Forge product fetch with readable errors.

import api, { route } from '@forge/api';

export class ApiError extends Error {
  constructor(status, body, message) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

const describe = (body) => {
  if (!body) return '';
  if (typeof body === 'string') return body.slice(0, 300);
  if (body.errorMessages?.length) return body.errorMessages.join('; ');
  if (body.errors && typeof body.errors === 'object') return Object.values(body.errors).join('; ');
  if (body.message) return body.message;
  if (body.errors?.[0]?.title) return body.errors[0].title;
  return JSON.stringify(body).slice(0, 300);
};

// mode: 'user' (act as the person) or 'app' (act as the app; callers must
// check the person's permissions themselves first).
export async function request(mode, product, path, init = {}) {
  const client = mode === 'app' ? api.asApp() : api.asUser();
  const headers = { Accept: 'application/json', ...(init.headers || {}) };
  let body = init.body;
  if (body && typeof body !== 'string') { body = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
  const call = product === 'jira' ? client.requestJira : client.requestConfluence;
  const res = await call.call(client, path, { ...init, headers, body });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  if (!res.ok) throw new ApiError(res.status, parsed, `${product === 'jira' ? 'Jira' : 'Confluence'} returned ${res.status}${describe(parsed) ? `: ${describe(parsed)}` : ''}`);
  return parsed;
}

export { route };

// True for errors that mean "no user context or no user consent", where the
// caller may fall back to app mode after checking permissions.
export function isAuthError(err) {
  if (!err) return false;
  if (err instanceof ApiError) return err.status === 401;
  const s = `${err.name || ''} ${err.code || ''} ${err.message || ''}`;
  return /NEEDS_AUTHENTICATION|NeedsAuthentication|authenticat|consent|asUser|no user|principal/i.test(s);
}
