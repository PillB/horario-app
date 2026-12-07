#!/usr/bin/env node
/**
 * `npm run build:artifact` (CHG-112): builds Horario as a Claude artifact.
 *
 * 1. `expo export --platform web` as a single-page app (app.config.js sets
 *    web.output "single" when HORARIO_BUILD_TARGET=artifact), with
 *    EXPO_PUBLIC_RUNTIME=artifact and no Clerk key or checkout flag, so the
 *    bundle talks to the server through the Horario connector.
 * 2. Moves `_expo/` to `expo/` (the artifact service reserves "_" paths) and
 *    rewrites the bundle's URLs to match.
 * 3. Writes dist-artifact/horario.html (the page) and
 *    dist-artifact/publish.json (the Artifact tool's `files` map and the
 *    capabilities to declare), after checking the artifact size limits.
 *
 * The web deploy (`npm run build`, vercel.json) is untouched: it never sets
 * HORARIO_BUILD_TARGET, so app.config.js returns app.json as it is.
 *
 * Usage: node scripts/artifact/build.js [--base=/] [--skip-export]
 */
/* global __dirname */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { CONTENT_TYPES, artifactPage, checkLimits, escapeReplacementChar, extensionOf, publishedPath, rewriteUrls } = require('./bundle');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'dist-artifact');
const RAW = path.join(OUT, 'raw');
const SITE = path.join(OUT, 'site');

const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}`));
const base = (flag('base') ?? '--base=/').split('=')[1] || '/';
if (base !== '/' && base !== './') {
  console.error(`--base must be "/" or "./", got "${base}".`);
  process.exit(1);
}

/** The connector the page calls; its display name in claude.ai must match. */
const CAPABILITIES = {
  mcp: { servers: [{ server: 'Horario', tools: ['horario_request'] }] },
  downloads: true,
  desktop: {},
};

/**
 * Runs before the bundle. Expo Router routes on location.pathname, and the
 * artifact host serves the page at a path of its own; a path the router does
 * not know is moved to "/" so the app opens on Home instead of "not found".
 */
const BOOT_SCRIPT = [
  '(function(){',
  'var known=/^\\/(scheduler|explore|profile|welcome|terms|privacy)?\\/?$/;',
  'try{if(!known.test(location.pathname)){history.replaceState(history.state,"","/"+location.search+location.hash);}}catch(e){}',
  // Installed as a desktop app, the app shows Horario's own icon (desktop.d.ts:
  // a square PNG under 256 KB passed to app.dock.setIcon on every load).
  'window.addEventListener("load",function(){var c=window.claude;if(!c||typeof c.use!=="function")return;',
  'c.use("desktop").then(function(d){if(!d||!d.app||!d.app.dock)return;var img=new Image();img.onload=function(){',
  'var cv=document.createElement("canvas");cv.width=cv.height=256;cv.getContext("2d").drawImage(img,0,0,256,256);',
  'd.app.dock.setIcon(cv.toDataURL("image/png")).catch(function(){});};img.src="/app-icon.png";}).catch(function(){});});',
  '})();',
].join('');

function exportWeb() {
  fs.rmSync(RAW, { recursive: true, force: true });
  const env = {
    ...process.env,
    HORARIO_BUILD_TARGET: 'artifact',
    EXPO_PUBLIC_RUNTIME: 'artifact',
    // Set but empty, so a value in .env cannot fill them in.
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: '',
    EXPO_PUBLIC_CHECKOUT_ENABLED: '',
    EXPO_PUBLIC_PADDLE_CLIENT_TOKEN: '',
    EXPO_PUBLIC_SECURE_PROXY_URL: '',
    // Hides the developer Diagnostics tab, as in the production web build.
    EXPO_PUBLIC_APP_ENV: 'production',
    NODE_ENV: 'production',
  };
  const result = spawnSync('npx', ['expo', 'export', '--platform', 'web', '--output-dir', path.relative(ROOT, RAW)], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    console.error('expo export failed; see the output above.');
    process.exit(result.status ?? 1);
  }
}

function walk(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? walk(path.join(dir, entry.name), rel) : [rel];
  });
}

/** Files the page needs; Expo's own index.html, metadata and favicon are not published. */
const SKIP = new Set(['index.html', 'metadata.json', 'favicon.ico']);

function main() {
  if (!flag('skip-export')) exportWeb();
  const indexHtml = fs.readFileSync(path.join(RAW, 'index.html'), 'utf8');
  if (/pk_(test|live)_/.test(indexHtml)) throw new Error('A Clerk key reached the artifact page.');

  fs.rmSync(SITE, { recursive: true, force: true });
  const files = [];
  for (const raw of walk(RAW)) {
    if (SKIP.has(raw)) continue;
    const published = publishedPath(raw);
    const target = path.join(SITE, published);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const ext = extensionOf(raw);
    if (ext === '.js' || ext === '.css') {
      const text = escapeReplacementChar(rewriteUrls(fs.readFileSync(path.join(RAW, raw), 'utf8'), base));
      if (/pk_(test|live)_[A-Za-z0-9]/.test(text)) throw new Error(`A Clerk key reached ${raw}.`);
      fs.writeFileSync(target, text);
    } else {
      fs.copyFileSync(path.join(RAW, raw), target);
    }
    files.push({ published, source: target, bytes: fs.statSync(target).size });
  }

  // The desktop app's icon (see BOOT_SCRIPT).
  const icon = path.join(SITE, 'app-icon.png');
  fs.copyFileSync(path.join(ROOT, 'assets', 'images', 'icon.png'), icon);
  files.push({ published: 'app-icon.png', source: icon, bytes: fs.statSync(icon).size });

  const problems = checkLimits(files);
  if (problems.length) {
    console.error(`The artifact does not fit the artifact service's limits:\n- ${problems.join('\n- ')}`);
    process.exit(1);
  }

  const page = artifactPage({ indexHtml, base, title: 'Horario', bootScript: BOOT_SCRIPT, manifest: { permissions: [] } });
  const pagePath = path.join(OUT, 'horario.html');
  fs.writeFileSync(pagePath, page);

  const publish = {
    file_path: pagePath,
    capabilities: CAPABILITIES,
    files: Object.fromEntries(files.map((f) => [f.published, { from: f.source, contentType: CONTENT_TYPES[extensionOf(f.published)] }])),
  };
  fs.writeFileSync(path.join(OUT, 'publish.json'), `${JSON.stringify(publish, null, 2)}\n`);
  const total = files.reduce((n, f) => n + f.bytes, 0);
  console.log(`Artifact build: ${files.length} files, ${(total / 1048576).toFixed(1)} MB, base "${base}".`);
  console.log(`Page: ${path.relative(ROOT, pagePath)}. Publish with the Artifact tool using dist-artifact/publish.json.`);
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
