import { randomBytes } from 'node:crypto';

const SESSION_AGE = 30 * 864e5;
// Old records have no creation time. Give existing sign-ins a fixed transition window.
const LEGACY_EXPIRY = Date.UTC(2027, 0, 5);
const validToken = token => typeof token === 'string' && /^[0-9a-f]{48}$/.test(token);
const validEmail = email => typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

export async function createSession(store, email) {
  const token = randomBytes(24).toString('hex');
  await store.setJSON(`s:${token}`, { email, expiresAt: Date.now() + SESSION_AGE });
  return token;
}

export async function sessionEmail(store, token) {
  if (!validToken(token)) return null;
  const record = await store.get(`s:${token}`, { consistency: 'strong' });
  if (!record) return null;
  if (!record.trimStart().startsWith('{')) return Date.now() < LEGACY_EXPIRY && validEmail(record) ? record : null;
  let session;
  try {
    session = JSON.parse(record);
  } catch {
    return null;
  }
  return validEmail(session?.email) && Number.isFinite(session.expiresAt) && Date.now() < session.expiresAt ? session.email : null;
}

export async function revokeSession(store, token) {
  if (validToken(token)) await store.delete(`s:${token}`);
}

export { validToken };
