// Kilo gives the exact visible token count only for the whole reply, without token boundaries.
export function limitReplyText(reply, limit, reportedTokens) {
  if (!limit || !reply || reportedTokens <= limit) return reply;
  const bytes = Buffer.from(reply);
  const tokens = reportedTokens ?? Math.ceil(bytes.length / 4);
  if (tokens <= limit) return reply;
  const end = Math.floor(bytes.length * limit / tokens);
  return new TextDecoder().decode(bytes.subarray(0, end), { stream: true });
}

// OpenAI-compatible SSE carries one JSON completion chunk per data event.
export async function readCompletionStream(body, onProgress) {
  const decoder = new TextDecoder();
  let buffer = '', data = [], reply = '', reasoning = '', model, usage, finishReason, error;
  let done = false;
  let lastUpdate = -Infinity;

  async function dispatch() {
    if (!data.length) return;
    const payload = data.join('\n');
    data = [];
    if (payload.trim() === '[DONE]') {
      done = true;
      return;
    }
    const chunk = JSON.parse(payload);
    if (!chunk || typeof chunk !== 'object') return;
    model = chunk.model ?? model;
    const hasUsage = chunk.usage && typeof chunk.usage === 'object' && Object.keys(chunk.usage).length > 0;
    if (hasUsage) usage = { ...usage, ...chunk.usage };
    error = chunk.error ?? error;
    const choice = chunk.choices?.find(item => (item.index ?? 0) === 0);
    if (error) return;
    finishReason = choice?.finish_reason ?? finishReason;
    const delta = choice?.delta ?? choice?.message;
    const text = typeof delta?.content === 'string' ? delta.content : '';
    const thought = delta?.reasoning_content ?? delta?.reasoning;
    const explanation = typeof thought === 'string' ? thought : '';
    reply += text;
    reasoning += explanation;
    if (reply.length + reasoning.length > 750000) throw new Error('Ответ модели слишком большой.');
    const now = performance.now();
    if ((hasUsage || text || explanation) && now - lastUpdate >= 750) {
      lastUpdate = now;
      await onProgress?.({ reply, reasoningText: reasoning }, model, usage);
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
    if (cause.name !== 'TimeoutError' && cause.name !== 'AbortError' && !(cause instanceof TypeError)) throw cause;
    if (!reply && !reasoning && !usage) throw cause;
    if (!finishReason) interruption = cause.name;
  }
  if (error && (reply || reasoning)) interruption = 'ProviderError';
  if (!done && !finishReason && !error && !interruption) {
    interruption = 'UnexpectedEnd';
    error = { message: 'Поток ответа прервался.' };
  }
  return { model, usage, error, interruption, choices: [{ finish_reason: finishReason, message: { content: reply, reasoning_content: reasoning } }] };
}

export function rejectsStreaming(response, result) {
  if (![400, 415, 422, 501].includes(response.status) || result?.usage || result?.choices?.length) return false;
  const error = result?.error ?? result;
  const message = [typeof error === 'string' ? error : error?.message, error?.detail, error?.code, error?.param,
    JSON.stringify(result?.detail ?? '')].join(' ');
  return /\bstream(?:ing|_options)?\b/i.test(message)
    && /(?:not support|doesn't support|unsupported|not implemented|not available|not enabled|unknown|unrecognized|unexpected|not allowed|extra_forbidden|extra inputs)/i.test(message);
}
