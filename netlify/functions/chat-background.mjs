import { MODELS } from '../../lib/models.mjs';
import { FREE_MODEL_LIMITS, PLANS, effective } from '../../lib/plans.mjs';
import { dailyUsageKeys, reserveQuota, settleQuota } from '../../lib/quota.mjs';
import { db } from '../../lib/store.mjs';

const PROVIDERS = {
  comet:   { base: () => 'https://api.cometapi.com/v1', key: () => process.env.COMETAPI_KEY },
  coarena: { base: () => process.env.COARENA_URL,       key: () => process.env.COARENA_KEY },
  gateway: { base: () => 'https://ai-gateway.vercel.sh/v1', key: () => process.env.AI_GATEWAY_API_KEY },
};
const REJECTION_STATUSES = new Set([401, 402, 403, 404, 413, 429]);

async function checkFreePricing(base, modelId) {
  const response = await fetch(base + '/models', { cache: 'no-store', signal: AbortSignal.timeout(5000) }).catch(() => null);
  const catalog = response?.ok ? await response.json().catch(() => null) : null;
  const pricing = Array.isArray(catalog?.data) && catalog.data.find(model => model.id === modelId)?.pricing;
  const isZero = rate => /^0(?:\.0+)?$/.test(String(rate));
  if (!isZero(pricing?.input) || !isZero(pricing?.output) || pricing.input_tiers || pricing.output_tiers || pricing.varies_by_provider) {
    throw new Error('Модель недоступна: не удалось подтвердить нулевую цену в Vercel AI Gateway');
  }
}

function prepareMessages(messages, inputLimit, historyAsTranscript) {
  const maxChars = inputLimit * 3;
  const prepared = messages.slice(-12).map(m => ({
    role: m?.role === 'assistant' ? 'assistant' : 'user',
    content: String(m?.content ?? '').slice(0, maxChars + 1),
  }));
  if (!prepared.length) throw new Error('Пустой запрос');
  if (prepared.at(-1).content.length > maxChars) {
    throw new Error(`Сообщение длиннее ${inputLimit} токенов на твоём плане`);
  }
  let length = prepared.reduce((chars, m) => chars + m.content.length, 0);
  while (length > maxChars && prepared.length > 1) {
    length -= prepared.shift().content.length;
  }
  // Beam requires reasoning_content on assistant turns. Saved and mixed-model
  // chats have only visible text, so send those turns as quoted context.
  if (historyAsTranscript) {
    const current = prepared.pop();
    while (prepared.length) {
      const content = `Предыдущие сообщения (контекст беседы, JSON):\n${JSON.stringify(prepared)}\n\nТекущий запрос пользователя:\n${current.content}`;
      if (content.length <= maxChars) return [{ role: 'user', content }];
      prepared.shift();
    }
    return [{ role: 'user', content: current.content }];
  }
  return prepared;
}

function tokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function ratesFor(model, inputTokens) {
  return model.priceTiers?.find(tier => inputTokens >= tier.minInput) || model;
}

function reportedUsage(usage, model) {
  const input = tokenCount(usage?.prompt_tokens);
  const output = tokenCount(usage?.completion_tokens);
  const total = tokenCount(usage?.total_tokens);
  if (input === undefined || output === undefined) return { tokens: total, inputTokens: input, outputTokens: output };
  const tokens = Math.max(total ?? 0, input + output);
  const rates = model && ratesFor(model, input);
  const nanos = rates ? input * rates.input + (tokens - input) * rates.output : undefined;
  return { tokens, outputTokens: tokens - input, nanos };
}

function coarenaSubstitution(response, result, requestedModel) {
  const id = response.headers.get('x-coarena-substituted-to') || response.headers.get('x-coarena-model') || result?.model;
  if (typeof id !== 'string' || !/^[a-z0-9._-]{1,96}$/i.test(id) || id === requestedModel) return null;
  const model = Object.hasOwn(MODELS, id) && MODELS[id].provider === 'coarena' ? MODELS[id] : undefined;
  const reason = response.headers.get('x-coarena-substitution-reason');
  return { name: model?.name || id, model, reason };
}

async function claimJob(store, key, email) {
  const entry = await store.getWithMetadata(key, { type: 'json', consistency: 'strong' });
  const job = entry?.data;
  if (!job || job.email !== email || job.status !== 'pending' || job.started) return false;
  if (!entry.etag) throw new Error('Не удалось проверить версию задачи');
  return (await store.setJSON(key, { ...job, started: true }, { onlyIfMatch: entry.etag })).modified;
}

export default async (req) => {
  const { jobId, token, model, messages, reasoning } = await req.json();
  const email = token ? ((await db().get(`s:${token}`)) || (await db().get(`agent:${token}`))) : null;
  if (email) await runChat({ jobId, email, model, messages, reasoning });
};

export async function runChat({ jobId, email, model, messages, reasoning }) {
  const store = db();
  const jobKey = `job:${jobId}`;
  if (!await claimJob(store, jobKey, email)) return;
  const put = result => store.setJSON(jobKey, { email, ...result });
  try {
    const selected = typeof model === 'string' && Object.hasOwn(MODELS, model) ? MODELS[model] : undefined;
    if (!selected) throw new Error('Такой модели нет');
    const { plan: tier, per: period } = effective(await store.get(`u:${email}`, { type: 'json' }));
    const keys = dailyUsageKeys(email, selected.free);
    const plan = selected.free ? { ...FREE_MODEL_LIMITS[tier], bud: { m: 0, w: 0 } } : PLANS[tier];
    const cap = selected.free ? plan.req : selected.caps[tier];
    if (!cap) throw new Error(`${selected.name} недоступна на плане ${plan.name}`);

    const provider = PROVIDERS[selected.provider];
    const base = provider.base(), apiKey = provider.key();
    if (selected.provider === 'gateway' && !apiKey) throw new Error('Модель недоступна до подключения Vercel AI Gateway в настройках сайта');
    if (!base || !apiKey) throw new Error(`Не настроен адрес или ключ провайдера ${selected.provider} в настройках сайта`);

    const prepared = prepareMessages(messages, plan.inTok, selected.historyAsTranscript);
    // Bytes bound byte-level tokenization. The extra allowance covers chat framing.
    const inputTokens = prepared.reduce((tokens, m) => tokens + Buffer.byteLength(m.content) + 16, 32);
    const requestedModel = selected.upstream || model;
    if (selected.free) await checkFreePricing(base, requestedModel);
    const rates = ratesFor(selected, inputTokens);
    const reservation = await reserveQuota(store, keys, {
      jobId, modelId: model, model: { name: selected.name, input: rates.input, output: rates.output },
      plan, period, cap, inputTokens,
    });
    if (!reservation) return;

    const outputLimitParam = selected.outputLimitParam || 'max_tokens';
    const body = { model: requestedModel, messages: prepared, [outputLimitParam]: reservation.maxOutput };
    const effort = selected.reasoningLevels?.includes(reasoning) ? reasoning : selected.reasoningEffort;
    if (effort === 'on' || effort === 'off') body.reasoning = { enabled: effort === 'on' };
    else if (effort) body.reasoning = { effort };
    const response = await fetch(base.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(150000),
    });
    const result = await response.json().catch(() => ({}));
    const substitution = selected.provider === 'coarena' ? coarenaSubstitution(response, result, requestedModel) : null;
    const usage = reportedUsage(result?.usage, substitution ? substitution.model : selected);
    const providerError = result?.error?.message;
    const unavailable = selected.provider === 'comet' && (
      (response.status === 503 && result?.error?.code === 'model_not_found') ||
      (typeof providerError === 'string' && providerError.startsWith('The requested model is temporarily unavailable.'))
    );
    const noUsage = usage.tokens === undefined && usage.inputTokens === undefined && usage.outputTokens === undefined;
    const rejected = (REJECTION_STATUSES.has(response.status) || unavailable) && noUsage;
    const settled = await settleQuota(store, keys.current, jobId, { ...usage, rejected });
    if (!settled) throw new Error('Не удалось подтвердить дневной расход');
    if (settled.exceeded) throw new Error('Провайдер превысил выделенный лимит. Ответ остановлен');
    if (unavailable) {
      const requestId = typeof providerError === 'string' && providerError.match(/\(request id: [\w-]+\)/i)?.[0];
      throw new Error(`${selected.name} временно недоступна в CometAPI. Попробуй позже.${requestId ? ` ${requestId}` : ''}`);
    }
    if (!response.ok || result?.error) throw new Error(providerError || `Ошибка модели ${response.status}`);
    if (substitution) {
      let message = `Coarena ответила моделью ${substitution.name} на запрос к ${selected.name}.`;
      if (substitution.reason === 'cost_routing') message += ' Coarena выбрала более дешёвую модель.';
      if (substitution.reason === 'provider_restricted') message += ' Поставщик выбранной модели отключён для этого аккаунта Coarena.';
      throw new Error(message);
    }

    const choice = result?.choices?.[0];
    const reply = choice?.message?.content;
    const limit = ['length', 'max_tokens'].includes(choice?.finish_reason) ? reservation.limit : undefined;
    if (typeof reply !== 'string' || !reply.trim()) {
      throw new Error(limit ? 'Лимит генерации исчерпан. Модель не вернула текст, расход учтён. Попробуй попросить первую часть отдельно.' : 'Модель не вернула текст ответа');
    }
    await put({ status: 'done', reply, limit });
  } catch (error) {
    await put({ status: 'error', error: error.message });
  }
}
