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
    usage = chunk.usage ?? usage;
    error = chunk.error ?? error;
    const choice = chunk.choices?.find(item => (item.index ?? 0) === 0);
    if (!choice || error) return;
    finishReason = choice.finish_reason ?? finishReason;
    const delta = choice.delta ?? choice.message;
    const text = typeof delta?.content === 'string' ? delta.content : '';
    const thought = delta?.reasoning_content ?? delta?.reasoning;
    const explanation = typeof thought === 'string' ? thought : '';
    reply += text;
    reasoning += explanation;
    if (reply.length + reasoning.length > 750000) throw new Error('Ответ модели слишком большой.');
    const now = performance.now();
    if ((text || explanation) && now - lastUpdate >= 750) {
      lastUpdate = now;
      await onProgress?.({ reply, reasoningText: reasoning }, model);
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
  if (!done && !finishReason && !error) error = { message: 'Поток ответа прервался.' };
  return { model, usage, error, choices: [{ finish_reason: finishReason, message: { content: reply, reasoning_content: reasoning } }] };
}

export function rejectsStreaming(response, result) {
  if (![400, 415, 422, 501].includes(response.status) || result?.usage || result?.choices?.length) return false;
  const error = result?.error ?? result;
  const message = [typeof error === 'string' ? error : error?.message, error?.detail, error?.code, error?.param,
    JSON.stringify(result?.detail ?? '')].join(' ');
  return /\bstream(?:ing|_options)?\b/i.test(message)
    && /(?:not support|doesn't support|unsupported|not implemented|not available|not enabled|unknown|unrecognized|unexpected|not allowed|extra_forbidden|extra inputs)/i.test(message);
}
