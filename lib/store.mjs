import { getStore } from '@netlify/blobs';

export class StorageConfigurationError extends Error {}

export function db() {
  const name = process.env.VERCEL_ENV === 'preview' && process.env.WORKOS_API_KEY
    ? 'kiony-code-workos-preview' : 'kiony-code';
  if (process.env.VERCEL !== '1') return getStore(name);

  const siteID = process.env.NETLIFY_SITE_ID?.trim();
  const token = process.env.NETLIFY_BLOBS_TOKEN?.trim();
  if (!siteID || !token) {
    throw new StorageConfigurationError('Хранилище аккаунтов пока не подключено к Vercel');
  }

  return getStore({ name, siteID, token, consistency: 'strong' });
}
