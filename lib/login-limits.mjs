import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

const windowMs = 15 * 60 * 1000;
const strongJSON = { type: 'json', consistency: 'strong' };

async function takeAttempt(store, bucket, value, limit, now) {
  const digest = createHash('sha256').update(value).digest('hex');
  const key = 'auth-attempts:' + bucket + ':' + digest;
  for (let attempt = 0; attempt < 6; attempt++) {
    const entry = await store.getWithMetadata(key, strongJSON);
    if (entry && !entry.etag) break;
    const sameWindow = entry?.data.resetAt > now;
    const count = sameWindow ? entry.data.count : 0;
    const resetAt = sameWindow ? entry.data.resetAt : now + windowMs;
    if (count >= limit) return Math.ceil((resetAt - now) / 1000);
    const condition = entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true };
    if ((await store.setJSON(key, { resetAt, count: count + 1 }, condition)).modified) return 0;
  }
  return 60;
}

export function reservePasswordNetworkAttempt(store, ip, now = Date.now()) {
  return typeof ip === 'string' && isIP(ip) ? takeAttempt(store, 'password-network', ip, 30, now) : 0;
}

export function reservePasswordAccountAttempt(store, email, now = Date.now()) {
  return takeAttempt(store, 'account', email, 10, now);
}

export function reserveEmailNetworkAttempt(store, ip, now = Date.now()) {
  return typeof ip === 'string' && isIP(ip) ? takeAttempt(store, 'email-network', ip, 8, now) : 0;
}
