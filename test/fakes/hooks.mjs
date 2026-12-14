const MAP = {
  '@forge/api': new URL('./forge-api.mjs', import.meta.url).href,
  '@forge/kvs': new URL('./forge-kvs.mjs', import.meta.url).href,
};
export async function resolve(specifier, context, next) {
  if (MAP[specifier]) return { url: MAP[specifier], shortCircuit: true };
  return next(specifier, context);
}
