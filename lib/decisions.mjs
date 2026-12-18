// Accept a single-line question followed by text, or a separate first line.
export function decisionBody(model, prepared, kind) {
  const history = prepared.slice(0, -1);
  const [question] = prepared.at(-1).content.trim().split(/(?<=\?)\s+|\r?\n/, 1);
  const text = prepared.at(-1).content.trim().slice(question.length).trim();
  const messages = [...history];
  if (text || !messages.length) messages.push({ role: 'user', content: text || question });
  const input = kind === 'history'
    ? [{ role: 'user', content: [{ type: 'input_json', data: { messages } }] }]
    : messages.map(m => m.role + ': ' + m.content).join('\n');
  return { model, input, questions: [{ type: 'predicate', name: 'check', instructions: question.trim() }] };
}

export function decisionCompletion(result) {
  if (!result || result.error) return result;
  const answer = result.answers?.[0];
  const p = answer?.probability;
  const valid = answer?.type === 'predicate' && Number.isFinite(p) && p >= 0 && p <= 1;
  const verdict = p === 0.5 ? 'Неоднозначно' : p > 0.5 ? 'Да' : 'Нет';
  const content = valid
    ? verdict + '. По оценке модели, вероятность ответа «да» — ' + (p * 100).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' %.'
    : 'Модель не смогла дать оценку. Задай вопрос, на который можно ответить «да» или «нет».';
  const usage = result.usage;
  return { model: result.model, choices: [{ message: { content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: usage?.input_tokens, completion_tokens: usage?.output_tokens ?? 0, total_tokens: usage?.total_tokens } };
}
