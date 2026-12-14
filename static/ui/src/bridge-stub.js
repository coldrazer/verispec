// Stand-in for @forge/bridge in the local preview build only.
const off = () => { throw new Error('Not available in the local preview.'); };
export const invoke = off;
export const requestTeamworkGraph = off;
export const showFlag = () => {};
export const router = { open: async () => {}, navigate: async () => {} };
export const view = { getContext: off, theme: { enable: async () => {} } };
