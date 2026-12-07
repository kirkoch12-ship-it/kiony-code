import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { db } from './store.mjs';

const NANOS_PER_DOLLAR = 1_000_000_000;
const MAX_WRITE_ATTEMPTS = 8;
const STRONG_JSON = { type: 'json', consistency: 'strong' };

// kind: false/'paid' | true/'free' | 'plus' | 'pro'
export function dailyUsageKeys(email, kind = false) {
  const date = new Date().toISOString().slice(0, 10);
  if (kind === true || kind === 'free') return { current: `quota-free:${email}:${date}` };
  if (kind === 'plus' || kind === 'pro') return { current: `quota-${kind}:${email}:${date}` };
  return { current: `quota:${email}:${date}`, legacy: `use:${email}:${date}` };
}

function usageTotals(current, legacy) {
  const counts = { ...legacy?.m };
  for (const [model, count] of Object.entries(current?.m || {})) {
    counts[model] = (counts[model] || 0) + count;
  }
  return {
    r: (current?.r || 0) + (legacy?.r || 0),
    t: (current?.t || 0) + (legacy?.t || 0),
    nanos: (current?.nanos || 0) + Math.ceil((legacy?.c || 0) * NANOS_PER_DOLLAR),
    m: counts,
  };
}

export async function dailyUsage(email, kind = false, job = undefined) {
  const store = db();
  const { current, legacy } = dailyUsageKeys(email, kind);
  const [active, previous] = await Promise.all([store.get(current, STRONG_JSON), legacy && store.get(legacy, STRONG_JSON)]);
  const { nanos, ...usage } = usageTotals(active, previous);
  const pendingCount = Object.keys(active?.pending || {}).length;
  if (!job) return { ...usage, c: nanos / NANOS_PER_DOLLAR, ...(pendingCount > 0 && { estimated: true }) };
  const reservation = active?.pending?.[job.id];
  const estimate = reservation && job.liveUsage;
  // If settlement won the race with this poll, use the quota totals as-is.
  const otherReservations = pendingCount - Number(Boolean(estimate));
  const tokens = estimate ? usage.t - reservation.tokens + Math.min(reservation.tokens, estimate.tokens) : usage.t;
  const cost = estimate ? nanos - reservation.nanos + Math.min(reservation.nanos, estimate.nanos) : nanos;
  return { r: usage.r, t: tokens, c: cost / NANOS_PER_DOLLAR,
    estimated: otherReservations > 0 || Boolean(estimate?.estimated) };
}

async function updateQuota(store, key, update) {
  for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
    const entry = await store.getWithMetadata(key, STRONG_JSON);
    if (entry && !entry.etag) throw new Error('Не удалось проверить версию дневных лимитов');
    const quota = entry?.data || { r: 0, t: 0, nanos: 0, m: {}, pending: {} };
    const result = await update(quota);
    if (!result) return;
    if (result.unchanged) return result.value;
    // A new revision keeps each ETag unique even if the counters return to the same values.
    quota.revision = randomUUID();
    const condition = entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true };
    if ((await store.setJSON(key, quota, condition)).modified) return result;
    await delay(15 * (attempt + 1) + Math.random() * 30);
  }
  throw new Error('Слишком много одновременных запросов. Попробуй ещё раз');
}

export function reserveQuota(store, keys, {
  jobId, modelId, model, plan, cap, inputTokens, reasoningAllowance = 0, staged = false, providerOutputCap = Infinity,
  shorterInputs = [], continuationOf, requestSpentNanos = 0,
}) {
  return updateQuota(store, keys.current, async quota => {
    if (quota.pending[jobId] || quota.settled?.[jobId]) return;
    if (quota.blocked) throw new Error('Дневной лимит приостановлен до завтра: провайдер вернул расход выше зарезервированного');
    const original = continuationOf && quota.settled?.[continuationOf];
    if (continuationOf && (!original?.requests || original.exceeded)) return;
    const legacy = keys.legacy && await store.get(keys.legacy, STRONG_JSON);
    const used = usageTotals(quota, legacy);
    if (!continuationOf && used.r >= plan.req) throw new Error(`Лимит запросов на сегодня исчерпан (${plan.req})`);
    if (!continuationOf && (used.m[modelId] || 0) >= cap) throw new Error(`${model.name}: лимит ${cap} в день исчерпан`);

    const budget = plan.bud;
    if (!Number.isFinite(budget) || budget < 0) throw new Error('Дневной бюджет тарифа не настроен');
    const dailyNanos = Math.round(budget * NANOS_PER_DOLLAR);
    const remainingNanos = dailyNanos - used.nanos;
    const perRequestNanos = plan.requestBudgetPercent === undefined ? Infinity
      : Math.max(0, Math.floor(dailyNanos * plan.requestBudgetPercent / 100) - requestSpentNanos);
    const availableNanos = Math.min(remainingNanos, perRequestNanos);
    const moneyLimit = perRequestNanos < remainingNanos ? 'request-budget' : 'budget';
    const planGenerationCap = plan.maxTok + reasoningAllowance;
    const generationCap = Math.min(planGenerationCap, providerOutputCap);
    const options = [{ tokens: inputTokens, input: model.input, output: model.output }, ...shorterInputs]
      .map(({ tokens, input, output }, index) => {
        const inputCost = tokens * input;
        const minimumCost = inputCost + output;
        const byTokens = plan.tok - used.t - tokens;
        const byMoney = minimumCost > 0 && minimumCost > availableNanos ? 0
          : output === 0 ? Infinity : Math.floor((availableNanos - inputCost) / output);
        return { index, tokens, inputCost, output, byTokens, byMoney, room: Math.min(generationCap, byTokens, byMoney) };
      });
    const mostRoom = Math.max(...options.map(option => option.room));
    if (mostRoom < 1) {
      if (options.every(option => option.byTokens < 1)) {
        throw Object.assign(new Error('Дневного остатка токенов не хватит на текущее сообщение и начало ответа'), { quotaReason: 'tokens' });
      }
      throw Object.assign(new Error(moneyLimit === 'request-budget' ? 'Денежного лимита на один запрос не хватит на сообщение и ответ'
        : `Дневного бюджета ($${budget}) не хватит на запрос и ответ`), { quotaReason: moneyLimit });
    }
    // Keep the most context that still leaves room for an answer. Even a one-token remainder is permitted.
    const preferredRoom = Math.min(1024, plan.maxTok, Math.max(1, Math.floor(mostRoom * 0.8)));
    const { index, tokens, inputCost, output, byTokens, byMoney } = options.find(option => option.room >= preferredRoom);
    const repeatByMoney = output === 0 ? Infinity : Math.floor((availableNanos - 2 * inputCost) / output);
    const followUpInput = staged && generationCap > plan.maxTok && availableNanos >= 2 * inputCost && repeatByMoney > plan.maxTok
      && byTokens > plan.maxTok + tokens ? tokens : 0;
    const availableTokens = byTokens - followUpInput;
    const maxOutput = Math.min(generationCap, availableTokens, followUpInput ? repeatByMoney : byMoney);
    if (!Number.isSafeInteger(maxOutput) || maxOutput < 1) throw new Error('Не удалось рассчитать доступный размер ответа');
    const limit = maxOutput === generationCap ? (generationCap < planGenerationCap ? 'provider' : reasoningAllowance ? 'generation' : 'response')
      : maxOutput === availableTokens ? 'tokens' : moneyLimit;
    const reservation = { modelId, maxOutput, tokens: tokens + followUpInput + maxOutput,
      nanos: inputCost + (followUpInput ? inputCost : 0) + maxOutput * output, limit, followUpInput,
      ...(index && { inputIndex: index }), ...(continuationOf && { continuationOf }) };
    if (!continuationOf) {
      quota.r++;
      quota.m[modelId] = (quota.m[modelId] || 0) + 1;
    }
    quota.t += reservation.tokens;
    quota.nanos += reservation.nanos;
    quota.pending[jobId] = reservation;
    return reservation;
  });
}

export function settleQuota(store, key, jobId, { tokens, nanos, outputTokens, rejected = false, estimated = false }) {
  return updateQuota(store, key, quota => {
    const previous = quota.settled?.[jobId];
    if (previous) return { unchanged: true, value: previous };
    const pending = quota.pending[jobId];
    if (!pending) return;
    if (rejected && !pending.continuationOf) {
      quota.r--;
      quota.m[pending.modelId]--;
    }

    // For a timeout or missing usage, the full reservation remains charged.
    const actualTokens = rejected ? 0 : tokens ?? pending.tokens;
    const actualNanos = rejected ? 0 : nanos ?? pending.nanos;
    const exceeded = actualTokens > pending.tokens || actualNanos > pending.nanos || outputTokens > pending.maxOutput;
    quota.t += actualTokens - pending.tokens;
    quota.nanos += actualNanos - pending.nanos;
    if (exceeded) quota.blocked = true;
    delete quota.pending[jobId];
    const reserved = !rejected && (estimated || tokens === undefined || (pending.nanos > 0 && nanos === undefined));
    const result = { exceeded, requests: rejected || pending.continuationOf ? 0 : 1, tokens: actualTokens, cost: actualNanos / NANOS_PER_DOLLAR,
      ...(reserved && { reserved }) };
    (quota.settled ??= {})[jobId] = result;
    return result;
  });
}
