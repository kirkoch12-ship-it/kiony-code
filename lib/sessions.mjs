import { randomBytes } from 'node:crypto';

const SESSION_AGE = 30 * 864e5;
// Old records have no creation time. Give existing sign-ins a fixed transition window.
const LEGACY_EXPIRY = Date.UTC(2027, 0, 5);
const validToken = token => typeof token === 'string' && /^[0-9a-f]{48}$/.test(token);

export async function createSession(store, email) {
  const token = randomBytes(24).toString('hex');
  await store.setJSON(`s:${token}`, { email, expiresAt: Date.now() + SESSION_AGE });
  return token;
}

export async function sessionEmail(store, token) {
  if (!validToken(token)) return null;
  const record = await store.get(`s:${token}`, { consistency: 'strong' });
  if (!record) return null;
  if (!record.startsWith('{"email":')) return Date.now() < LEGACY_EXPIRY ? record : null;
  const { email, expiresAt } = JSON.parse(record);
  return typeof email === 'string' && Number.isFinite(expiresAt) && Date.now() < expiresAt ? email : null;
}

export async function revokeSession(store, token) {
  if (validToken(token)) await store.delete(`s:${token}`);
}

export { validToken };
