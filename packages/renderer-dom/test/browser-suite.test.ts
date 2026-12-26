/** Browser conformance for the independently built Vite applications. */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { test } from 'vitest';
import { checkPlayground, checkSnapshot, checkStarter } from './browser-stories.js';
import { checkHistoryBranches, checkLongHistory, checkRapidHistory, checkRestoredHistory } from './browser-history.js';

test('independently built Vite applications conform in a real browser', { timeout: 120_000 }, async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
  const sites = new Map([
    ['starter', path.join(root, 'packages/create/template/dist')],
    ['playground', path.join(root, 'examples/playground/dist')],
    ['snapshot', path.join(root, 'examples/snapshot/dist')],
    ['opinion-wiki', path.join(root, 'examples/opinion-wiki/dist')],
  ]);
  const reportDirectory = path.join(root, 'verification');
  fs.mkdirSync(reportDirectory, { recursive: true });
  const checks = [];
  const errors = [];

  for (const [site, directory] of sites) {
    const entry = path.join(directory, 'index.html');
    if (!fs.existsSync(entry)) throw new Error(`Missing browser build for ${site}: ${entry}`);
  }

  function check(condition, name) {
    if (!condition) throw new Error(name);
    checks.push(name);
    console.log('PASS', name);
  }

  function executablePath() {
    const configured = process.env.GNEH_CHROMIUM ?? process.env.PUPPETEER_EXECUTABLE_PATH;
    if (configured) return configured;
    for (const command of ['chromium', 'chromium-browser', 'google-chrome']) {
      try {
        return execFileSync('which', [command], { encoding: 'utf8' }).trim();
      } catch {}
    }
    const candidates =
      process.platform === 'darwin'
        ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
        : ['/usr/bin/google-chrome', '/usr/bin/chromium'];
    const found = candidates.find((candidate) => fs.existsSync(candidate));
    if (found) return found;
    throw new Error('No Chrome/Chromium executable found; set GNEH_CHROMIUM.');
  }

  function aria(role, name) {
    return `::-p-aria([name=${JSON.stringify(name)}][role=${JSON.stringify(role)}])`;
  }

  const types = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.map': 'application/json',
  };
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
    const [, site, ...rest] = pathname.split('/');
    const directory = sites.get(site);
    if (!directory) return response.writeHead(404).end();
    let file = path.join(directory, ...rest);
    if (!file.startsWith(directory)) return response.writeHead(403).end();
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    if (!fs.existsSync(file)) return response.writeHead(404).end();
    response.setHeader('content-type', types[path.extname(file)] ?? 'application/octet-stream');
    fs.createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;

  const browser = await puppeteer.launch({
    browser: 'chrome',
    executablePath: executablePath(),
    headless: true,
    timeout: 60_000,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  async function pageAt(pathname, viewport = { width: 1280, height: 900 }) {
    const page = await browser.newPage();
    const diagnostics = [];
    await page.setViewport(viewport);
    page.on('pageerror', (error) => {
      const message = `pageerror ${pathname}: ${error.stack ?? String(error)}`;
      diagnostics.push(message);
      errors.push(message);
    });
    page.on('requestfailed', (request) => {
      diagnostics.push(
        `requestfailed ${pathname}: ${request.method()} ${request.url()} (${request.failure()?.errorText ?? 'unknown'})`,
      );
    });
    page.on('response', (response) => {
      const url = response.url();
      if (url.startsWith(origin) && !url.endsWith('/favicon.ico') && response.status() >= 400)
        diagnostics.push(`http ${pathname}: ${response.status()} ${url}`);
    });
    const response = await page.goto(origin + pathname, { waitUntil: 'networkidle0' });
    if (!response?.ok() || diagnostics.length)
      throw new Error(`Browser page failed to load:\n${diagnostics.join('\n') || `${response?.status()} ${pathname}`}`);
    try {
      await page.waitForFunction(() => window.gnehApp?.story);
    } catch (error) {
      throw new Error(
        `Browser application failed to start at ${pathname}${diagnostics.length ? `:\n${diagnostics.join('\n')}` : '.'}`,
        { cause: error },
      );
    }
    return page;
  }

  try {
    let page = await pageAt('/starter/?flow=continuous&links=reference&undo=none');
    await checkStarter(page, check, aria);
    await page.screenshot({ path: path.join(reportDirectory, 'starter.png'), fullPage: true });
    await page.close();

    page = await pageAt('/starter/', { width: 390, height: 844 });
    check(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      'starter: responsive template has no horizontal page overflow',
    );
    await page.locator(aria('button', 'Continue reading')).click();
    check(
      await page.evaluate(
        () =>
          !!document.querySelector('article h1') &&
          !!document.querySelector('article button.gneh-choice') &&
          window.gnehApp.story.canUndo,
      ),
      'starter: default flow accumulates steps, exposes decisions, and records resumes',
    );
    await checkLongHistory(page, check);
    await page.close();

    page = await pageAt('/playground/');
    await checkPlayground(page, check, aria);
    await page.close();

    page = await pageAt('/snapshot/');
    await checkSnapshot(page, check);
    await checkRestoredHistory(page, check);
    await page.close();

    page = await pageAt('/opinion-wiki/');
    await checkHistoryBranches(page, check);
    await checkRapidHistory(page, check);
    check(
      (await page.$eval('#app-context', (node) => node.textContent)).includes('surrounding Vite application'),
      'opinion Wiki: unrelated Markdown remains owned by the surrounding frontend',
    );
    check(
      (await page.$eval('#story h1', (node) => node.textContent)).includes('opinions and networks'),
      'opinion Wiki: compiled Inkdown mounts inside application-owned chrome',
    );
    await page.locator('#wiki-navigation a[data-passage=Recommendation]').click();
    await page.waitForFunction(() => window.gnehApp.story.current === 'Recommendation');
    check(
      await page.$eval('.math-block', (node) => node.querySelector('.katex') !== null),
      'opinion Wiki: imported defineView output is rendered through the LaTeX DOM plugin',
    );
    await page.locator(aria('button', 'Mark this topic as read')).click();
    check(
      await page.evaluate(
        () => location.hash === '#Recommendation' && !window.gnehApp.story.canUndo && window.scrollY > 0,
      ),
      'opinion Wiki: marking a topic does not scroll to the top or add a decision',
    );
    await page.goBack();
    await page.waitForFunction(() => window.gnehApp.story.current === 'Primer');
    check(
      await page.evaluate(() => window.gnehApp.story.state.completed.includes('Recommendation')),
      'opinion Wiki: browser Back changes article without rewinding progress',
    );
    await page.goForward();
    await page.waitForFunction(() => window.gnehApp.story.current === 'Recommendation');
    await page.locator('#wiki-navigation a[data-passage=ReadingMap]').click();
    await page.waitForFunction(() => window.gnehApp.story.current === 'ReadingMap');
    check(
      await page.evaluate(
        () =>
          !document.querySelector('#story').textContent.includes('Implementation tour') &&
          window.gnehApp.story.suspension?.resume.type === 'manual',
      ),
      'opinion Wiki: passage metadata opts one article into manual reading',
    );
    await page.locator(aria('button', 'Continue reading')).click();
    check(
      await page.evaluate(() => document.querySelector('#story').textContent.includes('Implementation tour')),
      'opinion Wiki: the next section appears in place',
    );
    await page.locator('#wiki-navigation a[data-passage=Primer]').click();
    await page.waitForFunction(() => window.gnehApp.story.current === 'Primer');
    const modelLink = '#story a[href^="#ModelLab?"]';
    const url = await page.$eval(modelLink, (link) => link.href);
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.down(modifier);
    await page.click(modelLink);
    await page.keyboard.up(modifier);
    const tab = await (await browser.waitForTarget((target) => target.url() === url, { timeout: 7000 })).page();
    await tab.waitForFunction(() => window.gnehApp?.story.current === 'ModelLab');
    check(
      (await tab.$eval('#story h1', (node) => node.textContent)) === 'Bounded-confidence concept lab' &&
        (await page.evaluate(() => window.gnehApp.story.current)) === 'Primer',
      'opinion Wiki: a modifier click opens the deep link in a new tab and restores its props',
    );
    await tab.close();
    await page.locator(aria('link', 'Open the interactive concept lab')).click();
    check(
      await page.evaluate(
        () =>
          location.hash.startsWith('#ModelLab?label=') &&
          document.querySelector('#story h1').textContent === 'Bounded-confidence concept lab' &&
          !!document.querySelector('#story a[href="#Primer"]') &&
          !window.gnehApp.story.suspension,
      ),
      'opinion Wiki: whitelisted props enter the URL and all three handwritten steps are visible',
    );
    const before = await page.evaluate(() => window.gnehApp.story.state.confidence);
    await page.locator(aria('button', 'Widen +0.05')).click();
    check(
      await page.evaluate((value) => window.gnehApp.story.state.confidence > value, before),
      'opinion Wiki: a handwritten JavaScript passage shares runtime state with compiled Inkdown',
    );
    check(
      await page.evaluate(() => document.querySelector('#wiki-navigation').isConnected),
      'coexistence: mounting the Wiki preserves sibling application roots',
    );
    await page.screenshot({
      path: path.join(reportDirectory, 'opinion-wiki.png'),
      fullPage: true,
    });
    await page.close();
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }

  check(errors.length === 0, 'all browser scenarios: no uncaught JavaScript errors');
  fs.writeFileSync(
    path.join(reportDirectory, 'browser-results.json'),
    JSON.stringify({ passed: checks.length, failed: 0, checks, errors }, null, 2) + '\n',
  );
  console.log(JSON.stringify({ passed: checks.length, failed: 0 }));
});
