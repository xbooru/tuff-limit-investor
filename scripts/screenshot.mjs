#!/usr/bin/env node
/**
 * Capture real screenshots of the built app for docs/images/.
 *
 * Serves `dist/` over a throwaway static HTTP server, drives headless Chrome
 * through the DevTools Protocol (using Node's built-in WebSocket, so there is
 * no extra dependency), and writes a PNG.
 *
 * Usage:
 *   npm run build
 *   npm run screenshots
 */

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, mkdir, readdir, writeFile } from 'node:fs/promises';
import { join, extname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = resolve(process.cwd());
const DIST = join(ROOT, 'dist');
const OUT_DIR = join(ROOT, 'docs', 'images');
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/** Serve dist/ on an ephemeral port. */
async function serveDist() {
  const files = await readdir(DIST);
  if (!files.includes('index.html')) {
    throw new Error('dist/index.html is missing — run `npm run build` first');
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let path = decodeURIComponent(url.pathname);
    if (path === '/' || path.endsWith('/')) path += 'index.html';

    try {
      const body = await readFile(join(DIST, path));
      res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, port: server.address().port };
}

async function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    try {
      await readFile(candidate);
      return candidate;
    } catch {
      /* try next */
    }
  }
  throw new Error('no Chrome/Chromium binary found');
}

/** Minimal DevTools Protocol client over the built-in WebSocket. */
class Devtools {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      const resolver = this.pending.get(message.id);
      if (resolver) {
        this.pending.delete(message.id);
        if (message.error) resolver.reject(new Error(message.error.message));
        else resolver.resolve(message.result);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`${method} timed out`));
        }
      }, 30000);
    });
  }
}

async function waitForTarget(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await response.json();
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {
      /* not up yet */
    }
    await sleep(200);
  }
  throw new Error('Chrome DevTools endpoint did not become ready');
}

/**
 * Load the app, run `steps`, and capture the viewport.
 * Steps run after the app has settled; each one is allowed to settle before the
 * next runs, because React renders on its own schedule.
 */
async function capture({ chrome, port, name, width, height, steps = [], settleMs }) {
  const debugPort = 9222 + Math.floor(Math.random() * 900);
  const userDataDir = `/tmp/open-obsidian-shots-${debugPort}`;

  const chromeProcess = spawn(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--hide-scrollbars',
      '--force-device-scale-factor=2',
      `--window-size=${width},${height}`,
      `--user-data-dir=${userDataDir}`,
      `--remote-debugging-port=${debugPort}`,
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  try {
    const wsUrl = await waitForTarget(debugPort);
    const socket = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('devtools socket failed')), { once: true });
    });

    const cdp = new Devtools(socket);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    const errors = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.method === 'Runtime.exceptionThrown') {
        errors.push(message.params?.exceptionDetails?.text ?? 'exception');
      }
    });

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(settleMs);

    for (const step of steps) {
      await cdp.send('Runtime.evaluate', { expression: step.code, awaitPromise: true });
      await sleep(step.waitMs ?? 700);
    }

    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    await mkdir(OUT_DIR, { recursive: true });
    await writeFile(join(OUT_DIR, name), Buffer.from(data, 'base64'));

    if (errors.length > 0) {
      console.warn(`  ! page reported exceptions: ${errors.join('; ')}`);
    }
    console.log(`  ✓ docs/images/${name}`);
    socket.close();
  } finally {
    chromeProcess.kill();
  }
}

/** Click a button whose visible label matches exactly. */
const clickButton = (label) => `(() => {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(label)});
  if (button) button.click();
})()`;

/**
 * Click a note in the file tree. Rows also carry a trailing tag chip, so the
 * label is matched as a prefix rather than the whole text content.
 */
const clickFile = (title) => `(() => {
  const row = [...document.querySelectorAll('.file-row')]
    .find(r => r.textContent.trim().startsWith(${JSON.stringify(title)}));
  if (row) row.click();
})()`;

/**
 * Type into a controlled React input. React installs its own value setter, so
 * the native prototype setter has to be used or the change is swallowed.
 */
const typeInto = (selector, value) => `(() => {
  const input = document.querySelector(${JSON.stringify(selector)});
  if (!input) return;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
})()`;

const SHOTS = [
  {
    name: 'app-editor.png',
    settleMs: 2500,
    steps: [
      { code: clickFile('Dashboard'), waitMs: 900 },
    ],
  },
  {
    name: 'app-graph.png',
    settleMs: 2200,
    steps: [
      { code: clickButton('Graph'), waitMs: 1600 },
    ],
  },
  {
    name: 'app-search.png',
    settleMs: 2200,
    steps: [
      { code: clickButton('Search'), waitMs: 900 },
      { code: typeInto('input[aria-label="Search notes"]', 'link graph'), waitMs: 900 },
    ],
  },
  {
    name: 'app-plugins.png',
    settleMs: 2200,
    steps: [
      { code: clickButton('Plugins'), waitMs: 1200 },
    ],
  },
];

async function main() {
  const chrome = await findChrome();
  const { server, port } = await serveDist();
  console.log(`serving dist/ on http://127.0.0.1:${port}`);

  try {
    for (const shot of SHOTS) {
      console.log(`capturing ${shot.name}…`);
      await capture({ chrome, port, width: 1440, height: 900, ...shot });
    }
  } finally {
    server.close();
  }
}

main().catch((error) => {
  console.error(`screenshot failed: ${error.message}`);
  process.exitCode = 1;
});