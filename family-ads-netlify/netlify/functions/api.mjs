import { getStore } from '@netlify/blobs';
import { createHandler } from '../lib/handler.mjs';

const env = (name) => {
  try {
    if (globalThis.Netlify && globalThis.Netlify.env) return globalThis.Netlify.env.get(name);
  } catch (e) { /* 改用 process.env */ }
  return process.env[name];
};

const handle = createHandler({
  getStore: () => getStore({ name: 'family-ads', consistency: 'strong' }),
  getPasscode: () => env('FAMILY_PASSCODE'),
});

export default async (req) => handle(req);

export const config = { path: '/api/*' };
