import { readFile, writeFile } from 'node:fs/promises';
import chromiumBinary from '@sparticuz/chromium';
import { chromium } from 'playwright-core';
import jpeg from 'jpeg-js';

const { html, steps, entry, assets = [] } = JSON.parse(await readFile(new URL('./browser-input.json', import.meta.url), 'utf8'));
const origin = 'http://127.0.0.1:4173';
const fileURL = name => '/' + name.split('/').map(encodeURIComponent).join('/');
const entryPath = entry ? fileURL(entry) : '/';
const files = new Map(assets.map(({ name, content }) => [fileURL(name), content]));
files.set(entryPath, html);
if (!entry || entry === 'index.html') files.set('/', html);
const mediaTypes = { html: 'text/html', htm: 'text/html', css: 'text/css', js: 'application/javascript',
  mjs: 'application/javascript', json: 'application/json', svg: 'image/svg+xml', txt: 'text/plain' };
const sizes = { desktop: { width: 1024, height: 640 }, mobile: { width: 390, height: 720 } };
const allowedLibrary = /^https:\/\/(?:cdn\.jsdelivr\.net\/npm|unpkg\.com)\/three@0\.184\.0\/build\/(three\.(?:core|module)\.js)$/;
const physicsLibrary = /^https:\/\/(?:cdn\.jsdelivr\.net\/npm|unpkg\.com)\/cannon-es@0\.20\.0\/dist\/cannon-es\.js$/;
const errors = new Set();
const blocked = new Set();
const screenshots = [];
const darkFrames = [];
const actions = [];
const views = [];

function recordError(value) {
  if (errors.size < 8) errors.add(String(value).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 220));
}

async function takeScreenshot(page, kind) {
  const options = { type: 'jpeg', quality: 65, timeout: 3500 };
  try {
    let image = await page.screenshot(options);
    if (image.length > 210_000) image = await page.screenshot({ ...options, quality: 35 });
    if (image.length <= 210_000) {
      screenshots.push({ kind, data: image.toString('base64') });
      const { data } = jpeg.decode(image, { useTArray: true });
      let dark = 0, samples = 0;
      for (let i = 0; i < data.length; i += 4 * 29) {
        if (Math.max(data[i], data[i + 1], data[i + 2]) <= 22) dark++;
        samples++;
      }
      if (dark / samples > .999) darkFrames.push(kind);
    }
  } catch {
    recordError('Не удалось снять экран в пределах времени проверки.');
  }
}

async function runStep(page, step) {
  const { type, value } = step;
  try {
    if (type === 'press') await page.keyboard.press(value);
    if (type === 'click') {
      const target = page.getByRole('button', { name: value, exact: true })
        .or(page.getByRole('link', { name: value, exact: true }));
      await target.click({ timeout: 1500 });
    }
    if (type === 'expectText') await page.getByText(value, { exact: false }).filter({ visible: true }).first()
      .waitFor({ state: 'visible', timeout: 1500 });
    actions.push({ type, value, passed: true });
    return true;
  } catch {
    actions.push({ type, value, passed: false });
    return false;
  }
}

const browser = await chromium.launch({
  executablePath: await chromiumBinary.executablePath(),
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  timeout: 9000,
});
try {
  for (const [kind, viewport] of Object.entries(sizes)) {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block', acceptDownloads: false,
      ...(kind === 'mobile' && { isMobile: true, hasTouch: true }) });
    try {
      const page = await context.newPage();
      context.on('page', popup => popup.close().catch(() => {}));
      page.on('pageerror', error => {
        const location = error.stack?.match(/http:\/\/127\.0\.0\.1:4173(\/[^\s)]+:\d+:\d+)/)?.[1];
        recordError(error.message + (location ? ` (${location})` : ''));
      });
      page.on('console', message => {
        if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) recordError(message.text());
      });
      await context.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (request.method() === 'GET' && url.origin === origin && files.has(url.pathname)) {
          const extension = url.pathname === '/' ? 'html' : url.pathname.split('.').at(-1).toLowerCase();
          const type = Object.hasOwn(mediaTypes, extension) ? mediaTypes[extension] : 'text/plain';
          await route.fulfill({ status: 200, contentType: type + '; charset=utf-8', body: files.get(url.pathname) });
          return;
        }
        const vendor = allowedLibrary.exec(request.url());
        const library = vendor ? 'three/build/' + vendor[1] : physicsLibrary.test(request.url()) ? 'cannon-es/dist/cannon-es.js' : '';
        if (request.method() === 'GET' && library && request.resourceType() === 'script') {
          const body = await readFile(new URL('./node_modules/' + library, import.meta.url));
          await route.fulfill({ status: 200, contentType: 'application/javascript', headers: { 'access-control-allow-origin': '*' }, body });
          return;
        }
        if (blocked.size < 100) blocked.add((url.origin === origin ? url.pathname : `${url.hostname}${url.pathname}`).slice(0, 180));
        await route.abort('blockedbyclient');
      });
      await page.goto(origin + entryPath, { waitUntil: 'domcontentloaded', timeout: 6000 });
      await page.waitForTimeout(450);
      const layout = await page.evaluate(() => ({
        content: Boolean(document.body?.innerText.trim() || Array.from(document.querySelectorAll('canvas,svg,img,video')).some(element => {
          const rect = element.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        })),
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      })).catch(() => ({ content: false, overflow: false }));
      views.push({ kind, loaded: true, ...layout });
      await takeScreenshot(page, kind);
      if (kind === 'desktop') {
        const start = page.getByRole('button', { name: /^(играть|начать(?: игру)?|старт|start(?: game)?|play(?: game)?)$/i });
        const startText = steps.length ? '' : await start.evaluateAll(nodes => nodes.length === 1
          ? (nodes[0].getAttribute('aria-label') || nodes[0].textContent || '').trim().slice(0, 100) : '');
        const scenario = steps.length ? steps : startText ? [{ type: 'click', value: startText }] : [];
        for (const step of scenario) if (!await runStep(page, step)) break;
        if (actions.some(action => action.passed)) await takeScreenshot(page, 'after');
      }
    } catch {
      if (!views.some(view => view.kind === kind)) views.push({ kind, loaded: false, content: false, overflow: false });
    } finally {
      await context.close();
    }
  }
  await writeFile(new URL('./browser-result.json', import.meta.url),
    JSON.stringify({ views, errors: [...errors], blocked: blocked.size, blockedResources: [...blocked].slice(0, 5), screenshots, actions, darkFrames }));
} finally {
  await browser.close();
}
