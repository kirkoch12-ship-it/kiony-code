import { getStore } from '@netlify/blobs';

export class StorageConfigurationError extends Error {}

export function db() {
  const name = 'kiony-code';
  if (process.env.VERCEL !== '1') return getStore(name);

  const siteID = process.env.NETLIFY_SITE_ID?.trim();
  const token = process.env.NETLIFY_BLOBS_TOKEN?.trim();
  if (!siteID || !token) {
    throw new StorageConfigurationError('Хранилище аккаунтов пока не подключено к Vercel');
  }

  return getStore({ name, siteID, token, consistency: 'strong' });
}
