export function geminiBody(body) {
  return {
    contents: body.messages.map(({ role, content }) => ({
      role: role === 'assistant' ? 'model' : 'user',
      parts: typeof content === 'string' ? [{ text: content }] : content.map(part => part.type === 'image_url'
        ? { inlineData: { mimeType: 'image/png', data: part.image_url.url.slice('data:image/png;base64,'.length) } }
        : { text: part.text }),
    })),
    generationConfig: {
      maxOutputTokens: body.max_tokens,
      thinkingConfig: { thinkingLevel: body.reasoning_effort, includeThoughts: true },
    },
  };
}

export function geminiEvent(event) {
  const error = event?.error ?? event?.[0]?.error;
  if (error) return { error };
  const metadata = event?.usageMetadata;
  const usage = metadata && {
    ...(metadata.promptTokenCount != null && { prompt_tokens: metadata.promptTokenCount }),
    ...(metadata.totalTokenCount != null && { total_tokens: metadata.totalTokenCount }),
    ...(metadata.candidatesTokenCount != null || metadata.thoughtsTokenCount != null ? {
      completion_tokens: (metadata.candidatesTokenCount ?? 0) + (metadata.thoughtsTokenCount ?? 0),
    } : {}),
    ...(metadata.thoughtsTokenCount != null && {
      completion_tokens_details: { reasoning_tokens: metadata.thoughtsTokenCount },
    }),
  };
  return {
    model: event?.modelVersion,
    usage,
    choices: event?.candidates?.map(({ index, content, finishReason }) => ({
      index,
      finish_reason: finishReason === 'MAX_TOKENS' ? 'length' : finishReason?.toLowerCase(),
      message: {
        content: content?.parts?.filter(part => !part.thought).map(part => part.text).join('') ?? '',
        reasoning_content: content?.parts?.filter(part => part.thought).map(part => part.text).join('') ?? '',
      },
    })),
  };
}
