import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const strongJSON = { type: 'json', consistency: 'strong' };
const maxHistoryBytes = 3 * 1024 * 1024;
const validId = id => (typeof id === 'number' && Number.isSafeInteger(id) && id > 0)
  || (typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id));
const validTurn = turn => turn && ['user', 'assistant'].includes(turn.role)
  && (typeof turn.content === 'string' || (turn.role === 'assistant' && typeof turn.img === 'string' && turn.content === undefined))
  && ['img', 'attachmentName', 'attachmentPhoto', 'editName', 'limit', 'fileText', 'reasoningText']
    .every(field => turn[field] === undefined || typeof turn[field] === 'string')
  && (turn.charge === undefined || turn.charge && ['free', 'plus', 'other'].includes(turn.charge.pool)
    && (turn.charge.reserved === undefined || typeof turn.charge.reserved === 'boolean')
    && ['requests', 'tokens', 'cost'].every(field => Number.isFinite(turn.charge[field]) && turn.charge[field] >= 0));
const error = (status, message, conflict = false) => ({ status, body: { error: message, conflict } });
const ok = body => ({ status: 200, body });
const snapshot = entry => ({ enabled: Boolean(entry), chats: entry?.chats || [] });

export async function chatHistory(store, email, limit, operation) {
  const key = `history:${email}`;
  if (!operation) return ok(snapshot(await store.get(key, strongJSON)));
  const { action, chat, id = chat?.id, revision } = operation;
  if (!['enable', 'save', 'delete'].includes(action) || action !== 'enable' && !validId(id)) {
    return error(400, 'Некорректная операция с историей.');
  }
  if (action === 'save' && (chat?.id !== id || typeof chat.title !== 'string' || chat.title.length > 80
      || !Number.isSafeInteger(chat.t) || !Array.isArray(chat.msgs) || !chat.msgs.length || !chat.msgs.every(validTurn))) {
    return error(400, 'Некорректные данные чата.');
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    const entry = await store.getWithMetadata(key, strongJSON);
    if (entry && !entry.etag) break;
    if (action === 'enable' && entry) return ok(snapshot(entry.data));
    if (!entry && action !== 'enable') return error(409, 'Сначала включи облачную историю.');
    const chats = entry?.data.chats || [];
    const previous = chats.find(item => item.id === id);
    const next = chats.filter(item => item.id !== id);
    let result = ok({ enabled: true, chats: [] });
    if (action === 'delete') {
      if (!previous) return ok({});
      if (previous.revision !== revision) return error(409, 'Чат изменился на другом устройстве.', true);
      result = ok({});
    } else if (action === 'save') {
      const { title, msgs, t } = chat;
      if (previous && previous.t === t && previous.title === title && JSON.stringify(previous.msgs) === JSON.stringify(msgs)) {
        return ok({ chat: previous });
      }
      if (previous?.revision !== revision) return error(409, 'Чат изменился на другом устройстве.', true);
      if (!previous && chats.length >= limit) return error(409, `В облачной истории уже ${limit} чатов.`);
      const updated = { id, title, msgs, t, revision: randomUUID() };
      next.push(updated);
      result = ok({ chat: updated });
    }
    const data = { chats: next };
    if (Buffer.byteLength(JSON.stringify(data)) > maxHistoryBytes) {
      return error(413, 'В облачной истории закончилось место.');
    }
    const condition = entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true };
    if ((await store.setJSON(key, data, condition)).modified) return result;
    await delay(12 * (attempt + 1));
  }
  return error(503, 'Синхронизация временно недоступна. Попробуй ещё раз.');
}
