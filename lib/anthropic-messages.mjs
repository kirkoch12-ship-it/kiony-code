export function anthropicBody(body, effort) {
  const messages = body.messages.map(message => {
    if (!Array.isArray(message.content)) return message;
    const content = message.content.map(part => part.type === 'image_url' ? {
      type: 'image', source: { type: 'base64', media_type: 'image/png', data: part.image_url.url.slice('data:image/png;base64,'.length) },
    } : part);
    return { ...message, content };
  });
  return {
    ...body, messages,
    thinking: effort === 'off' ? { type: 'disabled' } : { type: 'adaptive', display: 'summarized' },
    output_config: { effort: effort === 'off' ? 'low' : effort },
  };
}

function normalizedUsage(usage) {
  return {
    ...(Number.isSafeInteger(usage?.input_tokens) && {
      prompt_tokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
    }),
    ...(Number.isSafeInteger(usage?.output_tokens) && { completion_tokens: usage.output_tokens }),
  };
}

const finishReason = reason => reason === 'max_tokens' ? 'length' : reason;

export function anthropicCompletion(message) {
  if (!Array.isArray(message?.content)) return message;
  return {
    model: message.model, usage: normalizedUsage(message.usage),
    choices: [{
      finish_reason: finishReason(message.stop_reason),
      message: {
        content: message.content.filter(block => block.type === 'text').map(block => block.text).join(''),
        reasoning_content: message.content.filter(block => block.type === 'thinking').map(block => block.thinking).join(''),
      },
    }],
  };
}

export function anthropicEvent(event) {
  switch (event?.type) {
    case 'message_start':
      return { model: event.message.model, usage: normalizedUsage(event.message.usage) };
    case 'message_delta':
      return { choices: [{ finish_reason: finishReason(event.delta?.stop_reason) }], usage: normalizedUsage(event.usage) };
    case 'content_block_start':
    case 'content_block_delta': {
      const block = event.content_block ?? event.delta;
      return { choices: [{ delta: { content: block?.text, reasoning_content: block?.thinking } }] };
    }
    case 'message_stop':
      return { done: true };
    case 'error':
      return { error: event.error };
  }
}
