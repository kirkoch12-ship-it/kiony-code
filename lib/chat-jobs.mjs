import { setTimeout as delay } from 'node:timers/promises';
import { readCompletionStream, rejectsStreaming } from './provider-stream.mjs';

const strongJSON = { type: 'json', consistency: 'strong' };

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

export function markChatDispatched(store, key, email) {
  return changeJob(store, key, email, job => job.status === 'pending' && !job.cancelRequested && !job.dispatched
    ? { ...job, dispatched: true } : null);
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
    return job.cancelRequested
      ? { email, status: 'cancelled', charge: result.charge }
      : { email, ...result };
  });
}

export async function fetchForChatJob(store, key, email, url, { headers, body, mayPublish }) {
  const controller = new AbortController();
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
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(150000)]);
  const request = async payload => {
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload), signal });
    const progress = async (update, model) => {
      if (!mayPublish(response, model)) return;
      try {
        const stored = await changeJob(store, key, email, job => job.status === 'pending' && !job.cancelRequested
          ? { ...job, progress: update } : null);
        if (!stored) controller.abort();
      } catch (error) {
        console.warn('Kiony Code reply progress:', error.name);
      }
    };
    const result = response.ok && response.headers.get('content-type')?.includes('text/event-stream') && response.body
      ? await readCompletionStream(response.body, progress)
      : await response.json().catch(error => {
        if (signal.aborted) throw error;
        return {};
      });
    return { response, result };
  };
  try {
    const streamed = await request({ ...body, stream: true, stream_options: { include_usage: true } });
    if (!rejectsStreaming(streamed.response, streamed.result)) return streamed;
    await check();
    signal.throwIfAborted();
    return await request(body);
  } finally {
    clearInterval(timer);
  }
}
