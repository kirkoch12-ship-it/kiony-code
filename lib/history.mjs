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
  && (turn.charge === undefined || turn.charge && ['free', 'plus', 'pro', 'other'].includes(turn.charge.pool)
    && (turn.charge.reserved === undefined || typeof turn.charge.reserved === 'boolean')
    && (turn.charge.reasoningTokens === undefined || Number.isSafeInteger(turn.charge.reasoningTokens)
      && turn.charge.reasoningTokens >= 0 && turn.charge.reasoningTokens <= turn.charge.tokens)
    && ['requests', 'tokens', 'cost'].every(field => Number.isFinite(turn.charge[field]) && turn.charge[field] >= 0));
const error = (status, message, conflict = false) => ({ status, body: { error: message, conflict } });
const ok = body => ({ status: 200, body });
const pinOrder = (a, b) => b.pinnedAt - a.pinnedAt || b.t - a.t;

function limitPins(chats, limit) {
  const pinned = chats.filter(chat => chat.pinnedAt);
  if (pinned.length <= limit) return chats;
  const excess = new Set(pinned.sort(pinOrder).slice(limit).map(chat => chat.id));
  return chats.map(chat => excess.has(chat.id) ? { ...chat, pinnedAt: undefined } : chat);
}

const snapshot = (entry, limit) => ({ enabled: Boolean(entry), chats: limitPins(entry?.chats || [], limit) });

export async function chatHistory(store, email, { savedChats, pinnedChats }, operation) {
  const key = `history:${email}`;
  if (!operation) return ok(snapshot(await store.get(key, strongJSON), pinnedChats));
  const { action, chat, id = chat?.id, revision, pinned } = operation;
  if (!['enable', 'save', 'delete', 'pin'].includes(action) || action !== 'enable' && !validId(id)
      || action === 'pin' && typeof pinned !== 'boolean') {
    return error(400, 'Некорректная операция с историей.');
  }
  if (action === 'save' && (chat?.id !== id || typeof chat.title !== 'string' || chat.title.length > 80
      || !Number.isSafeInteger(chat.t) || !Array.isArray(chat.msgs) || !chat.msgs.length || !chat.msgs.every(validTurn))) {
    return error(400, 'Некорректные данные чата.');
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    const entry = await store.getWithMetadata(key, strongJSON);
    if (entry && !entry.etag) break;
    if (action === 'enable' && entry) return ok(snapshot(entry.data, pinnedChats));
    if (!entry && action !== 'enable') return error(409, 'Сначала включи облачную историю.');
    const chats = limitPins(entry?.data.chats || [], pinnedChats);
    const previous = chats.find(item => item.id === id);
    const next = chats.filter(item => item.id !== id);
    let result = ok({ enabled: true, chats: [] });
    if (action === 'delete') {
      if (!previous) return ok({});
      if (previous.revision !== revision) return error(409, 'Чат изменился на другом устройстве.', true);
      result = ok({});
    } else if (action === 'pin') {
      if (!previous) return error(404, 'Чат не найден.');
      if (Boolean(previous.pinnedAt) === pinned) return ok({ chat: previous });
      if (pinned && chats.filter(item => item.pinnedAt).length >= pinnedChats) {
        return error(409, `На твоём тарифе можно закрепить до ${pinnedChats} чатов.`);
      }
      // A pin changes history metadata. Content edits keep their own revision.
      const updated = { ...previous, pinnedAt: pinned ? Date.now() : undefined };
      next.push(updated);
      result = ok({ chat: updated });
    } else if (action === 'save') {
      const { title, msgs, t } = chat;
      if (previous && previous.t === t && previous.title === title && JSON.stringify(previous.msgs) === JSON.stringify(msgs)) {
        return ok({ chat: previous });
      }
      if (previous?.revision !== revision) return error(409, 'Чат изменился на другом устройстве.', true);
      if (!previous && chats.length >= savedChats) {
        return { status: 409, body: { error: 'Лимит облачной истории достигнут.', code: 'history_limit', conflict: false } };
      }
      const pinnedAt = previous?.pinnedAt ?? (!previous && pinned === true
        && chats.filter(item => item.pinnedAt).length < pinnedChats ? Date.now() : undefined);
      const updated = { id, title, msgs, t, revision: randomUUID(), pinnedAt };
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
