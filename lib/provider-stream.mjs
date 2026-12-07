// Kilo gives the exact visible token count only for the whole reply, without token boundaries.
export function limitReplyText(reply, limit, reportedTokens) {
  if (!limit || !reply || reportedTokens <= limit) return reply;
  const bytes = Buffer.from(reply);
  const tokens = reportedTokens ?? Math.ceil(bytes.length / 4);
  if (tokens <= limit) return reply;
  const end = Math.floor(bytes.length * limit / tokens);
  return new TextDecoder().decode(bytes.subarray(0, end), { stream: true });
}

const reasoningMarkers = ['think', 'thinking', 'reasoning'];

function reasoningDelta(delta) {
  const direct = [delta.reasoning_content, delta.reasoning, delta.reasoning_text]
    .find(value => typeof value === 'string' && value);
  if (direct || !Array.isArray(delta.reasoning_details)) return direct || '';
  return delta.reasoning_details.map(detail => {
    const text = detail?.type === 'reasoning.text' ? detail.text
      : detail?.type === 'reasoning.summary' ? detail.summary : undefined;
    return typeof text === 'string' ? text : '';
  }).join('');
}

function completionText() {
  let reply = '', reasoningText = '', pending = '', closing;
  let atStart = true;
  return {
    append(delta = {}, end = false) {
      reasoningText += reasoningDelta(delta);
      if (typeof delta.content === 'string') pending += delta.content;
      if (atStart) {
        const start = pending.trimStart().toLowerCase();
        const marker = reasoningMarkers.find(name => start.startsWith(`<${name}>`));
        if (marker) {
          pending = pending.trimStart().slice(marker.length + 2);
          closing = `</${marker}>`;
        } else if (!end && reasoningMarkers.some(name => `<${name}>`.startsWith(start))) {
          return;
        }
        atStart = false;
      }
      if (closing) {
        const index = pending.toLowerCase().indexOf(closing);
        if (index >= 0) {
          reasoningText += pending.slice(0, index);
          pending = pending.slice(index + closing.length);
          closing = undefined;
        } else {
          let keep = end ? 0 : Math.min(pending.length, closing.length - 1);
          while (keep > 0 && !closing.startsWith(pending.slice(-keep).toLowerCase())) keep--;
          reasoningText += pending.slice(0, pending.length - keep);
          pending = pending.slice(pending.length - keep);
          return;
        }
      }
      reply += pending;
      pending = '';
    },
    snapshot: () => ({ reply, reasoningText }),
    length: () => reply.length + reasoningText.length + pending.length,
  };
}

export function splitCompletionText(message) {
  const text = completionText();
  text.append(message, true);
  return text.snapshot();
}

// Normalize each provider event before assembling the reply and usage.
export async function readCompletionStream(body, onProgress, mapEvent) {
  const decoder = new TextDecoder();
  const output = completionText();
  let buffer = '', data = [], model, usage, finishReason, error;
  let done = false;
  let lastUpdate = -Infinity;
  let publishedReasoning = false, publishedReply = false;

  async function dispatch() {
    if (!data.length) return;
    const payload = data.join('\n');
    data = [];
    if (payload.trim() === '[DONE]') {
      done = true;
      return;
    }
    const event = JSON.parse(payload);
    const chunk = mapEvent ? mapEvent(event) : event;
    if (chunk?.done) {
      done = true;
      return;
    }
    if (!chunk || typeof chunk !== 'object') return;
    model = chunk.model ?? model;
    const hasUsage = chunk.usage && typeof chunk.usage === 'object' && Object.keys(chunk.usage).length > 0;
    if (hasUsage) usage = { ...usage, ...chunk.usage };
    error = chunk.error ?? error;
    const choice = chunk.choices?.find(item => (item.index ?? 0) === 0);
    if (error) return;
    finishReason = choice?.finish_reason ?? finishReason;
    const delta = choice?.delta ?? choice?.message;
    const before = output.length();
    if (delta) output.append(delta);
    if (output.length() > 750000) throw new Error('Ответ модели слишком большой.');
    const now = performance.now();
    const snapshot = output.snapshot();
    const startsReasoning = !publishedReasoning && /\S/.test(snapshot.reasoningText);
    const startsReply = !publishedReply && /\S/.test(snapshot.reply);
    if (startsReasoning || startsReply || ((hasUsage || output.length() !== before) && now - lastUpdate >= 750)) {
      lastUpdate = now;
      publishedReasoning ||= startsReasoning;
      publishedReply ||= startsReply;
      await onProgress?.(snapshot, model, usage);
    }
  }

  async function readLines(end = false) {
    while (!done) {
      const newline = buffer.indexOf('\n');
      if (newline === -1 && (!end || !buffer)) break;
      const line = (newline === -1 ? buffer : buffer.slice(0, newline)).replace(/\r$/, '');
      buffer = newline === -1 ? '' : buffer.slice(newline + 1);
      if (!line) await dispatch();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (end && !done) await dispatch();
  }

  let interruption;
  try {
    for await (const bytes of body) {
      buffer += decoder.decode(bytes, { stream: true });
      await readLines();
      if (done || error) break;
      if (buffer.length > 1500000) throw new Error('Ответ модели слишком большой.');
    }
    if (!done && !error) {
      buffer += decoder.decode();
      await readLines(true);
    }
  } catch (cause) {
    if (!['TimeoutError', 'AbortError', 'ReasoningPhaseTimeout', 'RuntimeDeadline'].includes(cause.name) && !(cause instanceof TypeError)) throw cause;
    if (!output.length() && !usage) throw cause;
    if (!finishReason) interruption = cause.name;
  }
  output.append({}, true);
  const { reply, reasoningText } = output.snapshot();
  if (error && (reply || reasoningText)) interruption = 'ProviderError';
  if (!done && !finishReason && !error && !interruption) {
    interruption = 'UnexpectedEnd';
    error = { message: 'Поток ответа прервался.' };
  }
  return { model, usage, error, interruption, choices: [{ finish_reason: finishReason, message: { content: reply, reasoning_content: reasoningText } }] };
}

export function rejectsStreaming(response, result) {
  if (![400, 415, 422, 501].includes(response.status) || result?.usage || result?.choices?.length) return false;
  const error = result?.error ?? result;
  const message = [typeof error === 'string' ? error : error?.message, error?.detail, error?.code, error?.param,
    JSON.stringify(result?.detail ?? '')].join(' ');
  return /\bstream(?:ing|_options)?\b/i.test(message)
    && /(?:not support|doesn't support|unsupported|not implemented|not available|not enabled|unknown|unrecognized|unexpected|not allowed|extra_forbidden|extra inputs)/i.test(message);
}
