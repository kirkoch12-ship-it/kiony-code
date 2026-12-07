import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const root = '/tmp/kiony-browser-check';
const policy = { allow: ['registry.npmjs.org'] };
const sandboxTimeout = 60_000;
const monthlyChecks = 240;
export const browserCheckCooldownMs = 20_000;
const packages = ['@sparticuz/chromium@158.0.0', 'playwright-core@1.65.2', 'three@0.184.0', 'cannon-es@0.20.0', 'jpeg-js@0.4.4'];
const keys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space', 'Enter', 'Escape', 'Tab']);
const browserKey = key => key.replace(/^Key([a-z])$/i, (_, letter) => letter.toLowerCase()).replace(/^Digit(\d)$/, '$1');
const imageKinds = new Set(['desktop', 'mobile', 'after']);
const strongJSON = { type: 'json', consistency: 'strong' };
const filePath = /^(?:[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\/)*[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\.[a-z0-9]{1,12}$/iu;
const validPath = name => typeof name === 'string' && name.length <= 180 && filePath.test(name);

export function browserCheckInput(body) {
  const { html, steps = [], entry, assets } = body ?? {};
  if (typeof html !== 'string' || !/<[a-z!][^>]*>/i.test(html) || Buffer.byteLength(html) > 160_000 ||
      !Array.isArray(steps) || steps.length > 6) return null;
  const normalized = [];
  for (const step of steps) {
    const { type, value } = step ?? {};
    if (!['click', 'press', 'expectText'].includes(type) || typeof value !== 'string' || !value.trim() ||
        value.length > 100) return null;
    const key = type === 'press' ? browserKey(value.trim()) : value.trim();
    if (type === 'press' && !keys.has(key) && !/^[a-z0-9]$/i.test(key)) return null;
    normalized.push({ type, value: key });
  }
  if (entry !== undefined && (!validPath(entry) || !/\.html?$/i.test(entry))) return null;
  if (assets !== undefined) {
    if (!Array.isArray(assets) || assets.length > 11) return null;
    const unique = new Set([entry ?? 'index.html']);
    let bytes = Buffer.byteLength(html);
    for (const asset of assets) {
      if (!asset || !validPath(asset.name) || typeof asset.content !== 'string' || unique.has(asset.name)) return null;
      unique.add(asset.name);
      bytes += Buffer.byteLength(asset.content);
      if (bytes > 160_000) return null;
    }
  }
  return { html, steps: normalized, ...(entry && { entry }), ...(assets?.length && { assets }) };
}

function checkPeriod(email, now) {
  const iso = new Date(now).toISOString();
  return { day: iso.slice(0, 10), key: `browser-checks:${iso.slice(0, 7)}`,
    account: createHash('sha256').update(email).digest('hex') };
}

export async function browserCheckUsage(store, email, limit) {
  const { day, key, account } = checkPeriod(email, Date.now());
  const data = await store.get(key, strongJSON);
  return { used: data?.day === day ? data.accounts[account]?.count ?? 0 : 0, limit };
}

export async function reserveBrowserCheck(store, email, dailyLimit) {
  const now = Date.now();
  const { day, key, account } = checkPeriod(email, now);
  for (let attempt = 0; attempt < 8; attempt++) {
    const entry = await store.getWithMetadata(key, strongJSON);
    if (entry && !entry.etag) break;
    const data = entry?.data ?? { count: 0, day, accounts: {} };
    const accounts = data.day === day ? data.accounts : {};
    const previous = accounts[account];
    if (previous?.count >= dailyLimit) return `Дневная квота проверок исчерпана (${previous.count}/${dailyLimit}). Она обновится в 00:00 UTC.`;
    if (data.count >= monthlyChecks) return 'Месячный лимит браузерных проверок Kiony Code исчерпан.';
    if (previous && now - previous.at < browserCheckCooldownMs) return 'Следующая проверка доступна через несколько секунд.';
    const next = { count: data.count + 1, day, accounts: { ...accounts,
      [account]: { count: (previous?.count ?? 0) + 1, at: now },
    }, revision: randomUUID() };
    const condition = entry ? { onlyIfMatch: entry.etag } : { onlyIfNew: true };
    if ((await store.setJSON(key, next, condition)).modified) return;
    await delay(20 + attempt * 15);
  }
  throw new Error('Не удалось обновить счётчик браузерных проверок.');
}

function safeReport(report) {
  if (!Array.isArray(report?.views) || !Array.isArray(report.errors) || !Array.isArray(report.screenshots)
      || !Array.isArray(report.actions)) throw new Error('Invalid browser report');
  return {
    views: report.views.filter(view => imageKinds.has(view?.kind) && view.kind !== 'after').slice(0, 2).map(view => ({
      kind: view.kind, loaded: view.loaded === true, content: view.content === true, overflow: view.overflow === true,
    })),
    errors: report.errors.filter(error => typeof error === 'string').slice(0, 8).map(error => error.slice(0, 220)),
    darkFrames: Array.isArray(report.darkFrames) ? report.darkFrames.filter(kind => imageKinds.has(kind)).slice(0, 3) : [],
    blocked: Number.isSafeInteger(report.blocked) && report.blocked > 0 ? Math.min(report.blocked, 100) : 0,
    blockedResources: Array.isArray(report.blockedResources) ? report.blockedResources.filter(value => typeof value === 'string')
      .slice(0, 5).map(value => value.slice(0, 180)) : [],
    actions: report.actions.filter(step => ['press', 'click', 'expectText'].includes(step?.type) && typeof step.value === 'string')
      .slice(0, 6).map(step => ({ type: step.type, value: step.value.slice(0, 100), passed: step.passed === true })),
    screenshots: report.screenshots.filter(image => imageKinds.has(image?.kind) && typeof image.data === 'string'
      && image.data.length <= 280_000 && /^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(image.data))
      .slice(0, 3).map(image => ({ kind: image.kind, data: image.data })),
  };
}

export async function runBrowserCheck(input) {
  const { Sandbox } = await import('@vercel/sandbox');
  const runner = await readFile(new URL('./browser-check-runner.mjs', import.meta.url));
  const sandbox = await Sandbox.create({
    image: 'vercel/sandbox/node:al-24', resources: { vcpus: 1 }, timeout: sandboxTimeout,
    persistent: false, networkPolicy: policy,
  });
  try {
    const directory = await sandbox.runCommand({ cmd: 'mkdir', cwd: '/tmp', args: ['-p', root] });
    if (directory.exitCode !== 0) throw new Error('Could not create browser workspace');
    const install = await sandbox.runCommand({ cmd: 'npm', cwd: root, args: [
      'install', '--no-save', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org', ...packages,
    ] });
    if (install.exitCode !== 0) throw new Error(`Browser installation exited with ${install.exitCode}`);
    // Install only fixed dependencies, then remove egress before sending any generated code.
    await sandbox.update({ networkPolicy: 'deny-all' });
    await sandbox.writeFiles([
      { path: `${root}/browser-check-runner.mjs`, content: runner },
      { path: `${root}/browser-input.json`, content: Buffer.from(JSON.stringify(input)) },
    ]);
    const run = await sandbox.runCommand({
      cmd: 'node', cwd: root, args: [`${root}/browser-check-runner.mjs`],
      // Load the headless Chromium package's bundled Amazon Linux libraries.
      env: { AWS_EXECUTION_ENV: 'AWS_Lambda_nodejs24.x' },
    });
    if (run.exitCode !== 0) throw new Error(`Browser check exited with ${run.exitCode}`);
    const stream = await sandbox.readFile({ path: `${root}/browser-result.json` });
    if (!stream) throw new Error('Missing browser report');
    let size = 0;
    const chunks = [];
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > 950_000) throw new Error('Browser report exceeds its size limit');
      chunks.push(chunk);
    }
    return safeReport(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } finally {
    await sandbox.stop().catch(error => console.warn('Kiony Code browser cleanup:', error.name));
  }
}
