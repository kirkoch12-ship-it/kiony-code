import { setTimeout as delay } from 'node:timers/promises';
import { PLANS, effective } from './plans.mjs';

const strong = { consistency: 'strong' };

export async function redeemCode(store, email, code, configuredCodes, extraCodes) {
  const key = `code:${code}`;
  let redemption = await store.get(key, strong);
  if (!redemption) {
    const list = JSON.parse(configuredCodes || '{}');
    const extra = extraCodes && !Object.hasOwn(list || {}, code) ? JSON.parse(extraCodes) : null;
    const configured = list && Object.hasOwn(list, code) ? list[code]
      : extra && Object.hasOwn(extra, code) ? extra[code] : undefined;
    const match = typeof configured === 'string' && /^([1-3]):([wm])$/.exec(configured);
    if (!match || !PLANS[Number(match[1])]) return { status: 404, error: 'Такого кода нет' };
    const at = Date.now();
    const claim = { email, plan: Number(match[1]), per: match[2], at, until: at + (match[2] === 'w' ? 7 : 30) * 864e5 };
    const created = await store.setJSON(key, claim, { onlyIfNew: true });
    redemption = created.modified ? JSON.stringify(claim) : await store.get(key, strong);
    if (!redemption) return { status: 503, error: 'Повтори активацию тем же кодом.' };
  }

  // Earlier versions marked redeemed codes with the owner's email as plain text.
  const claim = redemption.startsWith('{') ? JSON.parse(redemption) : null;
  if (claim?.email !== email) return { status: 409, error: 'Код уже использован' };
  const accountKey = `u:${email}`;
  for (let attempt = 0; attempt < 8; attempt++) {
    const entry = await store.getWithMetadata(accountKey, { ...strong, type: 'json' });
    if (!entry?.etag) break;
    const user = entry.data;
    const previous = user.lastRedemption;
    if (previous && (previous.at > claim.at || (previous.at === claim.at && previous.code >= code))) {
      const plan = effective(user);
      return { status: 200, replayed: true, plan: PLANS[plan.plan].name, per: plan.per, until: plan.until };
    }
    const updated = { ...user, plan: claim.plan, per: claim.per, until: claim.until, lastRedemption: { at: claim.at, code } };
    if ((await store.setJSON(accountKey, updated, { onlyIfMatch: entry.etag })).modified) {
      const plan = effective(updated);
      return { status: 200, plan: PLANS[plan.plan].name, per: plan.per, until: plan.until };
    }
    await delay(12 * (attempt + 1));
  }
  return { status: 503, error: 'Не удалось завершить активацию. Повтори с тем же кодом, он закреплён за твоим аккаунтом.' };
}
