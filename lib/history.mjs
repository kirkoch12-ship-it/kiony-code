import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const strongJSON = { type: 'json', consistency: 'strong' };
const maxHistoryBytes = 3 * 1024 * 1024;
const validId = id => (typeof id === 'number' && Number.isSafeInteger(id) && id > 0)
  || (typeof id === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id));
const validCharge = charge => charge === undefined || charge && ['free', 'plus', 'pro', 'other'].includes(charge.pool)
  && (charge.reserved === undefined || typeof charge.reserved === 'boolean')
  && (charge.reasoningTokens === undefined || Number.isSafeInteger(charge.reasoningTokens)
    && charge.reasoningTokens >= 0 && charge.reasoningTokens <= charge.tokens)
  && ['requests', 'tokens', 'cost'].every(field => Number.isFinite(charge[field]) && charge[field] >= 0);
const validTurn = turn => turn && ['user', 'assistant'].includes(turn.role)
  && (typeof turn.content === 'string' || (turn.role === 'assistant' && typeof turn.img === 'string' && turn.content === undefined))
  && ['img', 'attachmentName', 'attachmentPhoto', 'editName', 'limit', 'fileText', 'reasoningText']
    .every(field => turn[field] === undefined || typeof turn[field] === 'string')
  && (turn.browserStatus === undefined || typeof turn.browserStatus === 'string' && turn.browserStatus.length <= 550)
  && validCharge(turn.charge) && validCharge(turn.reviewCharge);
const error = (status, message, conflict = false) => ({ status, body: { error: message, conflict } });
const ok = body => ({ status: 200, body });
const pinOrder = (a, b) => b.pinnedAt - a.pinnedAt || b.t - a.t;
const validChat = chat => validId(chat?.id) && typeof chat.title === 'string' && chat.title.length <= 80
  && Number.isSafeInteger(chat.t) && Array.isArray(chat.msgs) && chat.msgs.length > 0 && chat.msgs.every(validTurn);
const sameContent = (a, b) => a?.t === b.t && a.title === b.title && JSON.stringify(a.msgs) === JSON.stringify(b.msgs);

function limitHistory(chats, { savedChats, pinnedChats }) {
  const pinned = chats.filter(chat => chat.pinnedAt).sort(pinOrder);
  const unpinned = [...chats.filter(chat => !chat.pinnedAt),
    ...pinned.slice(pinnedChats).map(chat => ({ ...chat, pinnedAt: undefined }))];
  return [...pinned.slice(0, pinnedChats), ...unpinned.sort((a, b) => b.t - a.t)].slice(0, savedChats);
}

function storedChat({ id, title, msgs, t }, pinnedAt) {
  return { id, title, msgs, t, revision: randomUUID(), pinnedAt };
}

function mergeLocalChats(chats, incoming, pinnedChats) {
  const merged = new Map(chats.map(chat => [chat.id, chat]));
  let freePins = pinnedChats - chats.filter(chat => chat.pinnedAt).length;
  for (const chat of incoming) {
    const previous = merged.get(chat.id);
    if (sameContent(previous, chat) || !previous && chat.revision) continue;
    if (previous && previous.revision !== chat.revision) {
      if (chat.revision && ![...merged.values()].some(item => sameContent(item, chat))) {
        const copy = storedChat({ ...chat, id: randomUUID() });
        merged.set(copy.id, copy);
      }
      continue;
    }
    let pinnedAt = previous?.pinnedAt;
    if (!previous && freePins > 0 && Number.isSafeInteger(chat.pinnedAt) && chat.pinnedAt > 0) {
      pinnedAt = chat.pinnedAt;
      freePins--;
    }
    merged.set(chat.id, storedChat(chat, pinnedAt));
  }
  return [...merged.values()];
}

export async function chatHistory(store, email, plan, operation = { action: 'read' }) {
  const key = `history:${email}`;
  const { savedChats, pinnedChats } = plan;
  const { action, chat, chats: incoming, id = chat?.id, revision, pinned } = operation;
  if (!['read', 'enable', 'sync', 'save', 'delete', 'pin'].includes(action)
      || ['save', 'delete', 'pin'].includes(action) && !validId(id) || action === 'pin' && typeof pinned !== 'boolean') {
    return error(400, 'Некорректная операция с историей.');
  }
  if (action === 'save' && (!validChat(chat) || chat.id !== id)
      || action === 'sync' && (!Array.isArray(incoming) || incoming.length > 100 || !incoming.every(validChat))) {
    return error(400, 'Некорректные данные чата.');
  }

  for (let attempt = 0; attempt < 8; attempt++) {
    const entry = await store.getWithMetadata(key, strongJSON);
    if (entry && !entry.etag) break;
    const original = entry?.data.chats ?? [];
    let chats = limitHistory(original, plan);
    let updated;
    const previous = chats.find(item => item.id === id);
    if (action === 'sync') {
      chats = mergeLocalChats(chats, incoming, pinnedChats);
    } else if (action === 'delete') {
      if (previous && previous.revision !== revision) return error(409, 'Чат изменился на другом устройстве.', true);
      chats = chats.filter(item => item.id !== id);
    } else if (action === 'pin') {
      if (!previous) return error(404, 'Чат не найден.');
      updated = previous;
      if (Boolean(previous.pinnedAt) !== pinned) {
        if (pinned && chats.filter(item => item.pinnedAt).length >= pinnedChats) {
          return error(409, `На твоём тарифе можно закрепить до ${pinnedChats} чатов.`);
        }
        updated = { ...previous, pinnedAt: pinned ? Date.now() : undefined };
        chats = chats.map(item => item.id === id ? updated : item);
      }
    } else if (action === 'save') {
      if (sameContent(previous, chat)) {
        updated = previous;
      } else {
        if (previous?.revision !== revision) return error(409, 'Чат изменился на другом устройстве.', true);
        const pinnedAt = previous?.pinnedAt ?? (!previous && pinned === true
          && chats.filter(item => item.pinnedAt).length < pinnedChats ? Date.now() : undefined);
        updated = storedChat(chat, pinnedAt);
        chats = [updated, ...chats.filter(item => item.id !== id).slice(0, savedChats - 1)];
      }
    }
    const bounded = limitHistory(chats, plan);
    const result = ok({ enabled: true, chats: bounded, ...(updated && { chat: updated }) });
    if (original.length === bounded.length && original.every((item, index) => item === bounded[index])) return result;
    const data = { chats: bounded };
    if (Buffer.byteLength(JSON.stringify(data)) > maxHistoryBytes) {
      return error(413, 'В облачной истории закончилось место.');
    }
    const condition = entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true };
    if ((await store.setJSON(key, data, condition)).modified) return result;
    await delay(12 * (attempt + 1));
  }
  return error(503, 'Синхронизация временно недоступна. Попробуй ещё раз.');
}
