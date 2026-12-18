import { decisionCompletion } from './decisions.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { limitReplyText, readCompletionStream, rejectsStreaming, splitCompletionText } from './provider-stream.mjs';
import { anthropicCompletion, anthropicEvent } from './anthropic-messages.mjs';
import { geminiEvent } from './gemini-content.mjs';

const strongJSON = { type: 'json', consistency: 'strong' };
export const chatRuntimeMs = () => process.env.VERCEL === '1' ? 300000 : 900000;

export const getChatJob = (store, key) => store.get(key, strongJSON);

async function changeJob(store, key, email, update) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const entry = await store.getWithMetadata(key, strongJSON);
    if (!entry || entry.data.email !== email) return null;
    if (!entry.etag) throw new Error('Не удалось проверить версию задачи');
    const next = update(entry.data);
    if (!next) return null;
    if ((await store.setJSON(key, next, { onlyIfMatch: entry.etag })).modified) return next;
    await delay(12 * (attempt + 1));
  }
  throw new Error('Не удалось обновить задачу. Попробуй ещё раз.');
}

export function claimChatJob(store, key, email) {
  return changeJob(store, key, email, job => job.status === 'pending' && !job.started
    ? { ...job, started: true } : null);
}

export function markChatDispatched(store, key, email, { pool, liveUsage }) {
  return changeJob(store, key, email, job => job.status === 'pending' && !job.cancelRequested && !job.dispatched
    ? { ...job, dispatched: true, pool, liveUsage } : null);
}

export function markChatContinuation(store, key, email, { quotaId, progress, liveUsage }) {
  return changeJob(store, key, email, job => job.status === 'pending' && !job.cancelRequested && job.dispatched
    ? { ...job, quotaId, continuing: true, progress, liveUsage } : null);
}

export async function cancelChatJob(store, key, email) {
  const changed = await changeJob(store, key, email, job => {
    if (job.status !== 'pending' || job.cancelRequested) return null;
    return job.started ? { ...job, cancelRequested: true } : { email, status: 'cancelled' };
  });
  const job = changed || await getChatJob(store, key);
  return job?.email === email ? job : null;
}

export function finishChatJob(store, key, email, result) {
  return changeJob(store, key, email, job => {
    if (job.status !== 'pending') return null;
    if (!job.cancelRequested) return { email, ...result };
    const reply = job.continuing && (job.progress?.reply || result.reply);
    return { email, status: 'cancelled', charge: result.charge,
      ...(reply && { reply, reasoningText: job.progress?.reasoningText ?? result.reasoningText,
        limit: 'interrupted', error: 'Продолжение остановлено. Ответ сохранён.' }) };
  });
}

export async function fetchForChatJob(store, key, email, url, {
  headers, body, mayPublish, estimateUsage, replyLimit, reasoningLimit, deadline, reserveAnswerTime = false,
  previousReasoning = '', mergeReply, onDispatch, anthropic = false, gemini = false, geminiNonStreaming = false, decision = false,
}) {
  const controller = new AbortController();
  const answerTime = new AbortController();
  // Give the answer phase time to run if the model is still reasoning.
  const phaseTimer = reserveAnswerTime ? setTimeout(() =>
    answerTime.abort(new DOMException('Reasoning phase ended', 'ReasoningPhaseTimeout')), chatRuntimeMs() - 95000) : undefined;
  let checking = false;
  const check = async () => {
    if (checking || controller.signal.aborted) return;
    checking = true;
    try {
      const job = await getChatJob(store, key);
      if (job?.cancelRequested) controller.abort();
    } catch (error) {
      console.warn('Kiony Code cancellation check:', error.name);
    } finally {
      checking = false;
    }
  };
  const timer = setInterval(check, 2500);
  const signal = AbortSignal.any([controller.signal, answerTime.signal, deadline]);
  const request = async (payload, endpoint = url) => {
    onDispatch?.();
    const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(payload), signal });
    const progress = async (update, model, usage) => {
      if (!mayPublish(response, model)) return;
      if (update.reply.trim()) clearTimeout(phaseTimer);
      try {
        const reply = limitReplyText(update.reply, replyLimit);
        const visibleProgress = {
          reply: mergeReply ? mergeReply(reply) : reply,
          reasoningText: previousReasoning || limitReplyText(update.reasoningText, reasoningLimit),
        };
        const stored = await changeJob(store, key, email, job => job.status === 'pending' && !job.cancelRequested
          ? { ...job, progress: visibleProgress, liveUsage: estimateUsage(update, usage) } : null);
        if (!stored) controller.abort();
      } catch (error) {
        console.warn('Kiony Code reply progress:', error.name);
      }
    };
    const result = response.ok && response.headers.get('content-type')?.includes('text/event-stream') && response.body
      ? await readCompletionStream(response.body, progress, gemini ? geminiEvent : anthropic ? anthropicEvent : undefined)
      : await response.json().catch(error => {
        if (signal.aborted) throw error;
        return {};
      });
    if (result?.interruption && deadline.aborted) result.interruption = 'RuntimeDeadline';
    else if (result?.interruption && answerTime.signal.aborted) result.interruption = 'ReasoningPhaseTimeout';
    const normalized = gemini && !result?.choices && !result?.interruption ? geminiEvent(result)
      : anthropic && !result?.choices ? anthropicCompletion(result) : result;
    const message = normalized?.choices?.[0]?.message;
    if (message && !response.headers.get('content-type')?.includes('text/event-stream')) {
      const { reply, reasoningText } = splitCompletionText(message);
      Object.assign(message, { content: reply, reasoning_content: reasoningText });
    }
    return { response, result: normalized };
  };
  try {
    await check();
    signal.throwIfAborted();
    if (decision) {
      const { response, result } = await request(body);
      return { response, result: response.ok ? decisionCompletion(result) : result };
    }
    const streamingBody = gemini ? body : { ...body, stream: true, ...(!anthropic && { stream_options: { include_usage: true } }) };
    const geminiEndpoint = gemini ? url.replace(/:streamGenerateContent\?alt=sse$/, ':generateContent') : undefined;
    const streamed = geminiNonStreaming ? await request(body, geminiEndpoint) : await request(streamingBody);
    if (gemini) {
      let completion = streamed;
      for (const backoff of [1000, 3000]) {
        const { response, result } = completion;
        if (response.status !== 503 || result?.usage || result?.choices?.length || signal.aborted) break;
        const retryAfter = response.headers.get('retry-after');
        const requestedDelay = !retryAfter ? 0 : /^\d+$/.test(retryAfter)
          ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
        const wait = Math.max(backoff, Number.isFinite(requestedDelay) ? requestedDelay : 0);
        if (wait > 10000) break;
        try {
          await delay(wait + Math.random() * 200, undefined, { signal });
        } catch (error) {
          if (signal.aborted) break;
          throw error;
        }
        await check();
        if (signal.aborted) break;
        completion = await request(body, geminiEndpoint);
      }
      return completion;
    }
    if (!rejectsStreaming(streamed.response, streamed.result)) return streamed;
    await check();
    signal.throwIfAborted();
    return await request(body);
  } finally {
    clearTimeout(phaseTimer);
    clearInterval(timer);
  }
}
