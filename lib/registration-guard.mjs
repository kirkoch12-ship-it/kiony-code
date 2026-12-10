import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const cookieName = '__Host-kc_registration';
const dayMs = 864e5;
const strongJSON = { type: 'json', consistency: 'strong' };
const inboxTaken = { status: 409, error: 'На этот почтовый ящик уже есть аккаунт. Выбери «Войти».' };
const digest = value => createHash('sha256').update(value).digest('hex');

function networkOf(ip) {
  const version = typeof ip === 'string' ? isIP(ip) : 0;
  if (version === 4) return ip;
  if (version !== 6) return undefined;
  const address = new URL('http://[' + ip.split('%', 1)[0] + ']/').hostname.slice(1, -1);
  if (address.startsWith('::ffff:')) {
    const last = address.slice(7).split(':').map(group => Number.parseInt(group, 16));
    return [last[0] >> 8, last[0] & 255, last[1] >> 8, last[1] & 255].join('.');
  }
  const [first, last = ''] = address.split('::');
  const leading = first ? first.split(':') : [];
  const trailing = last ? last.split(':') : [];
  const prefix = [...leading, ...Array(8 - leading.length - trailing.length).fill('0'), ...trailing].slice(0, 4);
  return prefix.join(':') + '::/64';
}

export function registrationClient(req, ip) {
  const existing = /(?:^|;\s*)__Host-kc_registration=([0-9a-f]{48})(?:;|$)/.exec(req.headers.get('cookie') ?? '')?.[1];
  const browser = existing ?? randomBytes(24).toString('hex');
  const network = networkOf(ip);
  return {
    browser: digest(browser), network: network && digest(network),
    cookie: existing ? undefined : `${cookieName}=${browser}; Path=/; Max-Age=15552000; Secure; HttpOnly; SameSite=Lax`,
  };
}

function gmailInbox(email) {
  const match = /^([^@]+)@(?:gmail|googlemail)\.com$/.exec(email);
  if (!match) return undefined;
  const local = match[1].split('+', 1)[0].replaceAll('.', '');
  return local ? local + '@gmail.com' : undefined;
}

export async function claimRegistrationInbox(store, email) {
  const inbox = gmailInbox(email);
  if (!inbox) return true;
  const key = 'registration-inbox:' + digest(inbox);
  const owner = digest(email);
  const stored = await store.get(key, strongJSON);
  if (stored) return stored.owner === owner;
  if ((await store.setJSON(key, { owner }, { onlyIfNew: true })).modified) return true;
  return (await store.get(key, strongJSON))?.owner === owner;
}

export async function registrationGuard(store, email, client, { reserve = false, now = Date.now() } = {}) {
  const owner = digest(email);
  const inbox = gmailInbox(email);
  if (inbox) {
    const claimed = await store.get('registration-inbox:' + digest(inbox), strongJSON);
    if (claimed && claimed.owner !== owner) return inboxTaken;
    if (inbox !== email && await store.get('u:' + inbox, strongJSON)) return inboxTaken;
  }

  const day = Math.floor(now / dayMs);
  const weekStart = day - ((day + 3) % 7);
  const key = 'registration-limits:' + weekStart;
  const networkKey = client.network ? day + ':' + client.network : undefined;
  for (let attempt = 0; attempt < 8; attempt++) {
    const entry = await store.getWithMetadata(key, strongJSON);
    const limits = entry?.data ?? { browsers: {}, networks: {}, registered: {} };
    if (limits.registered[owner]) break;
    if (limits.browsers[client.browser]) {
      return { status: 429, error: 'С этого браузера уже зарегистрирован аккаунт на этой неделе.',
        retryAfter: Math.ceil(((weekStart + 7) * dayMs - now) / 1000) };
    }
    if (networkKey && (limits.networks[networkKey] ?? 0) >= 3) {
      return { status: 429, error: 'С этой сети сегодня уже зарегистрировано несколько аккаунтов. Попробуй завтра.',
        retryAfter: Math.ceil(((day + 1) * dayMs - now) / 1000) };
    }
    if (!reserve) return undefined;
    if (entry && !entry.etag) return { status: 503, error: 'Не удалось проверить лимит регистрации. Попробуй позже.' };
    const next = { browsers: { ...limits.browsers, [client.browser]: true },
      networks: networkKey ? { ...limits.networks, [networkKey]: (limits.networks[networkKey] ?? 0) + 1 } : limits.networks,
      registered: { ...limits.registered, [owner]: true },
    };
    const match = entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true };
    if ((await store.setJSON(key, next, match)).modified) break;
    if (attempt === 7) return { status: 503, error: 'Не удалось проверить лимит регистрации. Попробуй позже.' };
    await delay(12 * (attempt + 1));
  }
  if (reserve && !await claimRegistrationInbox(store, email)) return inboxTaken;
}
