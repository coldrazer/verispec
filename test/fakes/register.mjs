// Loaded with --import: points @forge/api and @forge/kvs at in-memory fakes so
// the Forge layer can be tested end to end without a site.
import { register } from 'node:module';
register(new URL('./hooks.mjs', import.meta.url));
