import { randomUUID } from 'node:crypto';

export function kadoManagedKey() {
  const key = process.env.KADO_API_KEY?.trim();
  return /^kado_live_(?!byok_)\S+$/.test(key ?? '') ? key : undefined;
}

export function kadoRejectsReasoning(response, result) {
  if (![400, 422].includes(response.status) || result?.usage || result?.choices?.length) return false;
  return /\breasoning[_ ]effort\b/i.test(JSON.stringify(result?.error ?? result?.detail ?? result ?? {}));
}

export async function kadoUserId(store, email) {
  const key = `kado-user:${email}`;
  const saved = await store.get(key, { consistency: 'strong' });
  if (saved) return saved;

  const id = randomUUID();
  if ((await store.set(key, id, { onlyIfNew: true })).modified) return id;
  const existing = await store.get(key, { consistency: 'strong' });
  if (!existing) throw new Error('Не удалось подготовить запрос к модели. Попробуй ещё раз.');
  return existing;
}
