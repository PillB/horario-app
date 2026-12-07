/**
 * The Claude artifact build's pure steps (scripts/artifact/bundle.js, CHG-112).
 * Expected values come from the artifact service's rules: "_" paths are
 * reserved (a publish of `_expo/…` was refused on 2026-12-01), U+FFFD is
 * refused in a published file (refused the same day for Expo's entry bundle),
 * and the page is content only (Claude adds the skeleton).
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const bundle = require('../artifact/bundle') as {
  publishedPath(p: string): string;
  rewriteUrls(text: string, base: string): string;
  escapeReplacementChar(text: string): string;
  entryScripts(html: string): string[];
  artifactPage(o: { indexHtml: string; base: string; title: string; bootScript: string; manifest: unknown }): string;
  checkLimits(files: { published: string; bytes: number }[]): string[];
};

const EXPO_INDEX = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><title>horario-app</title>
<style id="expo-reset">html,body{height:100%}body{overflow:hidden}#root{display:flex;height:100%;flex:1}</style>
<link rel="icon" href="/favicon.ico" /></head><body><div id="root"></div>
<script src="/_expo/static/js/web/entry-abc.js" defer></script></body></html>`;

describe('publishedPath', () => {
  it('moves Expo bundles out of the reserved _expo/ directory', () => {
    expect(bundle.publishedPath('_expo/static/js/web/entry-abc.js')).toBe('expo/static/js/web/entry-abc.js');
  });

  it('keeps asset paths, including @ segments', () => {
    expect(bundle.publishedPath('assets/node_modules/@expo/vector-icons/x.ttf')).toBe('assets/node_modules/@expo/vector-icons/x.ttf');
  });

  it('refuses any other segment starting with "_" and names it', () => {
    expect(() => bundle.publishedPath('assets/_private/x.png')).toThrow(/"_private"/);
  });
});

describe('rewriteUrls', () => {
  it('rewrites quoted and url() references to the published layout', () => {
    const js = `a("/_expo/static/js/web/es-1.js");b='/assets/node_modules/highs/build/highs.wasm';c=url(/assets/x.png)`;
    expect(bundle.rewriteUrls(js, '/')).toBe(`a("/expo/static/js/web/es-1.js");b='/assets/node_modules/highs/build/highs.wasm';c=url(/assets/x.png)`);
    expect(bundle.rewriteUrls(js, './')).toBe(`a("./expo/static/js/web/es-1.js");b='./assets/node_modules/highs/build/highs.wasm';c=url(./assets/x.png)`);
  });

  it('leaves paths that merely contain the words alone', () => {
    const js = `"https://cdn.test/_expo/x" "/other/assets/y" "x/_expo/"`;
    expect(bundle.rewriteUrls(js, '/')).toBe(js);
  });
});

describe('escapeReplacementChar', () => {
  it('turns U+FFFD into its escape, which a JS string reads back as the same character', () => {
    const source = 'var o={"%FE%FF":"��"};';
    const escaped = bundle.escapeReplacementChar(source);
    expect(escaped).not.toContain('�');
    // Evaluate both object literals: the values must be identical.
    const read = (code: string) => new Function(`${code} return o;`)() as Record<string, string>;
    expect(read(escaped)).toEqual(read(source));
  });
});

describe('artifactPage', () => {
  const page = bundle.artifactPage({ indexHtml: EXPO_INDEX, base: '/', title: 'Horario', bootScript: 'window.x=1;', manifest: { permissions: [] } });

  it('holds no document skeleton (Claude adds its own)', () => {
    expect(page).not.toMatch(/<!doctype|<html|<head|<body/i);
  });

  it('starts with the title (only the first 8 KB is scanned for it) and keeps the desktop manifest', () => {
    expect(page.startsWith('<title>Horario</title>')).toBe(true);
    expect(page).toContain('<script type="application/json" id="claude-artifacts-manifest">{"permissions":[]}</script>');
  });

  it('runs the boot script before the bundle, which loads from expo/', () => {
    const boot = page.indexOf('window.x=1;');
    const entry = page.indexOf('<script src="/expo/static/js/web/entry-abc.js" defer></script>');
    expect(boot).toBeGreaterThan(-1);
    expect(entry).toBeGreaterThan(boot);
    expect(page).not.toContain('_expo');
  });

  it("keeps Expo's full-height reset and paints the body in both themes", () => {
    expect(page).toContain('#root{display:flex;height:100%;flex:1}');
    expect(page).toMatch(/body\{background:#ffffff\}/);
    expect(page).toMatch(/prefers-color-scheme: dark/);
  });

  it('fails loudly when the export has no entry script', () => {
    expect(() => bundle.entryScripts('<html></html>')).toThrow(/No <script src>/);
  });
});

describe('checkLimits', () => {
  const MB = 1024 * 1024;

  it('passes the real build shape', () => {
    expect(bundle.checkLimits([
      { published: 'expo/static/js/web/entry-a.js', bytes: 3 * MB },
      { published: 'assets/node_modules/highs/build/highs.wasm', bytes: 3.6 * MB },
    ])).toEqual([]);
  });

  it('flags each limit on both sides of it', () => {
    expect(bundle.checkLimits([{ published: 'a.js', bytes: 16 * MB }])).toEqual([]);
    expect(bundle.checkLimits([{ published: 'a.js', bytes: 16 * MB + 1 }])).toEqual([`a.js: ${16 * MB + 1} bytes; the cap is ${16 * MB}.`]);
    expect(bundle.checkLimits([{ published: 'a.wasm', bytes: 15 * MB }])).toEqual([]);
    expect(bundle.checkLimits([{ published: 'a.wasm', bytes: 15 * MB + 1 }])).toHaveLength(1);
    const many = Array.from({ length: 256 }, (_, i) => ({ published: `f${i}.js`, bytes: 1 }));
    expect(bundle.checkLimits(many.slice(0, 255))).toEqual([]);
    expect(bundle.checkLimits(many)).toEqual(['256 files; one publish takes at most 255.']);
    const big = Array.from({ length: 5 }, (_, i) => ({ published: `f${i}.wasm`, bytes: 14 * MB }));
    expect(bundle.checkLimits(big)).toEqual([`${70 * MB} bytes in all; one publish takes at most ${64 * MB}.`]);
  });

  it('refuses unknown media types and reserved segments', () => {
    expect(bundle.checkLimits([{ published: 'x.map', bytes: 1 }, { published: 'a/_b.js', bytes: 1 }])).toEqual([
      'x.map: extension ".map" is not a web media type the artifact service serves.',
      'a/_b.js: a segment starts with "_".',
    ]);
  });
});
