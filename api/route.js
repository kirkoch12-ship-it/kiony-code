import { ipAddress, waitUntil } from '@vercel/functions';
import { db } from '../lib/store.mjs';
import { finishChatJob } from '../lib/chat-jobs.mjs';
import { handleApi } from '../netlify/functions/api.mjs';
import { runChat } from '../netlify/functions/chat-background.mjs';

function startChat(_req, job) {
  waitUntil(runChat(job).catch(async error => {
    console.error('Kiony Code chat:', error.name);
    await finishChatJob(db(), `job:${job.jobId}`, job.email, {
      status: 'error',
      error: 'Не удалось обработать запрос',
    });
  }));
}

export default {
  fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname === '/api/route'
      ? `/api/${url.searchParams.get('kionyPath') || ''}`
      : url.pathname;
    return handleApi(req, path, startChat, ipAddress(req));
  },
};
