const data = (globalThis.__kvs ||= { values: new Map(), secrets: new Map() });
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
export const kvs = {
  get: async (k) => clone(data.values.get(k)),
  set: async (k, v) => {
    if (JSON.stringify(v).length > 240 * 1024) throw new Error(`KVS value for ${k} is over 240 KiB`);
    data.values.set(k, clone(v));
  },
  delete: async (k) => { data.values.delete(k); },
  getSecret: async (k) => data.secrets.get(k),
  setSecret: async (k, v) => { data.secrets.set(k, v); },
};
export default kvs;
