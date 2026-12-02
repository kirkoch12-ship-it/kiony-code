import { db } from '../../lib/store.mjs';

// Те же лимиты и цены, что в api.mjs
const PLANS = [
  { name: 'Free',    pr: { m: 0,  w: 0 },   bud: { m: 0.008, w: 0.008 }, req: 20,  tok: 20000,  inTok: 500,  maxTok: 512 },
  { name: 'Starter', pr: { m: 2,  w: 0.8 }, bud: { m: 0.02,  w: 0.035 }, req: 60,  tok: 100000, inTok: 1500, maxTok: 1024 },
  { name: 'Pro',     pr: { m: 4,  w: 1.7 }, bud: { m: 0.04,  w: 0.07 },  req: 120, tok: 200000, inTok: 3000, maxTok: 2048 },
  { name: 'Ultra',   pr: { m: 10, w: 3.5 }, bud: { m: 0.1,   w: 0.15 },  req: 250, tok: 500000, inTok: 8000, maxTok: 4096 },
];

// provider: какой сервис вызывать. upstream: точное имя модели у провайдера, если оно отличается.
// cost: $ за 1 млн токенов (для coarena берём большую из цен in/out — с запасом).
const MODELS = {
  'gemini-3-8-flash':            { name: 'Gemini 3.8 Flash',    provider: 'coarena', cost: 0,    caps: [15, 15, 20, 25] },
  'deepseek-v4-1-flash-1017':    { name: 'DeepSeek V4.1 Flash', provider: 'coarena', cost: 0,    caps: [15, 15, 20, 25] },
  'gpt-6-luna':                  { name: 'GPT-6 Luna',          provider: 'coarena', cost: 0,    caps: [15, 15, 20, 25] },
  'claude-haiku-5-5':            { name: 'Claude Haiku 5.5',    provider: 'comet',   cost: 0.1,  caps: [3, 25, 40, 55] },
  'doubao-seed-2-0-mini-260215': { name: 'Doubao-Seed-2.0',     provider: 'comet',   cost: 0.03, caps: [8, 12, 16, 24] },
  'gpt-6-2-sol':                 { name: 'GPT-6.2 Sol',         provider: 'comet',   upstream: 'gpt-6.2-sol', cost: 6, caps: [2, 5, 10, 20] },
};

// Адреса и ключи берутся из серверных переменных окружения.
const PROVIDERS = {
  comet:   { base: () => 'https://api.cometapi.com/v1', key: () => process.env.COMETAPI_KEY },
  coarena: { base: () => process.env.COARENA_URL,       key: () => process.env.COARENA_KEY },
};

const day = () => new Date().toISOString().slice(0, 10);
const effective = u => (u && u.plan > 0 && Date.now() < u.until)
  ? { plan: u.plan, per: u.per }
  : { plan: 0, per: 'm' };
const costOf = (id, tokens) => MODELS[id].cost * tokens / 1e6;

export default async (req) => {
  const { jobId, token, model, messages } = await req.json();
  const email = token ? ((await db().get(`s:${token}`)) || (await db().get(`agent:${token}`))) : null;
  if (!email) return;
  const job = await db().get(`job:${jobId}`, { type: 'json' });
  if (job?.email !== email || job.status !== 'pending') return;
  await runChat({ jobId, email, model, messages });
};

export async function runChat({ jobId, email, model, messages }) {
  const put = o => db().setJSON(`job:${jobId}`, { email, ...o });

  const key = `use:${email}:${day()}`;
  let reserved = false, u = null, estC = 0;
  try {
    const M = MODELS[model];
    if (!M) throw new Error('Такой модели нет');
    const { plan, per } = effective(await db().get(`u:${email}`, { type: 'json' }));
    const p = PLANS[plan], bud = p.bud[per], cap = M.caps[plan];
    if (!cap) throw new Error(`${M.name} недоступна на плане ${p.name}`);

    const P = PROVIDERS[M.provider];
    const base = P.base(), apiKey = P.key();
    if (!base || !apiKey) throw new Error(`Не настроен адрес или ключ провайдера ${M.provider} в настройках сайта`);

    // Вход должен влезать в лимит плана: самые старые сообщения убираем, последнее — целиком
    const limit = p.inTok * 3;
    let msgs = messages.slice(-12).map(m => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content).slice(0, 20000),
    }));
    if (msgs[msgs.length - 1].content.length > limit) throw new Error(`Сообщение длиннее ${p.inTok} токенов на плане ${p.name}`);
    while (msgs.length > 1 && msgs.reduce((s, m) => s + m.content.length, 0) > limit) msgs = msgs.slice(1);
    const inChars = msgs.reduce((s, m) => s + m.content.length, 0);
    const estT = Math.ceil(inChars / 1.2) + p.maxTok;

    u = (await db().get(key, { type: 'json' })) || { r: 0, t: 0, c: 0, m: {} };
    if (u.r >= p.req) throw new Error(`Лимит запросов на сегодня исчерпан (${p.req})`);
    if (u.t >= p.tok) throw new Error(`Лимит токенов на сегодня исчерпан (${p.tok})`);
    if ((u.m[model] || 0) >= cap) throw new Error(`${M.name}: лимит ${cap} в день исчерпан`);
    estC = costOf(model, estT);
    if (u.c + estC > bud) throw new Error(`Дневной бюджет исчерпан ($${bud}). Сбросится завтра`);

    // Резервируем запрос до вызова модели, чтобы параллельные ответы не превысили лимит
    u.r++;
    u.m[model] = (u.m[model] || 0) + 1;
    u.c += estC;
    await db().setJSON(key, u);
    reserved = true;

    const r = await fetch(base.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: M.upstream || model, messages: msgs, max_tokens: p.maxTok }),
      signal: AbortSignal.timeout(90000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error?.message || `Ошибка модели ${r.status}`);

    const reply = j.choices?.[0]?.message?.content || '';
    const tokens = j.usage?.total_tokens || Math.ceil((inChars + reply.length) / 3);
    // Заменяем оценку расхода реальным
    const fresh = (await db().get(key, { type: 'json' })) || u;
    fresh.t += tokens;
    fresh.c += costOf(model, tokens) - estC;
    await db().setJSON(key, fresh);
    await put({ status: 'done', reply });
  } catch (e) {
    if (reserved) {
      // Ответ не получен: возвращаем запрос и оценку расхода
      const fresh = (await db().get(key, { type: 'json' })) || u;
      fresh.r = Math.max(0, fresh.r - 1);
      fresh.m[model] = Math.max(0, (fresh.m[model] || 1) - 1);
      fresh.c = Math.max(0, fresh.c - estC);
      await db().setJSON(key, fresh);
    }
    await put({ status: 'error', error: e.message });
  }
}
