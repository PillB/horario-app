#!/usr/bin/env node
/**
 * `npm run artifact:check` (CHG-112): loads dist-artifact in Chromium under a
 * Content Security Policy modelled on the Claude artifact frame, with a fake
 * `window.claude`, and fails on anything the frame would break.
 *
 * What the policy is based on (an emulation, not the real frame):
 * - The Artifact tool contract (read 2026-12-01): scripts only from the page's
 *   own files and five CDNs, fetch only to the page's own files, workers from
 *   own files or blob:, no service workers, no frames.
 * - washi issue #517 (2026-11-30, a maintainer's test in a published
 *   artifact): WebAssembly.instantiate on bytes is allowed, so the policy
 *   grants 'wasm-unsafe-eval' and nothing wider ('unsafe-eval' is not granted,
 *   so a bundle that needs eval fails here).
 * The real frame is checked by publishing the build and opening it in Claude.
 *
 * Checks: the page boots to Home without a CSP violation or page error; with
 * no connector it shows the "add the Horario connector" sentence; the HiGHS
 * solver worker runs an ILP from the published files; and no request leaves
 * the page's origin.
 *
 * Usage: node scripts/artifact/check.js (after npm run build:artifact)
 */
/* global __dirname */
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');
const { chromium } = require('playwright');
const { CONTENT_TYPES, extensionOf } = require('./bundle');

const OUT = path.resolve(__dirname, '..', '..', 'dist-artifact');
const CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net/npm/ https://unpkg.com https://cdn.tailwindcss.com https://code.jquery.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' blob:",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "object-src 'none'",
].join('; ');

/** Claude wraps the page in this skeleton when it publishes (Artifact tool contract). */
const wrap = (content) =>
  '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  '<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}body{margin:0;font:14px system-ui}img{max-width:100%}[hidden]{display:none!important}</style>' +
  `</head><body>${content}</body></html>`;

function serve() {
  const page = wrap(fs.readFileSync(path.join(OUT, 'horario.html'), 'utf8'));
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const file = path.join(OUT, 'site', decodeURIComponent(url.pathname));
    const headers = { 'Content-Security-Policy': CSP };
    if (file.startsWith(path.join(OUT, 'site')) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { ...headers, 'Content-Type': CONTENT_TYPES[extensionOf(file)] ?? 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
      return;
    }
    if (url.pathname.startsWith('/expo/') || url.pathname.startsWith('/assets/')) {
      res.writeHead(404, headers);
      res.end();
      return;
    }
    // The artifact host serves the page at a path of its own; any other path is the page.
    res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
    res.end(page);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** A fake artifact runtime: `use("mcp")` answers like a viewer without the connector. */
const FAKE_RUNTIME = `
  window.claude = { use: async (name) => {
    if (name === 'mcp') return { callTool: async () => { throw { code: 'server_not_connected', message: 'no connector' }; } };
    return null;
  } };
  window.__cspViolations = [];
  document.addEventListener('securitypolicyviolation', (e) => window.__cspViolations.push(e.violatedDirective + ' ' + e.blockedURI));
`;

/** One ILP the HiGHS worker must solve: two people, one template needing two. */
const SOLVER_REQUEST = {
  id: 1,
  timeLimitMs: 4000,
  input: {
    date: '2026-12-07',
    timeZone: 'America/Lima',
    templates: [{ id: 't1', name: 'Early', role: 'Cook', start: '06:00', end: '14:00', coverage: 2 }],
    workers: ['a', 'b'].map((id) => ({ id, displayId: id, name: id, role: 'Cook', skills: [], availability: [{ day: 'Mon', from: '00:00', to: '23:59' }] })),
    existingRoster: [],
  },
};

/** Runs one ILP in the app's own solver worker, loaded from the published files. */
async function checkSolver(page) {
  const solved = await page.evaluate(async (request) => {
    const entry = [...document.scripts].map((s) => s.src).find((s) => s.includes('/entry-'));
    const source = await (await fetch(entry)).text();
    const match = /"(\/expo\/static\/js\/web\/solverWorker-[0-9a-f]+\.js)"/.exec(source);
    if (!match) return { ok: false, error: 'solver worker URL not found in the bundle' };
    return new Promise((resolve) => {
      const worker = new Worker(match[1]);
      const timer = setTimeout(() => resolve({ ok: false, error: 'no answer in 20 s' }), 20000);
      worker.onmessage = (e) => { clearTimeout(timer); resolve(e.data); };
      worker.onerror = (e) => { clearTimeout(timer); resolve({ ok: false, error: `worker error: ${e.message}` }); };
      worker.postMessage(request);
    });
  }, SOLVER_REQUEST);
  if (!solved.ok) return [`The solver worker failed: ${solved.error}`];
  const problems = [];
  const engine = solved.result?.solver?.engine;
  const filled = solved.result?.assignments?.length;
  if (engine !== 'ilp') problems.push(`The solver ran the ${engine} engine, not the ILP (fallback: ${solved.result?.solver?.fallbackReason}); HiGHS did not load.`);
  if (filled !== 2) problems.push(`The solver filled ${filled} of 2 positions.`);
  return problems;
}

async function main() {
  if (!fs.existsSync(path.join(OUT, 'horario.html'))) throw new Error('dist-artifact/horario.html is missing: run npm run build:artifact first.');
  const server = await serve();
  const origin = `http://127.0.0.1:${server.address().port}`;
  // A sandbox with its own Chromium build can point at it (as playwright.config.ts).
  const browser = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
  const problems = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const foreign = [];
    page.on('request', (r) => {
      if (!r.url().startsWith(origin) && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) foreign.push(r.url());
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(FAKE_RUNTIME);
    // A path the app does not know, as the artifact host's own path would be.
    await page.goto(`${origin}/artifact-frame/abc123`, { waitUntil: 'load' });
    await page.waitForTimeout(6000);

    const pathname = await page.evaluate(() => location.pathname);
    if (pathname !== '/') problems.push(`The boot script left the path at ${pathname}; Expo Router would show "not found".`);
    const text = await page.evaluate(() => document.body.innerText);
    if (/Unmatched Route|This screen doesn't exist/i.test(text)) problems.push('The app shows the not-found screen.');
    if (!/Horario is not connected to your Claude account/.test(text)) problems.push(`The "add the Horario connector" sentence is not on the page. Page text starts: ${text.slice(0, 300).replace(/\s+/g, ' ')}`);

    problems.push(...(await checkSolver(page)));

    const violations = await page.evaluate(() => window.__cspViolations);
    violations.forEach((v) => problems.push(`CSP violation: ${v}`));
    errors.forEach((e) => problems.push(`Page error: ${e}`));
    [...new Set(foreign)].forEach((u) => problems.push(`Request to another host (blocked in an artifact): ${u}`));

    await page.screenshot({ path: path.join(OUT, 'check-home.png') });
  } finally {
    await browser.close();
    server.close();
  }
  if (problems.length) {
    console.error(`Artifact check failed:\n- ${problems.join('\n- ')}\nScreenshot: dist-artifact/check-home.png`);
    process.exit(1);
  }
  console.log('Artifact check passed: boots to Home under the artifact CSP, shows the connector sentence, the HiGHS worker solves an ILP, no request leaves the origin. Screenshot: dist-artifact/check-home.png');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
