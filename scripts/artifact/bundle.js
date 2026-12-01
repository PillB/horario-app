/**
 * Pure steps of the Claude artifact build (CHG-112), kept apart from the CLI
 * (build.js) so they can be tested without running Expo.
 *
 * The artifact service's rules this enforces (Artifact tool contract, read
 * 2026-12-01, and a publish refused in this session):
 * - A published path may not start with "_" (reserved). Expo writes its
 *   bundles under `_expo/`, so they move to `expo/` and every reference in
 *   the HTML and JS is rewritten.
 * - The page is wrapped in Claude's own <!doctype><html><head><body>
 *   skeleton, so the page file holds only its content: title, styles, the
 *   root element and the scripts.
 * - At most 255 files per publish, 16 MB per text file, 15 MB per binary file,
 *   64 MB per publish, standard web media types only.
 */
'use strict';

const RESERVED_PREFIX = '_';
const MAX_FILES = 255;
const MAX_TEXT_BYTES = 16 * 1024 * 1024;
const MAX_BINARY_BYTES = 15 * 1024 * 1024;
const MAX_PUBLISH_BYTES = 64 * 1024 * 1024;

/** Published content types by extension; anything else is refused. */
const CONTENT_TYPES = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};
const TEXT_EXTENSIONS = new Set(['.js', '.css', '.json', '.svg']);

const extensionOf = (p) => {
  const dot = p.lastIndexOf('.');
  return dot === -1 ? '' : p.slice(dot).toLowerCase();
};

/** `_expo/static/...` -> `expo/static/...`; any other "_"-led segment is an error. */
function publishedPath(rawPath) {
  const parts = rawPath.split('/');
  if (parts[0] === '_expo') parts[0] = 'expo';
  const reserved = parts.find((segment) => segment.startsWith(RESERVED_PREFIX));
  if (reserved) throw new Error(`"${rawPath}" has a path segment starting with "_" ("${reserved}"), which the artifact service reserves. Rename it in the build.`);
  return parts.join('/');
}

/**
 * Rewrites Expo's absolute URLs ("/_expo/…", "/assets/…") in HTML or JS to the
 * published layout under `base` ("/" when the page is served at its host's
 * root, "./" for document-relative URLs).
 */
function rewriteUrls(text, base) {
  return text
    .replace(/(["'(])\/_expo\//g, `$1${base}expo/`)
    .replace(/(["'(])\/assets\//g, `$1${base}assets/`);
}

/**
 * The artifact service refuses a file that contains U+FFFD (it reads as a
 * decoding error). Minified libraries do contain it, inside string literals
 * (decode-uri-component's "%FE%FF" table). U+FFFD can only appear in a string,
 * template, regular expression or comment of valid JS, where the escape
 * \uFFFD means the same character, so this changes no behaviour.
 */
function escapeReplacementChar(text) {
  return text.replace(/\uFFFD/g, '\\uFFFD');
}

/** The entry script tags from Expo's index.html, in order, with their attributes. */
function entryScripts(indexHtml) {
  const tags = [];
  const re = /<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g;
  let m;
  while ((m = re.exec(indexHtml)) !== null) tags.push(m[1]);
  if (tags.length === 0) throw new Error('No <script src> in the exported index.html: the Expo export changed shape. Check the web output setting.');
  return tags;
}

/** Expo's reset <style> (full-height root, no body scroll), or an equivalent. */
function resetStyle(indexHtml) {
  const m = /<style id="expo-reset">([\s\S]*?)<\/style>/.exec(indexHtml);
  return m ? m[1].trim() : 'html,body{height:100%}body{overflow:hidden}#root{display:flex;height:100%;flex:1}';
}

/**
 * The artifact page: content only, Claude adds the document skeleton.
 * `bootScript` runs before the bundle (see build.js); `manifest` is the
 * desktop app's permission list (claude-artifacts-manifest).
 */
function artifactPage({ indexHtml, base, title, bootScript, manifest }) {
  const scripts = entryScripts(indexHtml).map((src) => `<script src="${rewriteUrls(`"${src}`, base).slice(1)}" defer></script>`);
  return [
    `<title>${title}</title>`,
    `<script type="application/json" id="claude-artifacts-manifest">${JSON.stringify(manifest)}</script>`,
    `<style>${resetStyle(indexHtml)}\nbody{background:#ffffff}@media (prefers-color-scheme: dark){:root:not([data-theme="light"]) body{background:#0b1416}}:root[data-theme="dark"] body{background:#0b1416}</style>`,
    '<div id="root"></div>',
    `<script>${bootScript}</script>`,
    ...scripts,
    '',
  ].join('\n');
}

/**
 * Checks the file list against the artifact limits. `files` is
 * [{ published, bytes }]. Returns a list of problems (empty when it fits).
 */
function checkLimits(files) {
  const problems = [];
  if (files.length > MAX_FILES) problems.push(`${files.length} files; one publish takes at most ${MAX_FILES}.`);
  let total = 0;
  for (const f of files) {
    total += f.bytes;
    const ext = extensionOf(f.published);
    if (!CONTENT_TYPES[ext]) problems.push(`${f.published}: extension "${ext}" is not a web media type the artifact service serves.`);
    const cap = TEXT_EXTENSIONS.has(ext) ? MAX_TEXT_BYTES : MAX_BINARY_BYTES;
    if (f.bytes > cap) problems.push(`${f.published}: ${f.bytes} bytes; the cap is ${cap}.`);
    if (f.published.startsWith(RESERVED_PREFIX) || f.published.includes('/_')) problems.push(`${f.published}: a segment starts with "_".`);
  }
  if (total > MAX_PUBLISH_BYTES) problems.push(`${total} bytes in all; one publish takes at most ${MAX_PUBLISH_BYTES}.`);
  return problems;
}

module.exports = {
  CONTENT_TYPES,
  MAX_FILES,
  artifactPage,
  checkLimits,
  entryScripts,
  escapeReplacementChar,
  extensionOf,
  publishedPath,
  rewriteUrls,
};
