import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { readJSON, RequestBodyError } from '../../lib/api-body.mjs';
import { reserveEmailNetworkAttempt, reservePasswordAccountAttempt, reservePasswordNetworkAttempt } from '../../lib/login-limits.mjs';
import { registrationClient, registrationGuard } from '../../lib/registration-guard.mjs';
import { MODELS } from '../../lib/models.mjs';
import { kadoManagedKey } from '../../lib/kado.mjs';
import { FREE_MODEL_LIMITS, PLUS_MODEL_LIMITS, PRO_MODEL_LIMITS, REASONING_ALLOWANCES, PLANS, effective } from '../../lib/plans.mjs';
import { reserveEmail, verifyRegistration } from '../../lib/email-verification.mjs';
import { googleAuthConfig, verifiedGoogleAccount } from '../../lib/google-auth.mjs';
import { dailyUsage } from '../../lib/quota.mjs';
import { db, StorageConfigurationError } from '../../lib/store.mjs';
import { createSession, revokeSession, sessionEmail } from '../../lib/sessions.mjs';
import { redeemCode, availableCodes } from '../../lib/redemption.mjs';
import { cancelChatJob, chatRuntimeMs, finishChatJob, getChatJob } from '../../lib/chat-jobs.mjs';
import { chatHistory } from '../../lib/history.mjs';
import { browserCheckCooldownMs, browserCheckInput, browserCheckUsage, reserveBrowserCheck, runBrowserCheck } from '../../lib/browser-check.mjs';

export const config = { path: '/api/*' };

const json = (status, body, headers) => Response.json(body, {
  status, headers: { 'cache-control': 'no-store', ...headers },
});
const modelGroupRank = model => model.free ? 0 : model.plus ? 1 : model.pro ? 2 : 3;
const orderedModels = Object.entries(MODELS).sort(([, a], [, b]) =>
  modelGroupRank(a) - modelGroupRank(b) || a.output - b.output || a.capability - b.capability || a.input - b.input
);
const scrypt = promisify(crypto.scrypt);
const hashPw = async (pw, salt) => (await scrypt(pw, salt, 32)).toString('hex');
const loadUser = email => db().get(`u:${email}`, { type: 'json' });
const authBodyBytes = 32 * 1024;
const chatBodyBytes = 4 * 1024 * 1024;
const passwordLimited = seconds => json(429, { error: 'Слишком много попыток входа. Попробуй позже.' },
  { 'retry-after': String(seconds) });
const emailLimited = seconds => json(429, { error: 'Слишком много запросов на отправку кода. Попробуй позже.' },
  { 'retry-after': String(seconds) });

async function signupDenied(store, email, client, reserve = false) {
  const block = await registrationGuard(store, email, client, { reserve });
  if (block) return json(block.status, { error: block.error },
    block.retryAfter && { 'retry-after': String(block.retryAfter) });
}

const tokenOf = req => /^Bearer ([a-f0-9]{48})$/.exec(req.headers.get('authorization') || '')?.[1];
async function userOf(req) {
  const token = tokenOf(req);
  return token ? sessionEmail(db(), token) : null;
}

async function startSession(email) {
  return json(200, { token: await createSession(db(), email), email });
}

async function logout(req) {
  const token = tokenOf(req);
  if (token) await revokeSession(db(), token);
  return json(200, { signedOut: true });
}

async function googleAuth(req, client) {
  const config = googleAuthConfig();
  if (!config) return json(503, { error: 'Вход через Google пока не подключён' });
  const { idToken } = await readJSON(req, authBodyBytes);
  let account;
  try {
    account = await verifiedGoogleAccount(idToken, config);
  } catch {
    return json(503, { error: 'Не удалось проверить вход через Google. Попробуй ещё раз.' });
  }
  if (!account) return json(401, { error: 'Google не подтвердил вход' });

  const { email, uid } = account;
  let user = await loadUser(email);
  if (!user) {
    const store = db();
    const denied = await signupDenied(store, email, client, true);
    if (denied) return denied;
    const created = await store.setJSON(`u:${email}`, {
      googleUid: uid, plan: 0, per: 'm', until: 0, emailVerified: true,
    }, { onlyIfNew: true });
    if (created.modified) return startSession(email);
    user = await loadUser(email);
  }
  if (user?.googleUid !== uid) {
    return json(409, { error: 'Аккаунт с этой почтой уже есть. Войди обычным способом.' });
  }
  return startSession(email);
}

const workosEnabled = () => Boolean(process.env.WORKOS_API_KEY?.trim() && process.env.WORKOS_CLIENT_ID?.trim());

async function workosAuth(req, clientIp, client) {
  if (!workosEnabled()) return json(503, { error: 'Вход по коду пока недоступен' });
  const { email: raw, code, mode, password, challengeId } = await readJSON(req, authBodyBytes);
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: 'Неверная почта' });
  if (code !== undefined && (typeof code !== 'string' || !/^\d{6}$/.test(code))) {
    return json(400, { error: 'Введи шесть цифр из письма' });
  }

  if (mode !== 'register' && mode !== 'login') return json(400, { error: 'Выбери регистрацию или вход' });
  const registering = mode === 'register';
  if (registering && code === undefined && (typeof password !== 'string' || password.length < 6 || password.length > 256)) {
    return json(400, { error: 'Пароль должен содержать от 6 до 256 символов' });
  }
  const user = await loadUser(email);
  if (registering && user) return json(409, { error: 'Аккаунт уже есть. Выбери «Войти».' });
  if (!registering && !user) return json(404, { error: 'Аккаунт не найден. Выбери «Зарегистрироваться».' });

  const store = db();
  if (registering) {
    const denied = await signupDenied(store, email, client);
    if (denied) return denied;
  }
  const id = 'workos-challenge:' + email;
  const challenge = await store.getWithMetadata(id, { type: 'json' });
  const match = challenge ? { onlyIfMatch: challenge.etag } : { onlyIfNew: true };
  const now = Date.now();
  const apiKey = process.env.WORKOS_API_KEY.trim();
  const callWorkos = (path, body) => fetch('https://api.workos.com/user_management/' + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);

  if (code === undefined) {
    if (challenge && now - challenge.data.sentAt < 60000) {
      return json(429, { error: 'Подожди минуту перед повторной отправкой' });
    }
    const retry = await reserveEmailNetworkAttempt(store, clientIp, now);
    if (retry) return emailLimited(retry);
    const challengeId = crypto.randomBytes(24).toString('hex');
    const salt = registering ? crypto.randomBytes(16).toString('hex') : null;
    const credentials = registering ? { salt, hash: await hashPw(password, salt) } : null;
    if (!(await store.setJSON(id, { sentAt: now, attempts: 0, mode, challengeId, credentials }, match)).modified || !await reserveEmail(store, now)) {
      return json(429, { error: 'Лимит отправки кодов исчерпан. Попробуй позже.' });
    }
    const response = await callWorkos('magic_auth', { email });
    if (!response?.ok) return json(503, { error: 'Не удалось отправить код. Попробуй чуть позже.' });
    return json(200, { verificationRequired: true, challengeId });
  }

  if (!challenge || typeof challengeId !== 'string' || challenge.data.challengeId !== challengeId || challenge.data.mode !== mode || now - challenge.data.sentAt >= 600000 || challenge.data.attempts >= 5) {
    return json(400, { error: 'Код просрочен или исчерпаны попытки. Запроси новый код.' });
  }
  if (!(await store.setJSON(id, { ...challenge.data, attempts: challenge.data.attempts + 1 }, match)).modified) {
    return json(409, { error: 'Попробуй подтвердить код ещё раз' });
  }
  const response = await callWorkos('authenticate', {
    client_id: process.env.WORKOS_CLIENT_ID.trim(), client_secret: apiKey, email, code,
    grant_type: 'urn:workos:oauth:grant-type:magic-auth:code',
  });
  if (!response || response.status >= 500) return json(503, { error: 'Не удалось проверить код. Попробуй ещё раз.' });
  if (!response.ok) return json(400, { error: 'Код не подошёл. Проверь его или запроси новый.' });
  const { user: verified } = await response.json();
  if (verified?.email?.trim().toLowerCase() !== email || verified.email_verified !== true || !verified.id) {
    return json(401, { error: 'Не удалось подтвердить почту' });
  }

  if (registering) {
    const denied = await signupDenied(store, email, client, true);
    if (denied) return denied;
    const created = await store.setJSON(`u:${email}`, {
      ...challenge.data.credentials, workosId: verified.id, emailVerified: true, plan: 0, per: 'm', until: 0,
    }, { onlyIfNew: true });
    if (!created.modified) return json(409, { error: 'Аккаунт уже есть. Выбери «Войти».' });
  } else if (user.workosId && user.workosId !== verified.id) {
    return json(409, { error: 'Не удалось подтвердить аккаунт. Войди с паролем.' });
  }
  return startSession(email);
}

async function auth(req, clientIp, client) {
  const { action, email: raw, password, verificationCode } = await readJSON(req, authBodyBytes);
  const email = String(raw || '').trim().toLowerCase();
  const pw = typeof password === 'string' ? password : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: 'Неверная почта' });
  if (action !== 'login' && action !== 'register') return json(400, { error: 'Выбери регистрацию или вход' });
  if (pw.length < 6) return json(400, { error: 'Пароль от 6 символов' });
  if (action === 'register' && pw.length > 256) return json(400, { error: 'Пароль должен содержать от 6 до 256 символов' });

  const store = db();
  if (action === 'login') {
    const retry = await reservePasswordNetworkAttempt(store, clientIp);
    if (retry) return passwordLimited(retry);
  }
  const user = await loadUser(email);
  if (action === 'register') {
    if (user) return json(409, { error: 'Такой аккаунт уже есть. Нажми «Войти»' });
    const denied = await signupDenied(store, email, client);
    if (denied) return denied;
    if (verificationCode === undefined) {
      const retry = await reserveEmailNetworkAttempt(store, clientIp);
      if (retry) return emailLimited(retry);
    }
    const proof = await verifyRegistration(store, email, verificationCode);
    if (!proof.body.verified) return json(proof.status, proof.body);
    const reservationDenied = await signupDenied(store, email, client, true);
    if (reservationDenied) return reservationDenied;
    const salt = crypto.randomBytes(16).toString('hex');
    const created = await store.setJSON(`u:${email}`, {
      salt, hash: await hashPw(pw, salt), plan: 0, per: 'm', until: 0, emailVerified: true,
    }, { onlyIfNew: true });
    if (!created.modified) return json(409, { error: 'Такой аккаунт уже есть. Нажми «Войти»' });
  } else {
    if (!user) return json(404, { error: 'Аккаунта нет. Сначала зарегистрируйся' });
    if (!user.hash || !user.salt) return json(401, { error: user.workosId
      ? 'Для этого аккаунта нажми «Получить код на почту»' : 'Для этого аккаунта нажми «Войти через Google»' });
    const retry = await reservePasswordAccountAttempt(store, email);
    if (retry) return passwordLimited(retry);
    const actual = await scrypt(pw, user.salt, 32);
    const expected = Buffer.from(user.hash, 'hex');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return json(401, { error: 'Неверный пароль' });
  }
  return startSession(email);
}

const ownerEmail = 'kirkoch12@gmail.com';

async function ownerAccounts(req) {
  const email = await userOf(req);
  if (email !== ownerEmail) return json(403, { error: 'Нет доступа' });
  const { offset } = await readJSON(req, 2048);
  const start = Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
  const store = db();
  const { blobs } = await store.list({ prefix: 'u:' });
  const entries = blobs.sort((a, b) => a.key.localeCompare(b.key)).slice(start, start + 20);
  const accounts = await Promise.all(entries.map(async ({ key }) => {
    const address = key.slice(2);
    const [user, free, plus, pro, other] = await Promise.all([
      loadUser(address), dailyUsage(address, 'free'), dailyUsage(address, 'plus'), dailyUsage(address, 'pro'), dailyUsage(address),
    ]);
    if (!user) return null;
    const { plan } = effective(user);
    const summarize = (usage, limits) => ({
      requests: usage.r, tokens: usage.t, cost: usage.c,
      requestLimit: limits.req, tokenLimit: limits.tok, budget: limits.bud,
    });
    return {
      email: address, plan: PLANS[plan].name, verified: user.emailVerified === true,
      free: summarize(free, FREE_MODEL_LIMITS[plan]),
      plus: summarize(plus, PLUS_MODEL_LIMITS[plan]),
      pro: summarize(pro, PRO_MODEL_LIMITS[plan]),
      other: summarize(other, PLANS[plan]),
    };
  }));
  return json(200, { total: blobs.length, accounts: accounts.filter(Boolean),
    next: start + entries.length < blobs.length ? start + entries.length : null });
}

// Keep the plan catalog shape for clients already open during deployment.
const catalogBudget = budget => ({ m: budget, w: budget });

async function me(req) {
  const email = await userOf(req);
  if (!email) return json(401, { error: 'Нужен вход' });
  const { plan, per, until } = effective(await loadUser(email));
  const p = PLANS[plan];
  const freeLimits = FREE_MODEL_LIMITS[plan];
  const plus = PLUS_MODEL_LIMITS[plan];
  const proLimits = PRO_MODEL_LIMITS[plan];
  const requestyConfigured = Boolean(process.env.REQUESTY_API_KEY?.trim());
  const kadoConfigured = Boolean(kadoManagedKey());
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());
  const [usage, freeUsage, plusUsage, proUsage, browserChecks] = await Promise.all([
    dailyUsage(email),
    dailyUsage(email, true),
    dailyUsage(email, 'plus'),
    dailyUsage(email, 'pro'),
    process.env.VERCEL === '1' ? browserCheckUsage(db(), email, p.browserChecks).catch(() => undefined) : undefined,
  ]);
  return json(200, {
    email,
    planName: p.name,
    ownerPanel: email === ownerEmail,
    savedChats: p.savedChats,
    pinnedChats: p.pinnedChats,
    reasoningAllowance: REASONING_ALLOWANCES[plan],
    browserChecks,
    per,
    until,
    limits: { req: p.req, tok: p.tok, bud: p.bud, inTok: p.inTok, maxTok: p.maxTok },
    usage: { ...usage, m: { ...usage.m, ...plusUsage.m, ...proUsage.m } },
    freeLimits,
    freeUsage: { r: freeUsage.r, t: freeUsage.t, estimated: freeUsage.estimated },
    plusLimits: {
      req: plus.req, tok: plus.tok, bud: plus.bud, inTok: plus.inTok, maxTok: plus.maxTok,
      requestBudgetPercent: plus.requestBudgetPercent,
    },
    plusUsage: { r: plusUsage.r, t: plusUsage.t, c: plusUsage.c, estimated: plusUsage.estimated },
    proLimits,
    proUsage: { r: proUsage.r, t: proUsage.t, estimated: proUsage.estimated },
    models: orderedModels.filter(([, m]) => m.provider !== 'modelscope' || process.env.MODELSCOPE_API_KEY?.trim()).map(([id, m]) => {
      const unconfigured = m.provider === 'requesty' && !requestyConfigured
        || m.provider === 'apinex' && !process.env.APINEX_API_KEY?.trim()
        || m.provider === 'gemini' && !geminiConfigured
        || m.provider === 'kado' && !kadoConfigured;
      const unavailableReason = m.unavailableReason || (unconfigured ? 'Модель пока не подключена' : undefined);
      return {
        id, name: m.name, description: m.description, free: Boolean(m.free), plus: Boolean(m.plus), pro: Boolean(m.pro),
        outputPrice: m.output / 1000,
        reasoningLevels: m.reasoningLevels, reasoningDefault: m.reasoningEffort, separateReplyLimit: true,
        vision: Boolean(m.vision),
        browserReview: m.browserReview, decision: Boolean(m.decision), temporary: Boolean(m.temporary),
        cap: unavailableReason ? 0 : m.caps?.[plan] ?? (m.free ? freeLimits.req : m.pro ? proLimits.req : 0),
        unavailableReason,
      };
    }),
    plans: PLANS.map((x, i) => ({
      name: x.name, savedChats: x.savedChats, pinnedChats: x.pinnedChats, m: x.pr.m, w: x.pr.w, req: x.req, tok: x.tok, bud: x.bud,
      reasoningAllowance: REASONING_ALLOWANCES[i],
      browserChecks: x.browserChecks,
      quotas: {
        free: FREE_MODEL_LIMITS[i],
        plus: { ...PLUS_MODEL_LIMITS[i], bud: catalogBudget(PLUS_MODEL_LIMITS[i].bud) },
        pro: PRO_MODEL_LIMITS[i],
        other: { req: x.req, tok: x.tok, inTok: x.inTok, maxTok: x.maxTok, bud: catalogBudget(x.bud) },
      },
    })),
  });
}

async function startNetlifyChat(req, { jobId, model, messages, reasoning, attachment, checkRequested, browserReview }) {
  const response = await fetch(new URL('/.netlify/functions/chat-background', req.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId, token: tokenOf(req), model, messages, reasoning, attachment, checkRequested, browserReview }),
  });
  if (!response.ok) throw new Error(`фоновая функция не запустилась (код ${response.status})`);
}

async function chatStart(req, startChat) {
  const email = await userOf(req);
  if (!email) return json(401, { error: 'Нужен вход' });
  const { model, messages, reasoning, attachment, checkRequested, browserReview } = await readJSON(req, chatBodyBytes);
  if (!Array.isArray(messages) || !messages.length) return json(400, { error: 'Пустой запрос' });

  const jobId = crypto.randomUUID();
  await db().setJSON(`job:${jobId}`, { email, status: 'pending' });
  try {
    await startChat(req, { jobId, email, model, messages, reasoning, attachment, browserReview,
      checkRequested: typeof checkRequested === 'boolean' ? checkRequested : undefined });
  } catch {
    await finishChatJob(db(), `job:${jobId}`, email, { status: 'error', error: 'Не удалось запустить обработку запроса' });
  }
  return json(200, { jobId, waitMs: chatRuntimeMs() + 15000 });
}

async function job(req, cancel = false) {
  const email = await userOf(req);
  if (!email) return json(401, { error: 'Нужен вход' });
  const params = new URL(req.url).searchParams;
  const id = params.get('id') || '';
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return json(404, { error: 'Нет такого ответа' });
  const store = db();
  const key = `job:${id}`;
  const j = cancel ? await cancelChatJob(store, key, email) : await getChatJob(store, key);
  if (!j || j.email !== email) return json(404, { error: 'Нет такого ответа' });
  const pool = j.pool ?? j.charge?.pool;
  const usage = pool && params.get('usage') === '1'
    ? await dailyUsage(email, pool, { id: j.quotaId ?? id, liveUsage: j.liveUsage }).then(totals => ({ pool, ...totals })).catch(() => undefined)
    : undefined;
  return json(200, { status: j.status, cancelRequested: j.cancelRequested, reply: j.reply,
    reasoningText: j.reasoningText, progress: j.cancelRequested ? undefined : j.progress, continuing: j.continuing,
    charge: j.charge, error: j.error, limit: j.limit, generationCap: j.generationCap, contextReduced: j.contextReduced,
    continuationStop: j.continuationStop, quotaReason: j.quotaReason,
    retryWithoutReasoning: j.retryWithoutReasoning, reasoningFallback: j.reasoningFallback, usage });
}

async function code(req) {
  const email = await userOf(req);
  if (!email) return json(401, { error: 'Нужен вход' });
  const { code: raw } = await readJSON(req, 2048);
  const c = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!c || c.length > 128 || /[\x00-\x1f\x7f]/.test(c)) return json(400, { error: 'Введи код активации.' });
  try {
    const { status, ...body } = await redeemCode(db(), email, c, process.env.CODE_LIST, process.env.CODE_LIST_2);
    return json(status, body);
  } catch (error) {
    if (error instanceof StorageConfigurationError) throw error;
    console.error('Kiony Code redemption:', error.name);
    return json(503, { error: 'Не удалось завершить активацию. Повтори с тем же кодом.' });
  }
}

async function history(req) {
  const email = await userOf(req);
  if (!email) return json(401, { error: 'Нужен вход' });
  const operation = req.method === 'POST' ? await readJSON(req, chatBodyBytes) : undefined;
  const { plan } = effective(await loadUser(email));
  const { status, body } = await chatHistory(db(), email, PLANS[plan], operation);
  return json(status, body);
}

async function browserCheck(req) {
  const email = await userOf(req);
  if (!email) return json(401, { error: 'Нужен вход' });
  const input = browserCheckInput(await readJSON(req, 1024 * 1024));
  if (!input) return json(400, { error: 'Для проверки нужен HTML до 160 КБ и до шести допустимых действий.' });
  if (process.env.VERCEL !== '1') return json(503, { error: 'Браузерная проверка недоступна в этой версии Kiony Code.' });
  const { plan } = effective(await loadUser(email));
  const limit = await reserveBrowserCheck(db(), email, PLANS[plan].browserChecks);
  if (limit) return json(429, { error: limit });
  const nextStart = Date.now() + browserCheckCooldownMs;
  try {
    const report = await runBrowserCheck(input);
    return json(200, { ...report, retryAfterMs: Math.max(0, nextStart - Date.now()) });
  } catch (error) {
    console.warn('Kiony Code browser check:', error.name, /^Browser (?:installation|check) exited with \d+$/.test(error.message) ? error.message : '');
    return json(503, { error: 'Браузерная проверка не завершилась. Попробуй позже.' });
  }
}

async function handleAuth(req, path, clientIp) {
  const client = registrationClient(req, clientIp);
  let response;
  if (path === '/api/auth/config') {
    if (req.method !== 'GET') return json(404, { error: 'Нет такого адреса' });
    response = json(200, { google: googleAuthConfig(), workos: workosEnabled(),
      emailRegistration: Boolean(process.env.RESEND_API_KEY?.trim() && process.env.REGISTRATION_EMAIL_FROM?.trim()),
    });
  } else if (req.method === 'POST') {
    if (path === '/api/auth/workos') response = await workosAuth(req, clientIp, client);
    else if (path === '/api/auth/google') response = await googleAuth(req, client);
    else if (path === '/api/auth') response = await auth(req, clientIp, client);
  }
  if (!response) return json(404, { error: 'Нет такого адреса' });
  if (client.cookie) response.headers.append('set-cookie', client.cookie);
  return response;
}

export async function handleApi(req, path, startChat = startNetlifyChat, clientIp) {
  try {
    if (path === '/api/owner/codes' && req.method === 'POST') {
      if (await userOf(req) !== ownerEmail) return json(403, { error: 'Нет доступа' });
      const codes = await availableCodes(db(), process.env.CODE_LIST, process.env.CODE_LIST_2);
      return json(200, { codes });
    }
    if (path === '/api/owner/accounts' && req.method === 'POST') return await ownerAccounts(req);
    if (path === '/api/auth' || path.startsWith('/api/auth/')) return await handleAuth(req, path, clientIp);
    if (path === '/api/logout' && req.method === 'POST') return await logout(req);
    if (path === '/api/history' && ['GET', 'POST'].includes(req.method)) return await history(req);
    if (path === '/api/browser-check' && req.method === 'POST') return await browserCheck(req);
    if (path === '/api/me' && req.method === 'GET') return await me(req);
    if (path === '/api/chat' && req.method === 'POST') return await chatStart(req, startChat);
    if (path === '/api/job' && req.method === 'GET') return await job(req);
    if (path === '/api/job/cancel' && req.method === 'POST') return await job(req, true);
    if (path === '/api/code' && req.method === 'POST') return await code(req);
    return json(404, { error: 'Нет такого адреса' });
  } catch (e) {
    if (e instanceof RequestBodyError) return json(e.status, { error: e.message });
    if (e instanceof StorageConfigurationError) return json(503, { error: e.message });
    console.error('Kiony Code API:', path, e.name);
    return json(500, { error: 'Ошибка сервера' });
  }
}

export default (req, context) => handleApi(req, new URL(req.url).pathname, undefined, context?.ip);
