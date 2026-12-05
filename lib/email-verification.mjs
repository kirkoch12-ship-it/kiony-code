import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

const codeLifetime = 10 * 60 * 1000;
const maxAttempts = 5;
const config = () => ({
  key: process.env.RESEND_API_KEY?.trim(),
  from: process.env.REGISTRATION_EMAIL_FROM?.trim(),
});
const codeHash = (key, email, code) => createHmac('sha256', key).update(email + ':' + code).digest('hex');
const ok = body => ({ status: 200, body });
const fail = (status, error) => ({ status, body: { error } });

export async function reserveEmail(store, now) {
  const id = 'verify-send-count:' + new Date(now).toISOString().slice(0, 10);
  for (let retry = 0; retry < 5; retry++) {
    const entry = await store.getWithMetadata(id, { type: 'json' });
    const count = entry?.data?.count || 0;
    if (count >= 100) return false;
    const match = entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true };
    if ((await store.setJSON(id, { count: count + 1 }, match)).modified) return true;
  }
  return false;
}

export async function verifyRegistration(store, email, code) {
  const { key, from } = config();
  if (!key || !from) return fail(503, 'Отправка кодов регистрации пока недоступна.');
  const id = 'verify-email:' + email;
  const previous = await store.getWithMetadata(id, { type: 'json' });
  const match = previous ? { onlyIfMatch: previous.etag } : { onlyIfNew: true };
  const now = Date.now();

  if (code === undefined) {
    if (previous && now - previous.data.sentAt < 60000) return fail(429, 'Подожди минуту перед повторной отправкой.');
    const pin = String(randomInt(0, 1000000)).padStart(6, '0');
    const challenge = { digest: codeHash(key, email, pin), expires: now + codeLifetime, sentAt: now, attempts: 0 };
    if (!(await store.setJSON(id, challenge, match)).modified) return fail(429, 'Попробуй ещё раз через минуту.');
    if (!await reserveEmail(store, now)) return fail(429, 'Лимит отправки кодов исчерпан. Попробуй позже.');
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [email], subject: 'Код регистрации Kiony Code', text: `Твой код подтверждения: ${pin}. Он действует 10 минут.` }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => null);
    if (!response?.ok) return fail(503, 'Не удалось отправить письмо. Попробуй чуть позже.');
    return ok({ verificationRequired: true });
  }

  const pending = previous?.data;
  if (!pending || pending.expires <= now || pending.attempts >= maxAttempts) {
    return fail(400, 'Код просрочен или исчерпаны попытки. Запроси новый код.');
  }
  const valid = typeof code === 'string' && /^\d{6}$/.test(code)
    && timingSafeEqual(Buffer.from(codeHash(key, email, code)), Buffer.from(pending.digest));
  if (!(await store.setJSON(id, {
    ...pending, attempts: pending.attempts + 1, expires: valid ? 0 : pending.expires,
  }, match)).modified) return fail(409, 'Код уже проверяется. Попробуй ещё раз.');
  return valid ? ok({ verified: true }) : fail(400, 'Неверный код подтверждения.');
}
