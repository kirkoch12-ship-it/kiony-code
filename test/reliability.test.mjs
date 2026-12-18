import assert from 'node:assert/strict';
import { createHash, scryptSync } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { limitReplyText, readCompletionStream, splitCompletionText } from '../lib/provider-stream.mjs';
import { browserCheckInput, browserCheckUsage, reserveBrowserCheck } from '../lib/browser-check.mjs';
import { MODELS } from '../lib/models.mjs';
import { reserveEmailNetworkAttempt, reservePasswordAccountAttempt, reservePasswordNetworkAttempt } from '../lib/login-limits.mjs';
import { claimRegistrationInbox, registrationClient, registrationGuard } from '../lib/registration-guard.mjs';

const email = 'audit-user@example.test';
const records = new Map();
const background = [];
const writes = [];
let version = 0;
let providerMode = 'reply';
let providerPayload;
let gatewayCompletion;
const coarenaRequests = [];
const geminiRequests = [];
let flashLiteInterrupted;
let flashLiteRecoveryRejected;
let geminiUnavailableAttempts = 0;
let paidLengthLimited = false;
const cometRequests = [];
let kimiPrice = 0, kimiCalls = 0;
const modelScopeRequests = [];
const kiloRequests = [];
const requestyRequests = [];
const kadoRequests = [];
let kadoRateLimited = false;
let kadoRejectsMax = false;
const gemmaUpstream = 'google/gemma-4-31b-it';
let requestyRate = 0;
let requestyCost = 0;
let requestyCompletion;
let requestyTrial = false;
const kiloModels = [
  'baidu/ernie-5.5-flash-preview:free', 'particle-ai/particle-1:free',
];
let kiloPrice = '0';
let kiloTrialModel;
let kiloResponseModel;
let kiloCost = 0;
let kiloCompletion;
let kiloPhaseTimeout = false;
let providerWait;
let providerStarted;
let stream;
let providerCalls = 0;
let catalogWait;
let catalogStarted;
let blockedProfile;
const otherEmail = 'another-user@example.test';
const otherToken = 'a'.repeat(48);

Object.assign(process.env, {
  VERCEL: '1', VERCEL_ENV: 'production', NETLIFY_SITE_ID: 'audit-site',
  NETLIFY_BLOBS_TOKEN: 'audit-storage', WORKOS_API_KEY: 'audit-workos',
  WORKOS_CLIENT_ID: 'audit-client', AI_GATEWAY_API_KEY: 'audit-gateway',
  COARENA_URL: 'https://coarena.ai/api/v1', COARENA_KEY: 'audit-coarena',
  CODE_LIST: '{"RETRY":"2:m","SHARED":"1:w","NEWER":"3:m","LEGACY":"1:w"}',
});
for (const name of ['FIREBASE_API_KEY', 'FIREBASE_PROJECT_ID', 'RESEND_API_KEY', 'REGISTRATION_EMAIL_FROM', 'KILO_API_KEY', 'REQUESTY_API_KEY', 'KADO_API_KEY']) delete process.env[name];

globalThis[Symbol.for('@vercel/request-context')] = { get: () => ({ waitUntil: promise => background.push(promise) }) };
globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input);
  const method = (options.method ?? 'GET').toUpperCase();
  if (url.hostname === 'api.netlify.com') {
    const prefix = /^\/api\/v1\/blobs\/audit-site\/site:kiony-code(-workos-preview)?\//.exec(url.pathname);
    assert.ok(prefix);
    const key = (prefix[1] ? 'preview:' : '') + url.pathname.slice(prefix[0].length);
    if (method === 'DELETE') {
      records.delete(decodeURIComponent(key));
      return new Response(null, { status: 204 });
    }
    return Response.json({ url: 'https://audit-blobs.example.test/' + key });
  }
  if (url.hostname === 'audit-blobs.example.test') {
    const key = decodeURIComponent(url.pathname.slice(1));
    const record = records.get(key);
    if (method === 'GET') return record ? new Response(record.body, { headers: { etag: record.etag } }) : new Response(null, { status: 404 });
    assert.equal(method, 'PUT');
    if (key === blockedProfile) return Response.json({ message: 'simulated write failure' }, { status: 400 });
    const headers = new Headers(options.headers);
    if ((headers.get('if-match') && headers.get('if-match') !== record?.etag) || (headers.get('if-none-match') === '*' && record)) {
      return new Response(null, { status: 412 });
    }
    const etag = 'revision-' + ++version;
    records.set(key, { body: options.body, etag });
    writes.push(key);
    return new Response(null, { headers: { etag } });
  }
  if (url.hostname === 'api.workos.com') {
    assert.equal(method, 'POST');
    const body = JSON.parse(options.body);
    assert.equal(body.email, email);
    if (url.pathname.endsWith('/magic_auth')) return Response.json({});
    assert.equal(body.code, '123456');
    return Response.json({ user: { email, id: 'audit-user', email_verified: true } });
  }
  if (url.hostname === 'generativelanguage.googleapis.com') {
    if (url.pathname === '/v1beta/openai/chat/completions') {
      assert.equal(new Headers(options.headers).get('authorization'), 'Bearer gemini-fixture');
      const request = JSON.parse(options.body);
      assert.equal(request.model, 'gemini-3.8-flash');
      assert.equal(request.stream, true);
      assert.equal(request.stream_options.include_usage, true);
      geminiRequests.push({ model: request.model, request, streaming: true });
      if (providerMode === 'timeout') throw new DOMException('fixture timeout', 'TimeoutError');
      const events = [
        { model: request.model, choices: [{ delta: { content: 'Готово' }, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 42, completion_tokens: 9, total_tokens: 51 } },
      ];
      return new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n',
        { headers: { 'content-type': 'text/event-stream' } });
    }
    const streaming = url.pathname.endsWith(':streamGenerateContent');
    const model = url.pathname.match(/^\/v1beta\/models\/(gemini-helium|gemini-3\.5-flash-lite):/)?.[1];
    assert.ok(model);
    assert.equal(url.pathname, '/v1beta/models/' + model + ':' + (streaming ? 'streamGenerateContent' : 'generateContent'));
    assert.equal(url.searchParams.get('alt'), streaming ? 'sse' : null);
    assert.equal(new Headers(options.headers).get('x-goog-api-key'), 'gemini-fixture');
    const request = JSON.parse(options.body);
    geminiRequests.push({ model, request, streaming });
    if (geminiUnavailableAttempts > 0) {
      geminiUnavailableAttempts--;
      return Response.json({ error: { status: 'UNAVAILABLE' } }, { status: 503, headers: { 'retry-after': '0' } });
    }
    const thought = { thought: true, text: 'Краткое резюме проверки' };
    const answer = { text: 'Готово' };
    const usageMetadata = { promptTokenCount: 120, candidatesTokenCount: 19, thoughtsTokenCount: 5, totalTokenCount: 144 };
    const completion = parts => ({ candidates: [{ content: { parts }, finishReason: 'STOP' }], usageMetadata });
    if (!streaming && model === 'gemini-3.5-flash-lite' && flashLiteRecoveryRejected) {
      return Response.json({ error: { status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
    }
    if (!streaming) return Response.json(completion([thought, answer]));
    if (model === 'gemini-3.5-flash-lite' && flashLiteInterrupted) {
      const partial = { candidates: [{ content: { parts: [flashLiteInterrupted === 'visible' ? answer : thought] } }] };
      if (flashLiteInterrupted === 'visible') partial.usageMetadata = usageMetadata;
      return new Response('data: ' + JSON.stringify(partial) + '\n\n', { headers: { 'content-type': 'text/event-stream' } });
    }
    const chunks = [{ candidates: [{ content: { parts: [thought] } }] }, completion([answer])];
    return new Response(chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join(''),
      { headers: { 'content-type': 'text/event-stream' } });
  }
  if (url.hostname === 'coarena.ai') {
    assert.equal(url.pathname, '/api/v1/chat/completions');
    const body = JSON.parse(options.body);
    coarenaRequests.push(body);
    if (body.model === 'ergo-1-0' && paidLengthLimited) {
      const prompt = 70;
      const completion = body.max_tokens;
      return Response.json({ model: body.model, usage: {
        prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion,
        completion_tokens_details: { reasoning_tokens: 512 },
      }, choices: [{ message: { content: 'Часть ответа' }, finish_reason: 'length' }] });
    }
    return Response.json({ model: body.model, usage: { prompt_tokens: 350, completion_tokens: 12, total_tokens: 362 },
      choices: [{ message: { content: 'На изображении бирюзовый квадрат.' }, finish_reason: 'stop' }] });
  }
  if (url.hostname === 'api.kado.so') {
    assert.equal(url.pathname, '/v1/chat/completions');
    assert.match(new Headers(options.headers).get('authorization'), /^Bearer kado_live_fixture(?:-rotated)?$/);
    const request = JSON.parse(options.body);
    kadoRequests.push(request);
    if (kadoRateLimited) return Response.json({ error: { message: 'Rate limit exceeded' } }, { status: 429 });
    if (kadoRejectsMax && request.reasoning_effort === 'max') {
      return Response.json({ error: { message: 'Unsupported value', param: 'reasoning_effort' } }, { status: 400 });
    }
    const thinking = request.reasoning_effort && request.reasoning_effort !== 'none';
    return new Response([
      ...(thinking ? [{ model: 'kado', choices: [{ delta: { reasoning_content: 'Проверка' } }] }] : []),
      { model: 'kado', choices: [{ delta: { content: 'Готово' }, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30,
        ...(thinking && { completion_tokens_details: { reasoning_tokens: 4 } }) } },
    ].map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  }
  if (url.hostname === 'apinex.bond') {
    assert.equal(url.pathname, '/api/public/models');
    assert.equal(options.headers, undefined);
    return Response.json({ models: [{ id: 'free/kimi-k3', provider: 'Free', health: 'live',
      allowFree: true, dollarsPer1M: 0, outputDollarsPer1M: kimiPrice }] });
  }
  if (url.hostname === 'api.apinex.bond') {
    kimiCalls++;
    assert.equal(url.pathname, '/v1/chat/completions');
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer kimi-test');
    const { model } = JSON.parse(options.body);
    assert.equal(model, 'free/kimi-k3');
    return Response.json({ model, usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
      choices: [{ message: { content: 'Готовый ответ' }, finish_reason: 'stop' }] });
  }
  if (url.hostname === 'api-inference.modelscope.ai' || url.hostname === 'api.cometapi.com') {
    const body = JSON.parse(options.body);
    const isComet = url.hostname === 'api.cometapi.com';
    (isComet ? cometRequests : modelScopeRequests).push({ path: url.pathname, body });
    if (isComet && url.pathname === '/v1/messages') {
      const headers = new Headers(options.headers);
      assert.equal(headers.get('x-api-key'), 'test-comet');
      assert.equal(headers.get('anthropic-version'), '2023-06-01');
      assert.equal(body.stream_options, undefined);
      const usage = { input_tokens: 40, cache_read_input_tokens: 4, output_tokens: 1 };
      if (body.thinking.type === 'disabled') {
        return Response.json({ model: body.model, content: [{ type: 'text', text: 'Прямой ответ' }],
          stop_reason: 'end_turn', usage: { ...usage, output_tokens: 8 } });
      }
      const chunks = [
        { type: 'message_start', message: { model: body.model, usage } },
        { type: 'content_block_start', content_block: { type: 'thinking', thinking: '' } },
        { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Краткое рассуждение.' } },
        { type: 'content_block_delta', delta: { type: 'signature_delta', signature: 'internal-signature' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Готовый ответ' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } },
        { type: 'message_stop' },
      ];
      return new Response(chunks.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } });
    }
    assert.equal(url.pathname, '/v1/chat/completions');
    return Response.json({ model: body.model, usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 },
      choices: [{ message: { content: 'Готовый ответ' }, finish_reason: 'stop' }] });
  }
  if (url.hostname === 'router.requesty.ai') {
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer requesty-fixture');
    if (url.pathname === '/v1/models') {
      const rates = { input_price: 0, output_price: 0, cached_price: 0 };
      return Response.json({ data: [{
        id: gemmaUpstream, api: 'chat', ...rates, supports_vision_inline: true, max_output_tokens: 8192,
        privacy_comments: requestyTrial ? 'API Trial Terms apply' : 'N/A',
        pricing: [{ ...rates, output_price: requestyRate }],
      }] });
    }
    assert.equal(url.pathname, '/v1/chat/completions');
    const body = JSON.parse(options.body);
    requestyRequests.push(body);
    if (requestyCompletion) return requestyCompletion(body);
    const result = [
      { model: gemmaUpstream, choices: [{ delta: { reasoning_content: 'Проверяю картинку.' } }] },
      { model: gemmaUpstream, choices: [{ delta: { content: 'На картинке квадрат.' }, finish_reason: 'stop' }] },
      { model: gemmaUpstream, choices: [], usage: { prompt_tokens: 120, completion_tokens: 20, total_tokens: 140, cost: requestyCost } },
      '[DONE]',
    ];
    return new Response(result.map(chunk => `data: ${typeof chunk === 'string' ? chunk : JSON.stringify(chunk)}\n\n`).join(''),
      { headers: { 'content-type': 'text/event-stream' } });
  }
  if (url.hostname === 'ai-gateway.kilo.ai') {
    if (url.pathname === '/api/v1/models') {
      return Response.json({ data: kiloModels.map(id => ({
        id, isFree: true, pricing: { prompt: '0', completion: kiloPrice, discount: 0 },
        ...(id === kiloTrialModel && { description: 'Trial use only' }),
      })) });
    }
    assert.equal(url.pathname, '/api/v1/chat/completions');
    const body = JSON.parse(options.body);
    kiloRequests.push({ body, authorization: new Headers(options.headers).get('authorization') });
    const reasoningExhausted = body.reasoning?.effort === 'xhigh' && !kiloCompletion;
    const thinking = body.reasoning?.effort === 'none' ? {} : { reasoning: 'Проверка' };
    const chunk = { model: kiloResponseModel ?? body.model, choices: [{ delta: thinking }] };
    if (kiloPhaseTimeout && body.reasoning?.effort === 'xhigh') {
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(Buffer.from(`data: ${JSON.stringify(chunk)}\n\n`));
        setTimeout(() => controller.error(new DOMException('phase cut', 'ReasoningPhaseTimeout')), 25);
      } }), { headers: { 'content-type': 'text/event-stream' } });
    }
    const answer = { choices: [reasoningExhausted
      ? { delta: {}, finish_reason: 'length' } : { delta: { content: kiloCompletion?.text ?? 'Квадрат' }, finish_reason: 'stop' }] };
    const reasoningTokens = reasoningExhausted ? body.max_tokens : kiloCompletion?.reasoningTokens;
    const output = reasoningExhausted ? body.max_tokens : kiloCompletion ? kiloCompletion.visibleTokens + reasoningTokens : 10;
    const usage = { choices: [], usage: { prompt_tokens: 30, completion_tokens: output, total_tokens: 30 + output, cost: kiloCost,
      ...(reasoningTokens !== undefined && { completion_tokens_details: { reasoning_tokens: reasoningTokens } }) } };
    return new Response([chunk, answer, usage].map(event => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  }
  if (url.hostname === 'ai-gateway.vercel.sh') {
    if (url.pathname.endsWith('/models')) {
      catalogStarted?.();
      if (catalogWait) await catalogWait;
      return Response.json({ data: ['recursive/flint-v1.1', 'langchain/raven-1', 'subquadratic/subq-snap-1.3']
        .map(id => ({ id, pricing: { input: '0', output: '0.0' } })) });
    }
    if (url.pathname === '/v1/decisions') {
      const body = JSON.parse(options.body);
      assert.equal(body.stream, undefined);
      assert.equal(body.questions[0].instructions, 'Есть ошибка?');
      if (body.model === 'langchain/raven-1') assert.equal(body.input[0].content[0].data.messages[0].content, 'test');
      else assert.equal(body.input, 'user: test');
      return Response.json({ model: body.model, answers: [{type:'predicate', probability:0.87}],
        usage: {input_tokens:30,output_tokens:0,total_tokens:30} });
    }
    assert.equal(url.pathname, '/v1/chat/completions');
    providerCalls++;
    providerPayload = JSON.parse(options.body);
    providerStarted?.();
    if (providerMode === 'busy') return Response.json({}, { status: 503 });
    if (providerMode === 'timeout') throw new DOMException('fixture timeout', 'TimeoutError');
    if (providerMode === 'abortable') await new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }));
    if (providerWait) await providerWait;
    if (providerMode === 'streaming') return new Response(new ReadableStream({ start(controller) {
      stream = controller;
      options.signal.addEventListener('abort', () => controller.error(options.signal.reason), { once: true });
    } }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
    if (providerMode === 'no-stream' && providerPayload.stream) {
      return Response.json({ error: { message: 'This model does not support streaming' } }, { status: 422 });
    }
    if (providerMode === 'reasoning-length' && providerPayload.reasoning?.effort === 'high') {
      const output = providerPayload.max_tokens;
      return Response.json({
        usage: { prompt_tokens: 21, completion_tokens: output, total_tokens: 21 + output,
          completion_tokens_details: { reasoning_tokens: output - 3 } },
        choices: [{ message: { content: 'Начало ответа', reasoning_content: 'Черновик' }, finish_reason: 'length' }],
      });
    }
    if (providerMode === 'rate-limit') return Response.json({ error: { message: 'busy' } }, { status: 429 });
    if (gatewayCompletion) return Response.json(gatewayCompletion);
    return Response.json({ usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 }, choices: [{ message: { content: 'Готово', reasoning_content: 'Проверка' }, finish_reason: 'stop' }] });
  }
  throw new Error('Unexpected external request ' + url.hostname);
};

// Keep the Kilo adapter regression tests independent of the live catalog.
assert.ok(['tinsel-alpha','ernie-5.5-flash-preview','particle-1','kado-overflow'].every(id => !MODELS[id]));
Object.assign(MODELS, {
  'ernie-5.5-flash-preview': {
    capability: 2, pro: true,
    name: 'ERNIE 5.5 Flash Preview', description: 'Быстрые ответы по тексту и коду. Провайдер может использовать запросы для обучения.',
    unavailableReason: 'Бесплатный доступ закончился',
    provider: 'kilo', upstream: 'baidu/ernie-5.5-flash-preview:free', input: 0, output: 0,
    reasoningLevels: ['none', 'low', 'medium', 'high'],
  },
  'particle-1': {
    capability: 3, pro: true, vision: true,
    name: 'Particle‑1', description: 'Задачи по коду и анализ картинок. Провайдер может использовать запросы для обучения.',
    unavailableReason: 'Бесплатный доступ закончился',
    provider: 'kilo', upstream: 'particle-ai/particle-1:free', input: 0, output: 0,
    reasoningLevels: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'],
  },
});
const { default: route } = await import('../api/route.js');
const { db } = await import('../lib/store.mjs');
const { dailyUsageKeys, settleQuota } = await import('../lib/quota.mjs');
async function api(path, { token, body } = {}) {
  const [resource, query] = path.split('?');
  const url = new URL('https://kiony.local/api/route' + (query ? '?' + query : ''));
  url.searchParams.set('kionyPath', resource);
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = 'Bearer ' + token;
  const response = await route.fetch(new Request(url, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) }));
  return { status: response.status, body: await response.json() };
}

await test('Vercel router returns auth capabilities and guards private API routes', async () => {
  assert.deepEqual(await api('auth/config'), { status: 200, body: { google: null, workos: true, emailRegistration: false } });
  assert.equal((await api('me')).status, 401);
  assert.equal((await api('job?id=missing')).status, 401);
  assert.equal((await api('history')).status, 401);
  assert.equal((await api('job/cancel?id=missing', { body: {} })).status, 401);
  assert.equal((await api('owner/accounts', { body: {} })).status, 403);
  assert.equal((await api('missing')).status, 404);
});

await test('API body limits return 400 and 413 without starting account operations', async () => {
  const url = 'https://kiony.local/api/auth';
  const send = (body, headers) => route.fetch(new Request(url, {
    method: 'POST', body, headers: { 'content-type': 'application/json', ...headers },
  }));
  const before = writes.length;
  assert.equal((await send('{')).status, 400);
  assert.equal((await send('null')).status, 400);
  assert.equal((await send('[]')).status, 400);
  assert.equal((await send(JSON.stringify({ password: 'p'.repeat(33 * 1024) }))).status, 413);
  assert.equal((await send('{}', { 'content-length': '65536' })).status, 413);
  assert.equal((await route.fetch(new Request(url))).status, 404);
  assert.equal(writes.length, before);
});

await test('Existing password accounts can sign in and distributed login buckets apply a retry interval', async () => {
  const store = db();
  const address = 'password-limit@example.test';
  const password = 'a valid legacy password';
  const salt = 'fixture-salt';
  await store.setJSON(`u:${address}`, { salt, hash: scryptSync(password, salt, 32).toString('hex') });
  const login = (email, ip) => route.fetch(new Request('https://kiony.local/api/auth', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip },
    body: JSON.stringify({ action: 'login', email, password }),
  }));
  const signedIn = await login(address, '192.0.2.1');
  assert.equal(signedIn.status, 200);
  assert.equal((await api('me', { token: (await signedIn.json()).token })).status, 200);

  for (let i = 0; i < 9; i++) assert.equal(await reservePasswordAccountAttempt(store, address), 0);
  const accountLimited = await login(address, '192.0.2.2');
  assert.equal(accountLimited.status, 429);
  assert.ok(Number(accountLimited.headers.get('retry-after')) > 0);

  const ip = '192.0.2.3';
  for (let i = 0; i < 30; i++) assert.equal(await reservePasswordNetworkAttempt(store, ip), 0);
  assert.equal((await login('new-email@example.test', ip)).status, 429);
  assert.equal(await reservePasswordNetworkAttempt(store, ip, Date.now() + 16 * 60 * 1000), 0);

  const mailIp = '192.0.2.4';
  for (let i = 0; i < 8; i++) assert.equal(await reserveEmailNetworkAttempt(store, mailIp), 0);
  const mailLimited = await route.fetch(new Request('https://kiony.local/api/auth/workos', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': mailIp },
    body: JSON.stringify({ mode: 'register', email: 'new-email@example.test', password }),
  }));
  assert.equal(mailLimited.status, 429);
  assert.ok(Number(mailLimited.headers.get('retry-after')) > 0);
});

await test('Registration quotas are shared over a network and reserve a browser atomically', async () => {
  const store = db();
  const getClient = ip => registrationClient(new Request('https://kiony.local'), ip);
  const now = Date.UTC(2027, 0, 4, 12);
  const first = getClient('2001:db8:aa:10::1');
  const contenders = await Promise.all([
    registrationGuard(store, 'one@example.test', first, { reserve: true, now }),
    registrationGuard(store, 'two@example.test', first, { reserve: true, now }),
  ]);
  assert.equal(contenders.filter(result => result === undefined).length, 1);
  assert.equal(contenders.find(Boolean).status, 429);
  assert.equal(await registrationGuard(store, 'three@example.test', getClient('2001:db8:aa:10::2'), { reserve: true, now }), undefined);
  assert.equal(await registrationGuard(store, 'four@example.test', getClient('2001:db8:aa:10::3'), { reserve: true, now }), undefined);
  const fifth = getClient('2001:db8:aa:10::4');
  const networkBlock = await registrationGuard(store, 'five@example.test', fifth, { reserve: true, now });
  assert.equal(networkBlock.status, 429);
  assert.match(networkBlock.error, /этой сети/);
  assert.equal(await registrationGuard(store, 'five@example.test', fifth, { reserve: true, now: now + 864e5 }), undefined);
  assert.equal((await registrationGuard(store, 'six@example.test', first, { now: now + 864e5 })).status, 429);
  assert.equal(await registrationGuard(store, 'six@example.test', first, { now: now + 7 * 864e5 }), undefined);
  assert.equal(getClient('::ffff:192.0.2.51').network, getClient('192.0.2.51').network);
});

await test('Gmail aliases use one inbox while other domains keep distinct addresses', async () => {
  const store = db();
  const client = () => registrationClient(new Request('https://kiony.local'));
  assert.equal(await claimRegistrationInbox(store, 'mail.box@gmail.com'), true);
  assert.equal(await claimRegistrationInbox(store, 'mail.box@gmail.com'), true);
  assert.equal((await registrationGuard(store, 'mailbox+second@googlemail.com', client())).status, 409);
  await store.setJSON('u:firstmail@gmail.com', {});
  assert.equal((await registrationGuard(store, 'first.mail+tag@gmail.com', client())).status, 409);
  for (const address of ['a.b@example.test', 'ab@example.test', 'ab+tag@example.test']) {
    assert.equal(await registrationGuard(store, address, client(), { reserve: true }), undefined);
  }
});

let token;
await test('WorkOS registration stores an account and the returned session resolves to a Free plan', async () => {
  const config = await route.fetch(new Request('https://kiony.local/api/auth/config'));
  const setCookie = config.headers.get('set-cookie');
  assert.match(setCookie, /^__Host-kc_registration=[0-9a-f]{48}; Path=\/; .*; Secure; HttpOnly; SameSite=Lax$/);
  const cookie = setCookie.split(';', 1)[0];
  const send = (path, body) => route.fetch(new Request('https://kiony.local/api/' + path, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'x-real-ip': '192.0.2.20' }, body: JSON.stringify(body),
  }));
  const sent = await send('auth/workos', { email, mode: 'register', password: 'test-password' });
  assert.equal(sent.status, 200);
  const challenge = await sent.json();
  assert.equal(challenge.verificationRequired, true);
  const confirmed = await send('auth/workos', { email, mode: 'register', challengeId: challenge.challengeId, code: '123456' });
  assert.equal(confirmed.status, 200);
  ({ token } = await confirmed.json());
  assert.equal((await send('auth/workos', { email: 'another-signup@example.test', mode: 'register', password: 'test-password' })).status, 429);
  assert.equal((await send('auth', { email, action: 'login', password: 'test-password' })).status, 200);
  assert.match(token, /^[a-f0-9]{48}$/);
  const me = await api('me', { token });
  assert.equal(me.body.planName, 'Free');
  assert.equal(me.body.savedChats, 3);
  assert.deepEqual(me.body.browserChecks, { used: 0, limit: 5 });
  assert.deepEqual(me.body.plans.map(plan => plan.browserChecks), [5, 10, 20, 30]);
  assert.equal(me.body.freeUsage.t, 0);
  assert.equal((await api('owner/accounts', { token, body: {} })).status, 403);
});

await test('The model catalog orders Free by capability and paid pools by output price', async () => {
  const previousKey = process.env.MODELSCOPE_API_KEY;
  process.env.MODELSCOPE_API_KEY = 'catalog-fixture';
  try {
    const { models } = (await api('me', { token })).body;
    assert.deepEqual(models.map(model => model.id), [
      'nemotron-3.5-lightning-free', 'subq-snap-1.3', 'raven-1', 'flint-v1.1',
      'kado', 'gemini-3.5-flash-lite', 'beam-contributor',
      'qwen3.8-27b', 'gemini-3-8-flash', 'glm-5.2', 'gemini-helium', 'gpt-6-luna', 'ergo-1-0',
      'gemma-4-31b-it', 'ernie-5.5-flash-preview', 'deepseek-v4-pro-0813', 'kimi-k3', 'particle-1',
      'mistral-nemo', 'ling-3.0-flash', 'qwen3.7-flash', 'mimo-v2.6-flash',
      'qwen4-35b-a3b', 'claude-haiku-5-5', 'gpt-6-2-sol',
    ]);
    assert.equal(models.find(model => model.id === 'glm-5.2').outputPrice, 0);
  } finally {
    if (previousKey === undefined) delete process.env.MODELSCOPE_API_KEY;
    else process.env.MODELSCOPE_API_KEY = previousKey;
  }
});

const pausedModels = ['glm-5.2', 'gpt-6-luna', 'ergo-1-0', 'ernie-5.5-flash-preview', 'particle-1'];
await test('Paused models are visible but cannot start generation or consume quota', async (t) => {
  const previousKey = process.env.MODELSCOPE_API_KEY;
  process.env.MODELSCOPE_API_KEY = 'catalog-fixture';
  t.after(() => {
    if (previousKey === undefined) delete process.env.MODELSCOPE_API_KEY;
    else process.env.MODELSCOPE_API_KEY = previousKey;
  });
  const { createSession } = await import('../lib/sessions.mjs');
  const token = await createSession(db(), 'paused-models@example.test');
  const before = (await api('me', { token })).body;
  for (const model of pausedModels) {
    const entry = before.models.find(item => item.id === model);
    assert.equal(entry.cap, 0);
    assert.ok(entry.unavailableReason);
    const { body: { jobId } } = await api('chat', { token, body: { model, messages: [{ role: 'user', content: 'Тест' }] } });
    await background.at(-1);
    const { body } = await api('job?id=' + jobId, { token });
    assert.equal(body.status, 'error');
    assert.equal(body.error, entry.unavailableReason);
    assert.equal(body.charge, undefined);
  }
  const after = (await api('me', { token })).body;
  for (const pool of ['freeUsage', 'plusUsage', 'proUsage']) assert.deepEqual(after[pool], before[pool]);
});

// Exercise the routing adapters with fixtures even while their real models are paused.
for (const model of pausedModels) delete MODELS[model].unavailableReason;

await test('Gemini Helium uses the Google key, image input, reasoning and the Plus quota', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const token = await createSession(db(), 'helium@example.test');
  const model = 'gemini-helium';
  const key = process.env.GEMINI_API_KEY;
  const catalog = async () => (await api('me', { token })).body;
  const start = async (options = {}) => {
    const { status, body } = await api('chat', { token, body: {
      model, messages: [{ role: 'user', content: 'Ответь кратко' }], ...options,
    } });
    assert.equal(status, 200);
    await background.at(-1);
    return (await api('job?id=' + body.jobId, { token })).body;
  };
  try {
    delete process.env.GEMINI_API_KEY;
    assert.equal((await catalog()).models.find(m => m.id === model).cap, 0);
    assert.match((await start()).error, /недоступна из-за настроек сайта/);
    assert.equal(geminiRequests.length, 0);

    process.env.GEMINI_API_KEY = ' gemini-fixture ';
    const entry = (await catalog()).models.find(m => m.id === model);
    assert.equal(entry.plus, true);
    assert.equal(entry.cap, 20);
    assert.deepEqual(entry.reasoningLevels, ['minimal', 'low', 'medium', 'high', 'xhigh']);
    assert.equal(entry.reasoningDefault, 'minimal');
    assert.ok(!(await catalog()).models.some(m => m.id === 'gemini-4-hydrogen'));
    const result = await start({ reasoning: 'xhigh', attachment: {
      type: 'image', name: 'square.png',
      content: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKUlEQVR4nO3NMQ0AAAgDsElB6qSjgoOkSf9m2lMRCAQCgUAgEAgEX4IFJViAPf9cmWUAAAAASUVORK5CYII=',
    } });
    const { request, streaming } = geminiRequests.at(-1);
    assert.equal(streaming, true);
    assert.deepEqual(request.generationConfig.thinkingConfig, { thinkingLevel: 'xhigh', includeThoughts: true });
    assert.ok(request.generationConfig.maxOutputTokens > 0);
    assert.equal(request.contents.at(-1).parts[1].inlineData.mimeType, 'image/png');
    assert.equal(result.reply, 'Готово');
    assert.equal(result.reasoningText, 'Краткое резюме проверки');
    assert.deepEqual(result.charge, { pool: 'plus', requests: 1, tokens: 144, cost: 0, reasoningTokens: 5 });

    geminiUnavailableAttempts = 3;
    const unavailable = await start();
    assert.match(unavailable.error, /Запрос и токены не списаны/);
    assert.deepEqual(unavailable.charge, { pool: 'plus', requests: 0, tokens: 0, cost: 0 });
    assert.equal(geminiRequests.at(-1).request.generationConfig.thinkingConfig.thinkingLevel, 'minimal');
    assert.equal(geminiRequests.length, 4);
    assert.deepEqual((await catalog()).plusUsage, { r: 1, t: 144, c: 0 });

    geminiUnavailableAttempts = 2;
    const recovered = await start();
    assert.equal(geminiRequests.length, 7);
    assert.deepEqual(geminiRequests.slice(4).map(call => call.streaming), [true, false, false]);
    assert.equal(recovered.reply, 'Готово');
    assert.deepEqual(recovered.charge, { pool: 'plus', requests: 1, tokens: 144, cost: 0, reasoningTokens: 5 });
  } finally {
    geminiUnavailableAttempts = 0;
    if (key === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = key;
  }
});

await test('Trial-only endpoints are blocked and Flash-Lite uses Free quota', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const token = await createSession(db(), 'new-free-models@example.test');
  const oldKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'gemini-fixture';
  const start = async model => {
    const { status, body } = await api('chat', { token, body: {
      model, messages: [{ role: 'user', content: 'Ответь кратко' }],
    } });
    assert.equal(status, 200);
    await background.at(-1);
    return (await api('job?id=' + body.jobId, { token })).body;
  };
  try {
    kiloTrialModel = kiloModels[0];
    const count = kiloRequests.length;
    assert.match((await start('ernie-5.5-flash-preview')).error, /только для пробного использования/);
    assert.equal(kiloRequests.length, count);

    const gemini = await start('gemini-3.5-flash-lite');
    assert.equal(gemini.status, 'done');
    assert.equal(gemini.charge.pool, 'free');
    assert.equal(geminiRequests.at(-1).request.generationConfig.thinkingConfig.thinkingLevel, 'minimal');
  } finally {
    kiloTrialModel = undefined;
    if (oldKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = oldKey;
  }
});

await test('Flash-Lite recovers a reasoning-only disconnect and charges confirmed tokens on a partial reply', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const token = await createSession(db(), 'flash-lite-recovery@example.test');
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'gemini-fixture';
  const start = async () => {
    const created = await api('chat', { token, body: {
      model: 'gemini-3.5-flash-lite', reasoning: 'high', messages: [{ role: 'user', content: 'Напиши простую игру' }],
    } });
    assert.equal(created.status, 200);
    await background.at(-1);
    return (await api('job?id=' + created.body.jobId, { token })).body;
  };
  try {
    flashLiteInterrupted = 'reasoning';
    const before = geminiRequests.length;
    const recovered = await start();
    assert.equal(recovered.status, 'done');
    assert.equal(recovered.reply, 'Готово');
    assert.equal(recovered.charge.requests, 1);
    assert.equal(recovered.charge.tokens, 144);
    assert.equal(recovered.charge.reserved, undefined);
    assert.deepEqual(geminiRequests.slice(before).map(({ request, streaming }) => [
      streaming, request.generationConfig.thinkingConfig.thinkingLevel,
    ]), [[true, 'high'], [false, 'minimal']]);

    flashLiteInterrupted = 'visible';
    const partial = await start();
    assert.equal(partial.limit, 'interrupted');
    assert.equal(partial.reply, 'Готово');
    assert.equal(partial.charge.tokens, 144);
    assert.equal(partial.charge.reserved, undefined);
    assert.equal(geminiRequests.length, before + 3);
    assert.deepEqual((await api('me', { token })).body.freeUsage, { r: 2, t: 288 });

    flashLiteInterrupted = 'reasoning';
    flashLiteRecoveryRejected = true;
    const rejected = await start();
    assert.equal(rejected.status, 'error');
    assert.equal(rejected.charge.tokens, 0);
    assert.equal(rejected.charge.reserved, undefined);
    assert.deepEqual((await api('me', { token })).body.freeUsage, { r: 3, t: 288 });
  } finally {
    flashLiteInterrupted = undefined;
    flashLiteRecoveryRejected = undefined;
    if (previousKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  }
});

await test('Kado shares the Free quota and uses a stable pseudonymous ID across models and keys', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const store = db();
  const first = 'kado-first@example.test';
  const second = 'kado-second@example.test';
  const session = await createSession(store, first);
  const otherSession = await createSession(store, second);
  const start = async (model, token = session, extra = {}) => {
    const { status, body: { jobId } } = await api('chat', { token, body: {
      model, messages: [{ role: 'user', content: 'Ответь кратко' }], ...extra,
    } });
    assert.equal(status, 200);
    await background.at(-1);
    return (await api('job?id=' + jobId, { token })).body;
  };
  const catalog = async () => (await api('me', { token: session })).body.models.filter(m => m.id === 'kado');
  try {
    const disabled = await catalog();
    assert.deepEqual(disabled.map(model => model.name), ['DeepSeek V4.1 Flash 1017']);
    assert.ok(disabled.every(m => m.free && m.cap === 0 && !m.vision && !/Kado/i.test(m.description + m.unavailableReason)));
    process.env.KADO_API_KEY = 'kado_live_byok_fixture';
    assert.match((await start('kado')).error, /недоступна из-за настроек сайта/);
    assert.equal(kadoRequests.length, 0);

    process.env.KADO_API_KEY = ' kado_live_fixture ';
    assert.deepEqual((await catalog()).map(m => [m.id, m.cap, m.browserReview]), [['kado', 40, false]]);
    assert.match((await start('kado', session, { browserReview: {} })).error, /автоисправления/);
    const result = await start('kado', session, { safety_identifier: 'client-supplied-id' });
    assert.equal(result.reply, 'Готово');
    assert.deepEqual(result.charge, { pool: 'free', requests: 1, tokens: 30, cost: 0 });
    assert.match(kadoRequests[0].safety_identifier, /^[a-f0-9-]{36}$/);
    assert.equal(kadoRequests[0].model, 'kado');
    assert.equal(kadoRequests[0].max_tokens, 16384);
    assert.equal(kadoRequests[0].reasoning_effort, undefined);

    process.env.KADO_API_KEY = 'kado_live_fixture-rotated';
    assert.equal((await start('kado', await createSession(store, first))).status, 'done');
    assert.equal(kadoRequests[1].model, 'kado');
    assert.equal(kadoRequests[1].safety_identifier, kadoRequests[0].safety_identifier);
    assert.equal((await start('kado', otherSession)).status, 'done');
    assert.notEqual(kadoRequests[2].safety_identifier, kadoRequests[0].safety_identifier);

    kadoRateLimited = true;
    const limited = await start('kado');
    assert.match(limited.error, /Провайдер ограничил запросы/);
    assert.deepEqual(limited.charge, { pool: 'free', requests: 0, tokens: 0, cost: 0 });
    assert.deepEqual((await api('me', { token: session })).body.freeUsage, { r: 2, t: 60 });

    kadoRateLimited = false;
    for (const model of await catalog()) {
      assert.deepEqual(model.reasoningLevels, ['none', 'low', 'high', 'max']);
      for (const level of model.reasoningLevels) {
        const job = await start(model.id, session, { reasoning: level });
        const request = kadoRequests.at(-1);
        assert.equal(request.model, model.id);
        assert.equal(request.reasoning_effort, level);
        assert.equal(request.max_tokens, level === 'none' ? 11264 : 16384);
        assert.equal(job.reply, 'Готово');
        assert.equal(job.reasoningText, level === 'none' ? '' : 'Проверка');
        assert.equal(job.charge.reasoningTokens, level === 'none' ? undefined : 4);
      }
    }
    kadoRejectsMax = true;
    const retried = await start('kado', session, { reasoning: 'max' });
    assert.equal(retried.reply, 'Готово');
    assert.equal(retried.reasoningFallback, true);
    assert.deepEqual(retried.charge, { pool: 'free', requests: 1, tokens: 30, cost: 0 });
    assert.deepEqual(kadoRequests.slice(-2).map(request => request.reasoning_effort), ['max', undefined]);
    assert.equal(kadoRequests.at(-2).safety_identifier, kadoRequests.at(-1).safety_identifier);
  } finally {
    delete process.env.KADO_API_KEY;
    kadoRateLimited = false;
    kadoRejectsMax = false;
  }
});

await test('Kilo uses an independent Pro quota and allows only verified free endpoints', async () => {
  const attachment = { type: 'image', name: 'square.png',
    content: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKUlEQVR4nO3NMQ0AAAgDsElB6qSjgoOkSf9m2lMRCAQCgUAgEAgEX4IFJViAPf9cmWUAAAAASUVORK5CYII=' };
  const start = async (model, options = {}, session = token) => {
    const { status, body } = await api('chat', { token: session, body: {
      model, messages: [{ role: 'user', content: 'Какой цвет на картинке?' }], ...options,
    } });
    assert.equal(status, 200);
    await background.at(-1);
    return (await api('job?id=' + body.jobId, { token: session })).body;
  };
  const { body: before } = await api('me', { token });
  assert.deepEqual(before.proUsage, { r: 0, t: 0 });
  assert.equal(before.proLimits.req, 17);
  assert.deepEqual(before.plans.map(plan => plan.quotas.pro.req), [17, 34, 66, 100]);
  assert.deepEqual(before.models.filter(model => model.pro && model.cap).map(model => [model.id, model.cap]), [
    ['ernie-5.5-flash-preview', 17], ['particle-1', 17],
  ]);

  const particle = await start('particle-1', { attachment, reasoning: 'low' });
  assert.equal(particle.status, 'done');
  assert.equal(particle.reasoningText, 'Проверка');
  assert.deepEqual(particle.charge, { pool: 'pro', requests: 1, tokens: 40, cost: 0 });
  const { body, authorization } = kiloRequests.at(-1);
  assert.equal(authorization, null);
  assert.equal(body.model, kiloModels[1]);
  assert.deepEqual(body.reasoning, { effort: 'low' });
  assert.deepEqual(body.messages.at(-1).content[1], { type: 'image_url', image_url: { url: attachment.content } });

  const ernie = await start('ernie-5.5-flash-preview');
  assert.equal(ernie.status, 'done');
  assert.equal(ernie.charge.pool, 'pro');
  assert.equal(kiloRequests.at(-1).body.model, kiloModels[0]);
  assert.equal(kiloRequests.at(-1).authorization, null);
  const { body: after } = await api('me', { token });
  assert.deepEqual(after.proUsage, { r: 2, t: 80 });
  assert.deepEqual(after.freeUsage, before.freeUsage);
  assert.deepEqual(after.plusUsage, before.plusUsage);
  for (const field of ['r', 't', 'c']) assert.equal(after.usage[field], before.usage[field]);

  const dispatches = kiloRequests.length;
  assert.match((await start('ernie-5.5-flash-preview', { attachment })).error, /не принимает картинки/);
  assert.match((await start('nemotron-3.5-super-vl', { attachment })).error, /Такой модели нет/);
  kiloPrice = '0.001';
  try {
    assert.match((await start('particle-1')).error, /нулевую цену/);
  } finally {
    kiloPrice = '0';
  }
  assert.equal(kiloRequests.length, dispatches);
  assert.deepEqual((await api('me', { token })).body.proUsage, after.proUsage);

  kiloResponseModel = 'unexpected/model';
  try {
    const substituted = await start('particle-1');
    assert.equal(substituted.status, 'error');
    assert.match(substituted.error, /другой модели/);
    assert.equal(substituted.progress, undefined);
  } finally {
    kiloResponseModel = undefined;
  }

  const { createSession } = await import('../lib/sessions.mjs');
  process.env.VERCEL_ENV = 'preview';
  try {
    assert.equal((await api('me', { token })).status, 401);
    const session = await createSession(db(), email);
    const { models } = (await api('me', { token: session })).body;
    assert.deepEqual(models.filter(model => model.pro && model.cap).map(model => model.id), ['ernie-5.5-flash-preview', 'particle-1']);
    const previewDispatches = kiloRequests.length;
    assert.match((await start('nemotron-3.5-super-vl', { attachment }, session)).error, /Такой модели нет/);
    assert.equal(kiloRequests.length, previewDispatches);

    process.env.KILO_API_KEY = ' kilo-fixture ';
    assert.equal((await start('ernie-5.5-flash-preview', {}, session)).status, 'done');
    assert.equal(kiloRequests.at(-1).authorization, 'Bearer kilo-fixture');

    kiloCost = 0.000001;
    assert.match((await start('particle-1', {}, session)).error, /превысил выделенный лимит/);
    kiloCost = 0;
    assert.match((await start('particle-1', {}, session)).error, /лимит приостановлен/);
  } finally {
    delete process.env.KILO_API_KEY;
    kiloCost = 0;
    process.env.VERCEL_ENV = 'production';
  }
});

await test('Pro preserves reasoning preferences and separates the reply cap from the combined provider allowance', async () => {
  const ask = async (model, content, reasoning) => {
    const response = await api('chat', { token, body: { model, messages: [{ role: 'user', content }], reasoning } });
    assert.equal(response.status, 200);
    await background.at(-1);
    return (await api('job?id=' + response.body.jobId, { token })).body;
  };
  const code = 'Напиши хтмл код небольшой игры с машинами';
  for (const model of ['particle-1', 'ernie-5.5-flash-preview']) {
    const job = await ask(model, code);
    assert.equal(job.status, 'done');
    assert.equal(job.reasoningText, 'Проверка');
    assert.equal(kiloRequests.at(-1).body.reasoning, undefined);
    assert.equal(kiloRequests.at(-1).body.max_tokens, 12288);
  }
  assert.equal((await ask('particle-1', code, 'none')).status, 'done');
  assert.equal(kiloRequests.at(-1).body.reasoning.effort, 'none');
  assert.equal(kiloRequests.at(-1).body.max_tokens, 8192);

  const { current } = dailyUsageKeys(email, 'pro');
  const store = db();
  const quota = await store.get(current, { type: 'json' });
  try {
    kiloCompletion = { text: 'Готовый ответ', visibleTokens: 4, reasoningTokens: 9000 };
    const complete = await ask('particle-1', code, 'xhigh');
    assert.equal(complete.status, 'done');
    assert.equal(complete.reply, 'Готовый ответ');
    assert.equal(complete.charge.reasoningTokens, 9000);
    assert.equal(complete.charge.tokens, 9034);
    assert.equal(complete.limit, undefined);

    kiloCompletion = { text: 'a'.repeat(10000), visibleTokens: 10000, reasoningTokens: 2000 };
    const limited = await ask('ernie-5.5-flash-preview', code, 'high');
    assert.equal(limited.status, 'done');
    assert.equal(limited.limit, 'reply');
    assert.equal(limited.generationCap, 8192);
    assert.equal(limited.reply.length, 8192);
    assert.equal(limited.charge.tokens, 12030);
  } finally {
    kiloCompletion = undefined;
    await store.setJSON(current, quota);
  }

  const completed = await ask('particle-1', code, 'xhigh');
  assert.deepEqual(kiloRequests.slice(-2).map(({ body }) => [body.reasoning.effort, body.max_tokens]), [
    ['xhigh', 12288], ['none', 8192],
  ]);
  assert.equal(completed.status, 'done');
  assert.equal(completed.reply, 'Квадрат');
  assert.equal(completed.reasoningText, 'Проверка');
  assert.equal(completed.charge.requests, 1);
  assert.equal(completed.charge.reasoningTokens, 12288);
  assert.equal(completed.charge.tokens, 12358);
  assert.equal(completed.charge.reserved, undefined);

  kiloPhaseTimeout = true;
  try {
    const resumed = await ask('particle-1', code, 'xhigh');
    assert.equal(resumed.status, 'done');
    assert.equal(resumed.reasoningText, 'Проверка');
    assert.equal(resumed.reply, 'Квадрат');
    assert.equal(resumed.charge.requests, 1);
    assert.equal(resumed.charge.reserved, true);
    assert.ok(resumed.charge.tokens < 20480);
  } finally {
    kiloPhaseTimeout = false;
  }

  const afterFailure = await store.get(current, { type: 'json' });
  try {
    await store.setJSON(current, { ...afterFailure, t: 44000 });
    const constrained = await ask('particle-1', code, 'xhigh');
    assert.equal(constrained.limit, 'tokens');
    assert.ok(constrained.generationCap < 1000);
    assert.match(constrained.error, /остаток дневной квоты токенов/);
    assert.equal(constrained.retryWithoutReasoning, undefined);
  } finally {
    await store.setJSON(current, afterFailure);
  }
});

await test('The visible-reply cap preserves Unicode and uses confirmed output totals when available', () => {
  assert.equal(limitReplyText('ab🚗cd', 1), 'ab');
  assert.equal(limitReplyText('ab🚗cd', 2), 'ab🚗cd');
  assert.equal(limitReplyText('ab🚗cd', 1, 1), 'ab🚗cd');
  assert.equal(limitReplyText('ab🚗cd', 2, 4), 'ab');
});

await test('Requesty activates only the verified free Gemma route and keeps it in the Pro quota', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const address = 'requesty@example.test';
  const session = await createSession(db(), address);
  const profile = async () => (await api('me', { token: session })).body;
  const model = async () => (await profile()).models.find(m => m.id === 'gemma-4-31b-it');
  const attachment = { type: 'image', name: 'square.png',
    content: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKUlEQVR4nO3NMQ0AAAgDsElB6qSjgoOkSf9m2lMRCAQCgUAgEAgEX4IFJViAPf9cmWUAAAAASUVORK5CYII=' };
  const ask = async (id = 'gemma-4-31b-it') => {
    const response = await api('chat', { token: session, body: {
      model: id, reasoning: 'high', messages: [{ role: 'user', content: 'Опиши картинку.' }], attachment,
    } });
    assert.equal(response.status, 200);
    await background.at(-1);
    return (await api('job?id=' + response.body.jobId, { token: session })).body;
  };
  const disabled = await model();
  assert.equal(disabled.pro, true);
  assert.equal(disabled.vision, true);
  assert.equal(disabled.cap, 0);
  assert.equal(disabled.unavailableReason, 'Модель пока не подключена');
  assert.match((await ask()).error, /Модель пока недоступна из-за настроек сайта/);
  assert.match((await ask('nvidia/nemotron-3-ultra-550b-a55b')).error, /Такой модели нет/);
  assert.equal(requestyRequests.length, 0);
  assert.deepEqual((await profile()).proUsage, { r: 0, t: 0 });

  process.env.REQUESTY_API_KEY = ' requesty-fixture ';
  try {
    const available = await model();
    assert.equal(available.cap, 17);
    assert.equal(available.unavailableReason, undefined);
    assert.deepEqual(available.reasoningLevels, ['high']);
    const reply = await ask();
    assert.equal(reply.status, 'done');
    assert.equal(reply.reply, 'На картинке квадрат.');
    assert.equal(reply.reasoningText, 'Проверяю картинку.');
    assert.deepEqual(reply.charge, { pool: 'pro', requests: 1, tokens: 140, cost: 0 });
    const body = requestyRequests.at(-1);
    assert.equal(body.model, gemmaUpstream);
    assert.equal(body.max_tokens, 8192);
    assert.equal(body.reasoning_effort, 'high');
    assert.deepEqual(body.messages.at(-1).content[1], { type: 'image_url', image_url: { url: attachment.content } });

    requestyRate = 0.000001;
    assert.match((await ask()).error, /не удалось подтвердить нулевую цену/);
    requestyRate = 0;
    requestyTrial = true;
    assert.match((await ask()).error, /пробного использования/);
    requestyTrial = false;
    assert.equal(requestyRequests.length, 1);
    assert.deepEqual((await profile()).proUsage, { r: 1, t: 140 });

    requestyCost = 0.000001;
    assert.match((await ask()).error, /превысил выделенный лимит/);
    requestyCost = 0;
    assert.match((await ask()).error, /лимит приостановлен/);
    assert.equal(requestyRequests.length, 2);
  } finally {
    delete process.env.REQUESTY_API_KEY;
    requestyRate = requestyCost = 0;
    requestyTrial = false;
  }
});

await test('A paid two-phase answer stays within one request and accounts for both provider calls', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const session = await createSession(db(), 'paid-answer@example.test');
  providerMode = 'reasoning-length';
  const before = providerCalls;
  try {
    const response = await api('chat', { token: session, body: {
      model: 'qwen3.7-flash', reasoning: 'high', messages: [{ role: 'user', content: 'Test' }],
    } });
    assert.equal(response.status, 200);
    assert.ok(response.body.waitMs > 300000);
    await background.at(-1);
    const { body: job } = await api('job?id=' + response.body.jobId, { token: session });
    assert.equal(providerCalls - before, 2);
    assert.equal(providerPayload.max_tokens, 4096);
    assert.deepEqual(providerPayload.reasoning, { effort: 'none' });
    assert.equal(job.status, 'done');
    assert.equal(job.reply, 'Готово');
    assert.equal(job.reasoningText, 'Черновик');
    assert.deepEqual(job.charge, { pool: 'other', requests: 1, tokens: 12339, reasoningTokens: 12285, cost: 0.00159987 });
  } finally {
    providerMode = 'reply';
  }
});

await test('Free models have larger reply and reasoning allowances within the existing daily limits', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const store = db();
  const address = 'allowance@example.test';
  const session = await createSession(store, address);
  const ask = async (model, reasoning) => {
    const response = await api('chat', { token: session, body: {
      model, reasoning, messages: [{ role: 'user', content: 'Test' }],
    } });
    assert.equal(response.status, 200);
    await background.at(-1);
    const { body: job } = await api('job?id=' + response.body.jobId, { token: session });
    assert.equal(job.status, 'done');
    return job;
  };
  const allowances = [12288, 16384, 18432, 20480];
  const freeAllowances = [13312, 17408, 20480, 22528];
  const freeReplies = [11264, 17408, 22528, 30720];
  for (const [plan, allowance] of allowances.entries()) {
    const until = Date.now() + 864e5;
    await store.setJSON(`u:${address}`, { plan, per: 'm', until });
    const { body: profile } = await api('me', { token: session });
    assert.equal(profile.reasoningAllowance, allowance);
    assert.deepEqual(profile.plans.map(p => p.reasoningAllowance), allowances);
    assert.equal(profile.freeLimits.reasoningAllowance, freeAllowances[plan]);
    assert.equal(profile.freeLimits.maxTok, freeReplies[plan]);
    assert.deepEqual(profile.plans.map(p => p.quotas.free.reasoningAllowance), freeAllowances);
    assert.deepEqual(profile.plans.map(p => p.quotas.free.maxTok), freeReplies);
    assert.deepEqual([profile.freeLimits.req, profile.plusLimits.req, profile.proLimits.req, profile.limits.req], [
      [40, 45, 17, 20], [80, 55, 34, 60], [150, 90, 66, 120], [280, 120, 100, 230],
    ][plan]);
    assert.deepEqual([profile.freeLimits.tok, profile.plusLimits.tok, profile.proLimits.tok, profile.limits.tok], [
      [80000, 62000, 45000, 20000], [200000, 125000, 100000, 100000],
      [400000, 250000, 200000, 200000], [750000, 380000, 390000, 500000],
    ][plan]);
    assert.deepEqual([profile.plusLimits.inTok, profile.plusLimits.maxTok, profile.plusLimits.bud], [
      [1000, 6144, 0.018], [2500, 8192, 0.04], [5000, 9728, 0.09], [10000, 10240, 0.2],
    ][plan]);
    assert.equal(profile.limits.maxTok, [4096, 6144, 9216, 10240][plan]);
    assert.deepEqual(profile.plans.map(p => p.quotas.plus.bud), [0.018, 0.04, 0.09, 0.2].map(bud => ({ m: bud, w: bud })));
    assert.deepEqual(profile.plans.map(p => p.quotas.other.bud), [0.008, 0.02, 0.04, 0.1].map(bud => ({ m: bud, w: bud })));
    if (plan > 0) {
      await store.setJSON(`u:${address}`, { plan, per: 'w', until });
      const { body: weekly } = await api('me', { token: session });
      assert.deepEqual(weekly, { ...profile, per: 'w' });
    }

    assert.equal((await ask('flint-v1.1', 'medium')).charge.pool, 'free');
    assert.deepEqual(providerPayload.reasoning, { effort: 'medium' });
    assert.equal(providerPayload.max_tokens, freeReplies[plan] + freeAllowances[plan]);
    assert.equal((await ask('gpt-6-luna')).charge.pool, 'plus');
    assert.equal(coarenaRequests.at(-1).max_tokens, profile.plusLimits.maxTok + allowance);
    assert.equal((await ask('particle-1')).charge.pool, 'pro');
    assert.equal(kiloRequests.at(-1).body.max_tokens, allowance);
    assert.equal((await ask('mistral-nemo')).charge.pool, 'other');
    assert.equal(providerPayload.reasoning, undefined);
    assert.equal(providerPayload.max_tokens, profile.limits.maxTok + allowance);
    await ask('ling-3.0-flash', 'off');
    assert.deepEqual(providerPayload.reasoning, { enabled: false });
    assert.equal(providerPayload.max_tokens, profile.limits.maxTok);
  }
  const { current } = dailyUsageKeys(address);
  const quota = await store.get(current, { type: 'json' });
  await store.setJSON(`u:${address}`, { plan: 0, per: 'm', until: 0 });
  await store.setJSON(current, { ...quota, nanos: 7997000 });
  const last = await ask('mistral-nemo');
  assert.equal(providerPayload.max_tokens, 49);
  assert.equal(last.charge.cost, 0.000000879);
  assert.equal((await api('me', { token: session })).body.usage.c, 0.007997879);
});

await test('Ultra models on Free keep longer paid replies and receive both ends of a long code continuation', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const session = await createSession(db(), 'long-code@example.test');
  const ask = async messages => {
    const response = await api('chat', { token: session, body: { model: 'qwen3.7-flash', messages } });
    assert.equal(response.status, 200);
    await background.at(-1);
    return (await api('job?id=' + response.body.jobId, { token: session })).body;
  };
  const first = { role: 'user', content: 'Сделай игру' };
  const complete = '```html game.html\n<!doctype html><html><script>\n' + 'const pixel = 1;\n'.repeat(800) + '</script></html>\n```';
  try {
    gatewayCompletion = {
      usage: { prompt_tokens: 1886, completion_tokens: 3601, total_tokens: 5487, completion_tokens_details: { reasoning_tokens: 123 } },
      choices: [{ message: { content: complete, reasoning_content: 'План' }, finish_reason: 'stop' }],
    };
    const long = await ask([first]);
    assert.equal(long.status, 'done');
    assert.equal(long.reply, complete);
    assert.equal(long.limit, undefined);
    assert.equal(long.charge.tokens, 5487);
    assert.equal(long.charge.reasoningTokens, 123);

    const resumed = '<html>' + ' '.repeat(17_000) + '</html>\n```';
    gatewayCompletion = {
      usage: { prompt_tokens: 1100, completion_tokens: 4000, total_tokens: 5100 },
      choices: [{ message: { content: resumed }, finish_reason: 'stop' }],
    };
    const truncated = '```html game.html\n' + 'a'.repeat(6000) + '\nПоследний фрагмент';
    const continuation = await ask([first, { role: 'assistant', content: truncated }, { role: 'user', content: 'Продолжи', continuation: true }]);
    assert.equal(continuation.status, 'done');
    assert.equal(continuation.reply, resumed);
    assert.equal(continuation.limit, undefined);
    const context = providerPayload.messages[0].content;
    assert.ok(context.includes('```html game.html'));
    assert.ok(context.includes('Середина прошлого ответа опущена'));
    assert.ok(context.endsWith('Последний фрагмент'));
  } finally {
    gatewayCompletion = undefined;
  }
});

await test('A tight daily quota compacts history and allows the final token for a reply', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const store = db();
  const address = 'compact-history@example.test';
  const session = await createSession(store, address);
  const { current } = dailyUsageKeys(address);
  const seed = t => store.setJSON(current, { r: 1, t, nanos: 0, m: {}, pending: {} });
  const ask = async messages => {
    const { body } = await api('chat', { token: session, body: { model: 'qwen3.7-flash', messages } });
    await background.at(-1);
    return (await api('job?id=' + body.jobId, { token: session })).body;
  };

  await seed(18_400);
  const request = 'Оптимизируй игру под телефон и сохрани управление';
  const oldCode = '```html\n<!doctype html><html><script>\n' + 'const pixel = 1;\n'.repeat(350) + '</script></html>\n```';
  const answer = await ask([{ role: 'assistant', content: oldCode }, { role: 'user', content: request }]);
  assert.equal(answer.status, 'done');
  assert.equal(answer.contextReduced, true);
  assert.match(providerPayload.messages.at(-1).content, /Оптимизируй игру под телефон и сохрани управление/);
  assert.ok(providerPayload.messages[0].content.length < oldCode.length);
  const reservedInput = providerPayload.messages.reduce((bytes, message) => bytes + Buffer.byteLength(message.content), 0)
    + providerPayload.messages.length * 16 + 32;
  assert.equal(reservedInput + providerPayload.max_tokens, 1600);

  const short = 'Да?';
  const shortest = Buffer.byteLength(short) + 48;
  await seed(20_000 - shortest - 1);
  try {
    gatewayCompletion = { usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      choices: [{ message: { content: 'Да' }, finish_reason: 'length' }] };
    const last = await ask([{ role: 'user', content: short }]);
    assert.equal(providerPayload.max_tokens, 1);
    assert.equal(last.reply, 'Да');
    assert.equal(last.limit, 'tokens');
    assert.equal(last.continuationStop, 'context-tokens');
  } finally {
    gatewayCompletion = undefined;
  }

  await seed(20_000 - shortest);
  const calls = providerCalls;
  const exhausted = await ask([{ role: 'user', content: short }]);
  assert.match(exhausted.error, /Дневного остатка токенов/);
  assert.equal(exhausted.quotaReason, 'tokens');
  assert.equal(providerCalls, calls);
});

await test('A cut-off Gemma answer uses released tokens to finish its file within the same request', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const store = db();
  const address = 'gemma-continuation@example.test';
  const { current } = dailyUsageKeys(address, 'pro');
  await store.setJSON(current, { r: 16, t: 31_516, nanos: 0, m: {}, pending: {} });
  const token = await createSession(store, address);
  process.env.REQUESTY_API_KEY = 'requesty-fixture';
  const partial = '```html game.html\n<!doctype html><html><body><button>Старт</button>\n';
  const remainder = '<main>Игра загружена</main>\n</body></html>';
  let firstCap, followUpCap, firstTokens, secondInput;
  let continueGeneration;
  let childStarted;
  const childReady = new Promise(resolve => { childStarted = resolve; });
  const childGate = new Promise(resolve => { continueGeneration = resolve; });
  const reply = (text, input, output, thinking, finish_reason) => Response.json({ model: gemmaUpstream,
    usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output, cost: 0,
      completion_tokens_details: { reasoning_tokens: thinking } }, choices: [{ message: { content: text }, finish_reason }] });
  requestyCompletion = async body => {
    const context = body.messages.at(-1).content;
    if (!firstCap) {
      firstCap = body.max_tokens;
      firstTokens = firstCap + 2245;
      return reply(partial, 2245, firstCap, 644, 'length');
    }
    followUpCap = body.max_tokens;
    secondInput = Buffer.byteLength(context) + 48;
    childStarted();
    await childGate;
    return reply('```html\n' + remainder, 240, 180, 20, 'stop');
  };

  try {
    const messages = [{ role: 'assistant', content: 'x'.repeat(7900) }, { role: 'user', content: 'Доделай игру' }];
    const started = await api('chat', { token, body: { model: 'gemma-4-31b-it', messages, reasoning: 'high' } });
    const work = background.at(-1);
    try {
      await Promise.race([childReady, work]);
      assert.ok(firstCap > 3000 && firstCap < 6400);
      assert.ok(followUpCap > 1000);
      assert.equal(secondInput + followUpCap, 45_000 - 31_516 - firstTokens);
      const pending = (await api('job?id=' + started.body.jobId + '&usage=1', { token })).body;
      assert.equal(pending.continuing, true);
      assert.equal(pending.progress.reply, partial);
      assert.equal(pending.usage.r, 17);
    } finally {
      continueGeneration();
      await work;
    }
    const job = (await api('job?id=' + started.body.jobId, { token })).body;
    assert.equal(job.status, 'done');
    assert.equal(job.reply, partial + remainder + '\n```');
    assert.equal(job.limit, undefined);
    assert.deepEqual(job.charge, { pool: 'pro', requests: 1, tokens: firstTokens + 420, cost: 0, reasoningTokens: 664 });
    const { proUsage } = (await api('me', { token })).body;
    assert.equal(proUsage.r, 17);
    assert.equal(proUsage.t, 31_516 + firstTokens + 420);
  } finally {
    requestyCompletion = undefined;
    delete process.env.REQUESTY_API_KEY;
  }
});

await test('Weekly paid pools enforce the same daily budgets as monthly subscriptions', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const store = db();
  const address = 'weekly-budget@example.test';
  const session = await createSession(store, address);
  await store.setJSON(`u:${address}`, { plan: 1, per: 'w', until: Date.now() + 864e5 });

  for (const [pool, model, nanos, budget] of [
    ['plus', 'gpt-6-luna', 45_000_000, '$0.04'],
    ['other', 'mistral-nemo', 25_000_000, '$0.02'],
  ]) {
    const { current } = dailyUsageKeys(address, pool);
    await store.setJSON(current, { r: 1, t: 1000, nanos, m: {}, pending: {} });
    const prevCalls = coarenaRequests.length + providerCalls;
    const response = await api('chat', { token: session, body: { model, messages: [{ role: 'user', content: 'Test' }] } });
    assert.equal(response.status, 200);
    await background.at(-1);
    const { body: job } = await api('job?id=' + response.body.jobId, { token: session });
    assert.equal(job.status, 'error');
    assert.equal(job.error, `Дневного бюджета (${budget}) не хватит на запрос и ответ`);
    assert.equal(coarenaRequests.length + providerCalls, prevCalls);
    assert.equal((await store.get(current, { type: 'json' })).nanos, nanos);
  }
});

await test('Browser checks require authentication, restrict actions and reserve starts atomically', async () => {
  const html = '<!doctype html><button>Начать</button>';
  const valid = { html, steps: [{ type: 'click', value: 'Начать' }, { type: 'press', value: 'ArrowRight' }] };
  assert.deepEqual(browserCheckInput(valid), valid);
  assert.equal(browserCheckInput({ html: 'https://example.com' }), null);
  assert.equal(browserCheckInput({ html: html + 'А'.repeat(90_000) }), null);
  assert.equal(browserCheckInput({ html, steps: [{ type: 'navigate', value: 'https://example.com' }] }), null);
  assert.equal(browserCheckInput({ html, steps: [{ type: 'press', value: 'Control+L' }] }), null);
  assert.deepEqual(browserCheckInput({ html, steps: [{ type: 'press', value: 'KeyK' }, { type: 'press', value: 'Digit1' }] }).steps,
    [{ type: 'press', value: 'k' }, { type: 'press', value: '1' }]);
  const project = { ...valid, entry: 'game/index.html', assets: [{ name: 'game/js/start.js', content: 'const start = true;' }] };
  assert.deepEqual(browserCheckInput(project), project);
  assert.equal(browserCheckInput({ ...project, entry: '../index.html' }), null);
  assert.equal(browserCheckInput({ ...project, assets: [{ name: 'game/index.html', content: html }] }), null);
  assert.equal(browserCheckInput({ ...project, assets: [{ name: 'game/a.js', content: 'a'.repeat(160_000) }] }), null);
  assert.equal((await api('browser-check', { body: valid })).status, 401);
  assert.equal((await api('browser-check', { token, body: { html: 'invalid' } })).status, 400);
  const store = db();
  const results = await Promise.all([
    reserveBrowserCheck(store, 'browser-check@example.test', 5),
    reserveBrowserCheck(store, 'browser-check@example.test', 5),
  ]);
  assert.equal(results.filter(result => result === undefined).length, 1);
  assert.ok(results.some(result => result?.startsWith('Следующая проверка')));
  assert.equal(await reserveBrowserCheck(store, 'separate-browser-check@example.test', 5), undefined);

  const date = new Date().toISOString();
  const key = `browser-checks:${date.slice(0, 7)}`;
  const usage = await store.get(key, { type: 'json' });
  const account = createHash('sha256').update(email).digest('hex');
  await store.setJSON(key, { ...usage, count: usage.count + 5, accounts: { ...usage.accounts, [account]: { count: 5, at: 0 } } });
  const limit = await api('browser-check', { token, body: valid });
  assert.equal(limit.status, 429);
  assert.match(limit.body.error, /5\/5/);
  assert.deepEqual((await api('me', { token })).body.browserChecks, { used: 5, limit: 5 });
  assert.equal(await reserveBrowserCheck(store, email, 10), undefined);
  assert.deepEqual(await browserCheckUsage(store, email, 10), { used: 6, limit: 10 });
});

await test('A request to create a game invites a browser scenario without requiring a test command', async () => {
  const { body } = await api('chat', { token, body: { model: 'qwen3.7-flash', messages: [{
    role: 'user', content: 'Сделай небольшой платформер',
  }] } });
  await background.at(-1);
  const { body: generated } = await api('job?id=' + body.jobId, { token });
  assert.equal(generated.status, 'done');
  assert.match(providerPayload.messages.at(-1).content, /Keep gameplay dominant/);
  assert.match(providerPayload.messages.at(-1).content, /fenced kiony-test JSON array/);
});

await test('Gemini 3.8 Flash reviews projects through Google in one Plus turn', async t => {
  const key = process.env.GEMINI_API_KEY;
  t.after(() => {
    if (key === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = key;
  });
  process.env.GEMINI_API_KEY = 'gemini-fixture';
  const before = coarenaRequests.length;
  const flash = (await api('me', { token })).body.models.find(m => m.id === 'gemini-3-8-flash');
  assert.deepEqual(flash.reasoningLevels, ['low', 'medium', 'high']);
  assert.ok(flash.plus && flash.cap && flash.vision);
  const content = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lL8AAAAASUVORK5CYII=';
  const request = await api('chat', { token, body: { model: 'gemini-3-8-flash', messages: [{ role: 'user', content: 'Проверь игру' }],
    attachment: { type: 'image', name: 'browser-review.png', content }, checkRequested: false,
    browserReview: { project: { html: '<html><button>Start</button></html>', entry: 'index.html', assets: [{ name: 'game.js', content: 'broken();' }] },
      report: '{"errors":["broken is not defined"]}' },
  } });
  await background.at(-1);
  const { body: checked } = await api('job?id=' + request.body.jobId, { token });
  assert.equal(checked.status, 'done');
  assert.equal(checked.charge.pool, 'plus');
  assert.equal(checked.charge.requests, 1);
  assert.equal(checked.charge.cost, 0);
  assert.equal(coarenaRequests.length, before);
  const last = geminiRequests.at(-1);
  assert.equal(last.model, 'gemini-3.8-flash');
  assert.equal(last.request.reasoning_effort, 'low');
  assert.equal(checked.charge.tokens, 51);
  const parts = last.request.messages.at(-1).content;
  assert.match(parts[0].text, /overlapping controls/);
  assert.doesNotMatch(parts[0].text, /infer audience/);
  assert.match(parts[0].text, /broken is not defined/);
  assert.match(parts[0].text, /game\.js/);
  assert.deepEqual(parts[1], { type: 'image_url', image_url: { url: content } });
});

await test('Coarena vision models accept the same inline image path and use the Plus quota', async () => {
  const content = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKUlEQVR4nO3NMQ0AAAgDsElB6qSjgoOkSf9m2lMRCAQCgUAgEAgEX4IFJViAPf9cmWUAAAAASUVORK5CYII=';
  const attachment = { type: 'image', name: 'square.png', content };
  const messages = [{ role: 'user', content: 'Какой цвет на картинке?' }];
  const requestCount = coarenaRequests.length;
  const { models } = (await api('me', { token })).body;
  assert.deepEqual(models.filter(model => model.plus && model.vision && model.cap).map(model => model.id),
    ['gpt-6-luna']);

  for (const model of ['gpt-6-luna']) {
    const response = await api('chat', { token, body: { model, messages, attachment } });
    assert.equal(response.status, 200);
    await background.at(-1);
    const job = (await api('job?id=' + response.body.jobId, { token })).body;
    assert.equal(job.status, 'done');
    assert.equal(job.charge.pool, 'plus');
    assert.equal(job.charge.tokens, 362);
    const upstream = coarenaRequests.at(-1);
    assert.equal(upstream.model, model);
    assert.deepEqual(upstream.messages.at(-1).content, [
      { type: 'text', text: messages[0].content },
      { type: 'image_url', image_url: { url: content } },
    ]);
  }

  const rejected = await api('chat', { token, body: { model: 'ergo-1-0', messages, attachment } });
  await background.at(-1);
  const error = (await api('job?id=' + rejected.body.jobId, { token })).body;
  assert.equal(error.status, 'error');
  assert.match(error.error, /не принимает картинки/);
  assert.equal(coarenaRequests.length, requestCount + 1);
});

await test('A long paid Plus request preserves the continuation budget on Free', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const session = await createSession(db(), 'plus-budget@example.test');
  const profile = async () => (await api('me', { token: session })).body;
  const model = 'ergo-1-0';
  const messages = [{ role: 'user', content: 'Напиши небольшую игру на HTML.' }];
  const ask = async turns => {
    const response = await api('chat', { token: session, body: { model, messages: turns } });
    assert.equal(response.status, 200);
    await background.at(-1);
    return (await api('job?id=' + response.body.jobId, { token: session })).body;
  };
  const initial = await profile();
  assert.equal(initial.plusLimits.bud, 0.018);
  assert.equal(initial.plusLimits.requestBudgetPercent, 70);

  paidLengthLimited = true;
  try {
    const first = await ask(messages);
    assert.equal(first.status, 'done');
    assert.equal(first.limit, 'request-budget');
    assert.equal(first.charge.reasoningTokens, 512);
    assert.equal(first.generationCap, coarenaRequests.at(-1).max_tokens);
    assert.ok(first.charge.cost > 0.01 && first.charge.cost <= 0.0126);

    const second = await ask([...messages, { role: 'assistant', content: first.reply },
      { role: 'user', content: 'Продолжи', continuation: true }]);
    assert.equal(second.status, 'done');
    assert.equal(second.limit, 'budget');
    assert.ok(second.generationCap > 1000 && second.generationCap < first.generationCap);
    const usage = (await profile()).plusUsage;
    assert.equal(usage.r, 2);
    assert.equal(usage.t, first.charge.tokens + second.charge.tokens);
    assert.ok(usage.c <= initial.plusLimits.bud);
  } finally {
    paidLengthLimited = false;
  }
});

await test('Selectable reasoning sends each provider its supported parameter and preserves Claude streaming, images and usage', async () => {
  const store = db();
  const { createSession } = await import('../lib/sessions.mjs');
  const address = 'reasoning-audit@example.test';
  const session = await createSession(store, address);
  await store.setJSON('u:' + address, { plan: 3, per: 'm', until: Date.now() + 86400000 });
  const ask = async (model, reasoning, attachment) => {
    const response = await api('chat', { token: session, body: {
      model, reasoning, attachment, messages: [{ role: 'user', content: 'Проверка' }],
    } });
    assert.equal(response.status, 200);
    await background.at(-1);
    const { body: job } = await api('job?id=' + response.body.jobId, { token: session });
    assert.equal(job.status, 'done', job.error);
    return job;
  };
  process.env.COMETAPI_KEY = 'test-comet';
  process.env.MODELSCOPE_API_KEY = 'test-modelscope';
  try {
    const { body: profile } = await api('me', { token: session });
    const levels = id => profile.models.find(model => model.id === id).reasoningLevels;
    assert.deepEqual(levels('gpt-6-luna'), ['none', 'low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(levels('gemma-4-31b-it'), ['high']);
    assert.equal(levels('ergo-1-0'), undefined);
    assert.equal(levels('mistral-nemo'), undefined);
    assert.equal(levels('mimo-v2.6-flash'), undefined);
    await ask('gpt-6-luna', 'none');
    assert.equal(coarenaRequests.at(-1).reasoning_effort, 'none');
    assert.equal(coarenaRequests.at(-1).max_tokens, profile.plusLimits.maxTok);
    await ask('glm-5.2', 'high');
    assert.equal(modelScopeRequests.at(-1).body.reasoning_effort, 'high');
    await ask('flint-v1.1', 'high');
    assert.deepEqual(providerPayload.reasoning, { effort: 'high' });
    await ask('gpt-6-2-sol', 'xhigh');
    assert.equal(cometRequests.at(-1).body.reasoning_effort, 'xhigh');
    assert.ok(cometRequests.at(-1).body.max_completion_tokens > 0);
    assert.equal(cometRequests.at(-1).body.max_tokens, undefined);
    await ask('mimo-v2.6-flash', 'off');
    assert.equal(cometRequests.at(-1).body.thinking, undefined);

    const attachment = { type: 'image', name: 'square.png',
      content: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKUlEQVR4nO3NMQ0AAAgDsElB6qSjgoOkSf9m2lMRCAQCgUAgEAgEX4IFJViAPf9cmWUAAAAASUVORK5CYII=' };
    const job = await ask('claude-haiku-5-5', 'high', attachment);
    const claude = cometRequests.at(-1);
    assert.equal(claude.path, '/v1/messages');
    assert.deepEqual(claude.body.thinking, { type: 'adaptive', display: 'summarized' });
    assert.deepEqual(claude.body.output_config, { effort: 'high' });
    assert.deepEqual(claude.body.messages.at(-1).content[1], { type: 'image', source: {
      type: 'base64', media_type: 'image/png', data: attachment.content.split(',')[1],
    } });
    assert.equal(job.reasoningText, 'Краткое рассуждение.');
    assert.equal(job.reply, 'Готовый ответ');
    assert.deepEqual(job.charge, { pool: 'other', requests: 1, tokens: 56, cost: 0.00000832 });

    const plain = await ask('claude-haiku-5-5', 'off');
    assert.deepEqual(cometRequests.at(-1).body.thinking, { type: 'disabled' });
    assert.equal(plain.reply, 'Прямой ответ');
    assert.ok(!plain.reasoningText);
    await ask('claude-haiku-5-5', 'auto');
    assert.equal(cometRequests.at(-1).path, '/v1/chat/completions');
  } finally {
    delete process.env.COMETAPI_KEY;
    delete process.env.MODELSCOPE_API_KEY;
  }
});

await test('Chat progresses pending to done and settles the Free pool with the reported token count', async () => {
  const start = background.length;
  let release;
  providerWait = new Promise(resolve => { release = resolve; });
  const requested = await api('chat', { token, body: { model: 'flint-v1.1', messages: [{ role: 'user', content: 'Тест запроса' }], reasoning: 'medium' } });
  assert.equal(requested.status, 200);
  const path = 'job?id=' + requested.body.jobId;
  assert.equal((await api(path, { token })).body.status, 'pending');
  release();
  await Promise.all(background.slice(start));
  providerWait = undefined;
  assert.deepEqual((await api(path, { token })).body, { status: 'done', reply: 'Готово', reasoningText: 'Проверка', charge: { pool: 'free', requests: 1, tokens: 30, cost: 0 } });
  assert.equal(providerPayload.model, 'recursive/flint-v1.1');
  assert.deepEqual(providerPayload.reasoning, { effort: 'medium' });
  assert.deepEqual((await api('me', { token })).body.freeUsage, { r: 1, t: 30 });
  assert.ok(writes.some(key => key.startsWith('quota-free:')));
});

await test('The provider rate-limit response without usage releases its reservation', async () => {
  providerMode = 'rate-limit';
  const start = background.length;
  const requested = await api('chat', { token, body: { model: 'flint-v1.1', messages: [{ role: 'user', content: 'Проверка отказа' }] } });
  await Promise.all(background.slice(start));
  const job = (await api('job?id=' + requested.body.jobId, { token })).body;
  assert.equal(job.status, 'error');
  assert.match(job.error, /Слишком много запросов/);
  assert.deepEqual(job.charge, { pool: 'free', requests: 0, tokens: 0, cost: 0 });
  assert.deepEqual((await api('me', { token })).body.freeUsage, { r: 1, t: 30 });
});

const message = { model: 'flint-v1.1', messages: [{ role: 'user', content: 'Проверка отмены' }] };
const jobPath = (id, cancel = false) => `job${cancel ? '/cancel' : ''}?id=${id}`;
async function startChat() {
  const requested = await api('chat', { token, body: message });
  assert.equal(requested.status, 200);
  return { id: requested.body.jobId, work: background.at(-1) };
}

await test('Cancel before model dispatch avoids the provider call and releases quota', async () => {
  providerMode = 'reply';
  const before = providerCalls;
  let unlock;
  const catalogIsRunning = new Promise(resolve => { catalogStarted = resolve; });
  catalogWait = new Promise(resolve => { unlock = resolve; });
  const { id, work } = await startChat();
  try {
    await catalogIsRunning;
    assert.equal((await api(jobPath(id, true), { token, body: {} })).body.cancelRequested, true);
  } finally {
    unlock();
    catalogStarted = catalogWait = undefined;
  }
  await work;
  assert.deepEqual((await api(jobPath(id), { token })).body, { status: 'cancelled', charge: { pool: 'free', requests: 0, tokens: 0, cost: 0 } });
  assert.equal(providerCalls, before);
  assert.deepEqual((await api('me', { token })).body.freeUsage, { r: 1, t: 30 });
});

await test('Cancel after dispatch aborts the fetch and reports the reserved charge', { timeout: 6000 }, async () => {
  providerMode = 'abortable';
  const providerIsRunning = new Promise(resolve => { providerStarted = resolve; });
  const { id, work } = await startChat();
  await providerIsRunning;
  providerStarted = undefined;
  await db().setJSON(`s:${otherToken}`, { email: otherEmail, expiresAt: Date.now() + 864e5 });
  assert.equal((await api(jobPath(id, true), { token: otherToken, body: {} })).status, 404);
  assert.equal((await api(jobPath(id, true), { token, body: {} })).body.cancelRequested, true);
  await work;
  const job = (await api(jobPath(id), { token })).body;
  assert.equal(job.status, 'cancelled');
  assert.equal(job.charge.reserved, true);
  assert.equal(job.charge.requests, 1);
  assert.ok(job.charge.tokens > 0);
  assert.deepEqual((await api(jobPath(id, true), { token, body: {} })).body, job);
});

await test('A provider timeout settles the hold once and attaches the reserved charge to the error', async () => {
  providerMode = 'timeout';
  const { id, work } = await startChat();
  await work;
  const job = (await api(jobPath(id), { token })).body;
  assert.equal(job.status, 'error');
  assert.match(job.error, /Провайдер прервал ожидание ответа/);
  assert.equal(job.charge.reserved, true);
  const store = db();
  const { current } = dailyUsageKeys(email, 'free');
  const before = await store.get(current, { type: 'json' });
  assert.equal(before.pending[id], undefined);
  const repeat = await settleQuota(store, current, id, { rejected: true });
  assert.equal(repeat.tokens, job.charge.tokens);
  assert.deepEqual(await store.get(current, { type: 'json' }), before);
});

await test('Code activation recovers a failed account write and repeat use preserves the original expiry', async () => {
  blockedProfile = `u:${email}`;
  const body = { code: 'retry' };
  try { assert.equal((await api('code', { token, body })).status, 503); }
  finally { blockedProfile = undefined; }
  assert.equal((await api('me', { token })).body.planName, 'Free');
  assert.equal((await api('code', { token: otherToken, body })).status, 409);
  const result = await api('code', { token, body });
  assert.equal(result.status, 200);
  assert.equal(result.body.plan, 'Pro');
  assert.deepEqual(await api('code', { token, body }), { ...result, body: { ...result.body, replayed: true } });
  assert.equal((await api('me', { token })).body.planName, 'Pro');
});

await test('Only one account can claim a code when requests arrive together, and legacy claims stay spent', async () => {
  const store = db();
  await store.setJSON(`u:${otherEmail}`, { plan: 0, per: 'm', until: 0 });
  const body = { code: 'SHARED' };
  const results = await Promise.all([api('code', { token, body }), api('code', { token: otherToken, body })]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
  await store.set('code:LEGACY', email);
  assert.equal((await api('code', { token, body: { code: 'LEGACY' } })).status, 409);
  const newer = await api('code', { token, body: { code: 'NEWER' } });
  assert.equal(newer.body.plan, 'Ultra');
  assert.deepEqual(await api('code', { token, body: { code: 'RETRY' } }), { ...newer, body: { ...newer.body, replayed: true } });
});

await test('Cloud history saves automatically and is isolated by account, with conflict-safe updates and deletes', async () => {
  const first = { id: 1234, t: 100, title: 'Сохранённый чат', msgs: [
    { role: 'user', content: 'private' },
    { role: 'assistant', content: 'Ответ', charge: { pool: 'pro', requests: 1, tokens: 40, cost: 0 } },
  ] };
  assert.deepEqual((await api('history', { token })).body, { enabled: true, chats: [] });
  const saved = (await api('history', { token, body: { action: 'save', chat: first } })).body.chat;
  assert.ok(saved.revision);
  assert.deepEqual((await api('history', { token: otherToken })).body, { enabled: true, chats: [] });
  assert.deepEqual((await api('history', { token })).body.chats, [saved]);
  const change = { ...first, t: 110, title: 'Правка с другого устройства' };
  const update = { action: 'save', chat: change, revision: saved.revision };
  const revised = (await api('history', { token, body: update })).body.chat;
  assert.notEqual(revised.revision, saved.revision);
  assert.deepEqual((await api('history', { token, body: update })).body.chat, revised);
  assert.equal((await api('history', { token, body: { ...update, chat: { ...change, t: 120 } } })).body.conflict, true);
  assert.equal((await api('history', { token, body: { action: 'delete', id: first.id, revision: saved.revision } })).status, 409);
  assert.equal((await api('history', { token, body: { action: 'delete', id: first.id, revision: revised.revision } })).status, 200);
  assert.equal((await api('history', { token, body: update })).status, 409);
  assert.deepEqual((await api('history', { token })).body.chats, []);
});

await test('Chat pins use the current plan, preserve chat content, and enforce concurrent limits', async () => {
  const userKey = `u:${otherEmail}`;
  const store = db();
  const original = await store.get(userKey, { type: 'json' });
  const callHistory = body => api('history', { token: otherToken, body });
  const pin = (id, pinned) => callHistory({ action: 'pin', id, pinned });
  const archived = id => ({ id, t: id, title: `Чат ${id}`, msgs: [{ role: 'user', content: 'Сохранённое сообщение' }] });
  try {
    await store.setJSON(userKey, { ...original, plan: 0, until: 0 });
    const { body: me } = await api('me', { token: otherToken });
    assert.equal(me.pinnedChats, 1);
    assert.deepEqual(me.plans.map(plan => plan.pinnedChats), [1, 3, 8, 20]);
    await callHistory({ action: 'enable' });
    const first = (await callHistory({ action: 'save', chat: archived(1001) })).body.chat;
    await callHistory({ action: 'save', chat: archived(1002) });
    const [a, b] = await Promise.all([pin(1001, true), pin(1002, true)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const activeId = a.status === 200 ? 1001 : 1002;
    assert.equal((await pin(activeId, true)).status, 200);
    const unpinnedImport = (await callHistory({ action: 'save', chat: archived(1003), pinned: true })).body.chat;
    assert.equal(unpinnedImport.pinnedAt, undefined);
    assert.equal((await pin(activeId, false)).body.chat.pinnedAt, undefined);
    const pinnedFirst = (await pin(1001, true)).body.chat;
    assert.equal(pinnedFirst.revision, first.revision);
    const edited = (await callHistory({ action: 'save', chat: { ...archived(1001), title: 'Новое название' }, revision: first.revision })).body.chat;
    assert.equal(edited.pinnedAt, pinnedFirst.pinnedAt);
    assert.equal(edited.title, 'Новое название');

    await store.setJSON(userKey, { ...original, plan: 1, per: 'm', until: Date.now() + 864e5 });
    assert.equal((await pin(1002, true)).status, 200);
    assert.equal((await pin(1003, true)).status, 200);
    assert.equal((await callHistory()).body.chats.filter(chat => chat.pinnedAt).length, 3);
    await store.setJSON(userKey, { ...original, plan: 0, until: 0 });
    const { chats } = (await callHistory()).body;
    assert.equal(chats.filter(chat => chat.pinnedAt).length, 1);
    assert.equal(chats.length, 3);
    assert.equal((await pin(chats.find(chat => !chat.pinnedAt).id, true)).status, 409);
    const replacement = await callHistory({ action: 'save', chat: archived(1004) });
    assert.equal(replacement.status, 200);
    assert.equal(replacement.body.chats.length, 3);
    const retained = chats.find(chat => chat.pinnedAt);
    assert.equal(replacement.body.chats[0].id, retained.id);
    assert.ok(replacement.body.chats.some(chat => chat.id === 1004));
    assert.ok(!replacement.body.chats.some(chat => chat.id === chats.at(-1).id));
  } finally {
    await store.setJSON(userKey, original);
  }
});

await test('Existing history migrates into the plan cap, and concurrent saves rotate only unpinned chats', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const store = db();
  const address = 'history-migration@example.test';
  const session = await createSession(store, address);
  const historyKey = `history:${address}`;
  const request = body => api('history', { token: session, body });
  const chat = (id, extra = {}) => ({ id, t: id, title: `Чат ${id}`, msgs: [{ role: 'user', content: `Сообщение ${id}` }], ...extra });
  await store.setJSON(historyKey, { chats: [
    chat(1, { pinnedAt: 100, revision: 'one' }),
    chat(2, { pinnedAt: 90, revision: 'two' }),
    ...[3, 4, 5, 6].map(id => chat(id, { revision: String(id) })),
  ] });
  const limited = await request();
  assert.deepEqual(limited.body.chats.map(item => item.id), [1, 6, 5]);
  assert.deepEqual((await store.get(historyKey, { type: 'json' })).chats, limited.body.chats);

  const migrated = await request({ action: 'sync', chats: [
    chat(7), chat(8), chat(9), chat(2, { revision: 'two', dirty: true }),
  ] });
  assert.deepEqual(migrated.body.chats.map(item => item.id), [1, 9, 8]);
  assert.deepEqual(await request({ action: 'sync', chats: [chat(7), chat(8), chat(9)] }), migrated);
  const concurrent = await Promise.all([10, 11].map(id => request({ action: 'save', chat: chat(id) })));
  assert.ok(concurrent.every(result => result.status === 200 && result.body.chats.length === 3));
  assert.deepEqual((await request()).body.chats.map(item => item.id), [1, 11, 10]);
  assert.deepEqual((await store.get(historyKey, { type: 'json' })).chats.map(item => item.id), [1, 11, 10]);

  for (const [plan, saved, pinned] of [[1, 15, 3], [2, 40, 8], [3, 100, 20]]) {
    await store.setJSON(`u:${address}`, { plan, per: 'm', until: Date.now() + 864e5 });
    const old = Array.from({ length: saved + 2 }, (_, index) => chat(index + 1, {
      revision: String(index),
      ...(index < pinned && { pinnedAt: index + 1 }),
    }));
    await store.setJSON(historyKey, { chats: old });
    const newest = await request({ action: 'save', chat: chat(saved + 3) });
    assert.equal(newest.status, 200);
    assert.equal(newest.body.chats.length, saved);
    assert.equal(newest.body.chats.filter(item => item.pinnedAt).length, pinned);
    assert.equal(newest.body.chats[pinned].id, saved + 3);
    assert.deepEqual((await store.get(historyKey, { type: 'json' })).chats, newest.body.chats);
  }
});

const event = value => Buffer.from(`data: ${typeof value === 'string' ? value : JSON.stringify(value)}\r\n\r\n`);
const chunk = delta => ({ model: 'recursive/flint-v1.1', choices: [{ index: 0, delta }] });

await test('Explicit reasoning channels and split tags stay out of the visible reply', async () => {
  const pieces = [
    { reasoning_content: 'Структурированная часть. ' },
    { content: ' <thi' }, { content: 'nk>Мысль</th' }, { content: 'ink>Текст. <think>Пример тега</think>' },
  ];
  const body = new ReadableStream({ start(controller) {
    for (const piece of pieces) controller.enqueue(event(chunk(piece)));
    controller.enqueue(event('[DONE]'));
    controller.close();
  } });
  const result = await readCompletionStream(body);
  assert.deepEqual(result.choices[0].message, {
    content: 'Текст. <think>Пример тега</think>', reasoning_content: 'Структурированная часть. Мысль',
  });
  assert.deepEqual(splitCompletionText({ content: '<reasoning>Черновик кода</reasoning>Ответ' }),
    { reply: 'Ответ', reasoningText: 'Черновик кода' });
  assert.deepEqual(splitCompletionText({ content: '<thinking>Ответ ещё не начался' }),
    { reply: '', reasoningText: 'Ответ ещё не начался' });
});

await test('Structured reasoning and the first reply bypass live update throttling', async () => {
  const updates = [];
  const body = new ReadableStream({ start(controller) {
    controller.enqueue(event({ choices: [], usage: { prompt_tokens: 8 } }));
    controller.enqueue(event(chunk({ reasoning_details: [
      { type: 'reasoning.encrypted', data: 'opaque' },
      { type: 'reasoning.summary', summary: 'Разбираю задачу. ' },
      { type: 'reasoning.text', text: 'Проверяю ход решения.' },
    ] })));
    controller.enqueue(event(chunk({ content: 'Готовый ответ', tool_calls: [{ function: { name: 'unexecuted' } }] })));
    controller.enqueue(event('[DONE]'));
    controller.close();
  } });
  const result = await readCompletionStream(body, progress => updates.push(progress));
  const reasoningText = 'Разбираю задачу. Проверяю ход решения.';
  assert.deepEqual(updates.slice(1), [{ reasoningText, reply: '' }, { reasoningText, reply: 'Готовый ответ' }]);
  assert.deepEqual(result.choices[0].message, { content: 'Готовый ответ', reasoning_content: reasoningText });
  assert.deepEqual(splitCompletionText({
    reasoning_content: 'Одна запись.',
    reasoning_details: [{ type: 'reasoning.text', text: 'Одна запись.' }],
    content: 'Результат.',
  }), { reply: 'Результат.', reasoningText: 'Одна запись.' });
});

await test('Model reasoning and reply are exposed before job completion, then usage is settled once', { timeout: 6000 }, async () => {
  providerMode = 'streaming';
  const providerIsRunning = new Promise(resolve => { providerStarted = resolve; });
  const { id, work } = await startChat();
  await providerIsRunning;
  providerStarted = undefined;
  assert.deepEqual(providerPayload.stream_options, { include_usage: true });
  assert.equal(providerPayload.stream, true);
  const waitForUpdate = async predicate => {
    for (let step = 0; step < 40; step++) {
      const job = (await api(jobPath(id), { token })).body;
      if (predicate(job.progress)) return job;
      await delay(20);
    }
    assert.fail('The expected stream update was not published');
  };
  try {
    const reasoning = event(chunk({ reasoning_content: 'Сначала разберу задачу' }));
    const cut = reasoning.indexOf(Buffer.from('С')) + 1;
    stream.enqueue(reasoning.subarray(0, cut));
    stream.enqueue(reasoning.subarray(cut));
    const first = await waitForUpdate(progress => progress?.reasoningText);
    assert.equal(first.status, 'pending');
    assert.deepEqual(first.progress, { reply: '', reasoningText: 'Сначала разберу задачу' });
    assert.equal((await api(jobPath(id), { token: otherToken })).status, 404);
    await delay(775);
    stream.enqueue(event(chunk({ content: 'Часть ответа' })));
    const pending = await waitForUpdate(progress => progress?.reply);
    assert.equal(pending.status, 'pending');
    assert.equal(pending.progress.reply, 'Часть ответа');
    stream.enqueue(event(chunk({ content: '. Готово!' })));
    stream.enqueue(event({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
    stream.enqueue(event({ choices: [], usage: { prompt_tokens: 35, completion_tokens: 12, total_tokens: 47 } }));
    stream.enqueue(event('[DONE]'));
  } finally { stream.close(); }
  await work;
  const done = (await api(jobPath(id), { token })).body;
  assert.deepEqual(done, { status: 'done', reply: 'Часть ответа. Готово!', reasoningText: 'Сначала разберу задачу',
    charge: { pool: 'free', requests: 1, tokens: 47, cost: 0 } });
});

await test('A live paid quota replaces the reservation with progress and reconciles to provider usage', { timeout: 6000 }, async () => {
  providerMode = 'streaming';
  const baseline = (await api('me', { token })).body.usage;
  const providerIsRunning = new Promise(resolve => { providerStarted = resolve; });
  const request = await api('chat', { token, body: { ...message, model: 'mistral-nemo' } });
  const work = background.at(-1);
  await providerIsRunning;
  providerStarted = undefined;
  const path = jobPath(request.body.jobId) + '&usage=1';
  const read = async () => (await api(path, { token })).body;
  const waitForUsage = async predicate => {
    for (let step = 0; step < 40; step++) {
      const job = await read();
      if (predicate(job)) return job.usage;
      await delay(20);
    }
    assert.fail('The expected usage update was not published');
  };
  const first = (await read()).usage;
  try {
    assert.equal(first.pool, 'other');
    assert.equal(first.r, baseline.r + 1);
    assert.equal(first.estimated, true);
    stream.enqueue(event(chunk({ reasoning_content: 'Сначала разберу задачу. '.repeat(8) })));
    const reasoning = await waitForUsage(job => job.progress?.reasoningText);
    assert.ok(reasoning.t > first.t && reasoning.c > first.c);
    const { usage: reserved } = (await api('me', { token })).body;
    assert.ok(reserved.t > reasoning.t && reserved.c > reasoning.c);
    await delay(775);
    stream.enqueue(event({ choices: [], usage: { prompt_tokens: 8, completion_tokens: 3, total_tokens: 11 } }));
    const reported = await waitForUsage(job => job.usage?.estimated === false);
    assert.equal(reported.t, baseline.t + 11);
    assert.equal(reported.c, (Math.round(baseline.c * 1e9) + 322) / 1e9);
    stream.enqueue(event(chunk({ content: 'Готово.' })));
    stream.enqueue(event({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
    stream.enqueue(event({ choices: [], usage: { prompt_tokens: 35, completion_tokens: 12, total_tokens: 47 } }));
    stream.enqueue(event('[DONE]'));
  } finally {
    stream.close();
    await work;
  }
  const done = await read();
  assert.equal(done.status, 'done');
  assert.equal(done.charge.cost, 0.000001375);
  assert.deepEqual(done.usage, { pool: 'other', r: baseline.r + 1, t: baseline.t + 47,
    c: (Math.round(baseline.c * 1e9) + 1375) / 1e9, estimated: false });
});

await test('A timeout after streaming preserves reasoning and any reply already received', { timeout: 6000 }, async () => {
  providerMode = 'streaming';
  for (const reply of ['', 'Незавершённый ответ']) {
    const providerIsRunning = new Promise(resolve => { providerStarted = resolve; });
    const { id, work } = await startChat();
    await providerIsRunning;
    providerStarted = undefined;
    const path = jobPath(id);
    stream.enqueue(event(chunk({ reasoning_content: 'Рассуждение', content: reply })));
    try {
      for (let step = 0; step < 40; step++) {
        if ((await api(path, { token })).body.progress?.reasoningText) break;
        await delay(20);
      }
      assert.equal((await api(path, { token })).body.progress?.reasoningText, 'Рассуждение');
    } finally {
      stream.error(new DOMException('fixture timeout', 'TimeoutError'));
      await work;
    }
    const { body: job } = await api(path + '&usage=1', { token });
    assert.equal(job.status, 'error');
    assert.match(job.error, /Провайдер прервал ожидание ответа/);
    assert.equal(job.reasoningText, 'Рассуждение');
    assert.equal(job.reply, reply || undefined);
    assert.equal(job.limit, reply ? 'interrupted' : undefined);
    assert.equal(job.charge.reserved, true);
    assert.equal(job.usage.estimated, false);
  }
});

await test('Cancellation closes an active SSE body and leaves a terminal job with its charge', { timeout: 6000 }, async () => {
  providerMode = 'streaming';
  const providerIsRunning = new Promise(resolve => { providerStarted = resolve; });
  const { id, work } = await startChat();
  await providerIsRunning;
  providerStarted = undefined;
  stream.enqueue(event(chunk({ reasoning_content: 'Thinking' })));
  assert.equal((await api(jobPath(id, true), { token, body: {} })).body.cancelRequested, true);
  await work;
  const cancelled = (await api(jobPath(id), { token })).body;
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.progress, undefined);
  assert.equal(cancelled.charge.reserved, true);
});

await test('An explicit rejection of streaming falls back to JSON using one reservation', async () => {
  providerMode = 'no-stream';
  const before = providerCalls;
  const { id, work } = await startChat();
  await work;
  assert.equal(providerCalls - before, 2);
  assert.equal(providerPayload.stream, undefined);
  assert.deepEqual((await api(jobPath(id), { token })).body, { status: 'done', reply: 'Готово', reasoningText: 'Проверка',
    charge: { pool: 'free', requests: 1, tokens: 30, cost: 0 } });
});

await test('A truncated SSE response is not mistaken for a completed reply', async () => {
  const body = new ReadableStream({ start(controller) {
    controller.enqueue(event(chunk({ content: 'Partial reply' })));
    controller.close();
  } });
  const completion = await readCompletionStream(body);
  assert.equal(completion.choices[0].message.content, 'Partial reply');
  assert.ok(completion.error);
});

await test('Expired sessions are refused and logout revokes new and legacy tokens at the server', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-06T10:00:00Z') });
  const store = db();
  const expired = 'b'.repeat(48);
  await store.setJSON(`s:${expired}`, { email, expiresAt: Date.now() - 1000 });
  assert.equal((await api('me', { token: expired })).status, 401);
  await store.set(`s:${otherToken}`, otherEmail);
  assert.equal((await api('me', { token: otherToken })).status, 200);
  assert.equal((await api('logout', { token: otherToken, body: {} })).status, 200);
  assert.equal((await api('me', { token: otherToken })).status, 401);
  assert.equal((await api('logout', { token, body: {} })).status, 200);
  assert.equal((await api('me', { token })).status, 401);
});

await test('Visual guidance is scoped to design requests', async () => {
  const { designHint } = await import('../lib/design.mjs');
  assert.match(designHint('Создай сайт кофейни'), /visual motif/);
  assert.match(designHint('Improve the layout', true), /touch usability/);
  assert.match(designHint('Сделай игру про космос'), /HUD/);
  assert.equal(designHint('Напиши скрипт Python'), '');
  assert.equal(designHint('Почему сайт не отвечает?'), '');
  assert.equal(designHint('Исправь ошибку авторизации', true), '');
});

await test('ModelScope direct routes and temporary text failover preserve pools and strip provider fields', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const session = await createSession(db(), 'backup-fixture@example.test');
  const previous = providerMode;
  try {
    process.env.MODELSCOPE_API_KEY = 'scope-test';
    process.env.KADO_API_KEY = 'kado_live_fixture';
    kadoRateLimited = true;
    providerMode = 'busy';
    for (const [model, pool, upstream] of [
      ['deepseek-v4-pro-0813', 'pro', 'deepseek-ai/DeepSeek-V4-Pro-0813'],
      ['qwen3.8-27b', 'plus', 'Qwen/Qwen3.8-27B'],
      ['kado', 'free', 'deepseek-ai/DeepSeek-V4.1-Flash-1017'],
      ['qwen4-35b-a3b', 'other', 'Qwen/Qwen4-35B-A3B'],
    ]) {
      const { body: { jobId } } = await api('chat', { token: session, body: {
        model, messages: [{ role: 'user', content: 'Привет' }],
      } });
      await background.at(-1);
      const job = (await api('job?id=' + jobId, { token: session })).body;
      assert.equal(job.reply, 'Готовый ответ', JSON.stringify(job));
      assert.deepEqual(job.charge, { pool, requests: 1, tokens: 52, cost: 0 });
      assert.equal(modelScopeRequests.at(-1).body.model, upstream);
      assert.equal(modelScopeRequests.at(-1).body.safety_identifier, undefined);
    }
  } finally {
    providerMode = previous;
    kadoRateLimited = false;
    delete process.env.MODELSCOPE_API_KEY;
    delete process.env.KADO_API_KEY;
  }
});

await test('Extra codes preserve existing codes and use 7 or 30 days', async () => {
  const { redeemCode } = await import('../lib/redemption.mjs');
  const store = db();
  for (const [code, plan, days] of [['A1','Starter',7],['A2','Pro',30],['A3','Ultra',7]]) {
    const user = code + '@example.test';
    await store.setJSON('u:' + user, { plan: 0 });
    const before = Date.now();
    const result = await redeemCode(store, user, code, '{"A1":"1:w"}', '{"A1":"3:m","A2":"2:m","A3":"3:w"}');
    assert.equal(result.plan, plan);
    assert.ok(result.until >= before + days * 864e5 && result.until <= Date.now() + days * 864e5);
  }
});

await test('Only the owner can list codes and both legacy and claimed entries disappear', async () => {
  assert.equal((await api('owner/codes', { body: {} })).status, 403);
  assert.equal((await api('owner/codes', { token, body: {} })).status, 403);
  const { availableCodes } = await import('../lib/redemption.mjs');
  const store = { list: async ({ prefix }) => ({ blobs: ['USED','OLD'].map(code => ({ key: prefix + code })) }) };
  assert.deepEqual(await availableCodes(store, '{"A":"1:w","OLD":"2:m"}','{"USED":"3:w","A":"2:m","B":"3:m"}'), [
    { code: 'A', plan: 'Starter', days: 7 }, { code: 'B', plan: 'Ultra', days: 30 },
  ]);
});

await test('Temporary Kimi K3 requires a key and zero rates before using the Pro pool', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const session = await createSession(db(), 'kimi@example.test');
  const previous = process.env.APINEX_API_KEY;
  const entry = async () => (await api('me', { token: session })).body.models.find(m => m.id === 'kimi-k3');
  try {
    delete process.env.APINEX_API_KEY;
    assert.equal((await entry()).cap, 0);
    process.env.APINEX_API_KEY = ' kimi-test ';
    const model = await entry();
    assert.ok(model.pro && model.cap > 0 && model.vision);
    assert.equal(model.temporary, true);
    assert.doesNotMatch(model.description, /Временная модель/);
    for (kimiPrice of [1, 0]) {
      const { body: { jobId } } = await api('chat', { token: session, body: {
        model: 'kimi-k3', messages: [{ role: 'user', content: 'Привет' }],
      } });
      await background.at(-1);
      const job = (await api('job?id=' + jobId, { token: session })).body;
      if (kimiPrice) {
        assert.equal(kimiCalls, 0);
        assert.match(job.error, /бесплатный доступ/);
      } else {
        assert.equal(job.reply, 'Готовый ответ', JSON.stringify(job));
        assert.deepEqual(job.charge, { pool: 'pro', requests: 1, tokens: 52, cost: 0 });
      }
    }
  } finally {
    if (previous === undefined) delete process.env.APINEX_API_KEY;
    else process.env.APINEX_API_KEY = previous;
  }
});

await test('Decision models use typed questions and only charge input usage', async () => {
  const { createSession } = await import('../lib/sessions.mjs');
  const session = await createSession(db(), 'decision@example.test');
  for (const model of ['subq-snap-1.3', 'raven-1']) {
    const { body: { jobId } } = await api('chat', { token: session, body: {
      model, messages: [{ role: 'user', content: 'Есть ошибка?\ntest' }],
    } });
    await background.at(-1);
    const job = (await api('job?id=' + jobId, { token: session })).body;
    assert.equal(job.status, 'done', JSON.stringify(job));
    assert.match(job.reply, /Да.*87/);
    assert.deepEqual(job.charge, {pool:'free', requests:1, tokens:30, cost:0});
  }
});

await test('Flash first-response timeout returns the initial Plus reservation', async t => {
  const { createSession } = await import('../lib/sessions.mjs');
  const session = await createSession(db(), 'flash-timeout@example.test');
  const key = process.env.GEMINI_API_KEY;
  const previousMode = providerMode;
  t.after(() => {
    providerMode = previousMode;
    if (key === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = key;
  });
  process.env.GEMINI_API_KEY = 'gemini-fixture';
  providerMode = 'timeout';
  const { body: { jobId } } = await api('chat', { token: session, body: {
    model: 'gemini-3-8-flash', messages: [{ role: 'user', content: 'Привет' }],
  } });
  await background.at(-1);
  const job = (await api('job?id=' + jobId, { token: session })).body;
  assert.equal(job.status, 'error');
  assert.match(job.error, /не ответила вовремя/);
  assert.deepEqual(job.charge, { pool: 'plus', requests: 0, tokens: 0, cost: 0 });
  assert.deepEqual((await api('me', { token: session })).body.plusUsage, { r: 0, t: 0, c: 0 });
});
