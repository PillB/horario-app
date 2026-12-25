/**
 * Every literal t('a.b.c') key used in the app must exist in the English
 * master locale, and in Spanish (Peru is the launch market): a key missing in
 * es.ts falls back to English, so a Spanish screen showed English text
 * (CHG-110: 143 keys of en.ts were missing in es.ts). t() returns '' for a missing key (useLocale.ts), so a missing
 * key renders as an empty, unnamed control instead of failing loudly (QA U1:
 * the Profile tab had no label because nav.profile was missing).
 */
import fs from 'fs';
import path from 'path';

import { de } from '@/locales/de';
import { en } from '@/locales/en';
import { es } from '@/locales/es';
import { fr } from '@/locales/fr';
import { hi } from '@/locales/hi';
import { it as itLocale } from '@/locales/it';
import { sw } from '@/locales/sw';
import { tl } from '@/locales/tl';
import { zh } from '@/locales/zh';

const TRANSLATIONS: Record<string, unknown> = { es, de, fr, it: itLocale, zh, sw, tl, hi };
const TAB_LABEL_KEYS = ['nav.home', 'nav.scheduler', 'nav.analytics', 'nav.profile', 'nav.diagnostics'];

const ROOT = path.resolve(__dirname, '..', '..');
const SOURCE_DIRS = ['app', 'components', 'hooks', 'contexts', 'utils', 'services'];
const KEY_PATTERN = /\bt\(\s*'([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)'/g;

function listSources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      out.push(...listSources(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function resolve(obj: unknown, keyPath: string): unknown {
  let current: unknown = obj;
  for (const part of keyPath.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** Every string leaf of a locale, by dotted path. */
function leaves(obj: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  if (obj === null || typeof obj !== 'object') return out;
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    const keyPath = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out[keyPath] = value;
    else leaves(value, keyPath, out);
  }
  return out;
}

/** The distinct {name} placeholders of a string, sorted, as one comparable string. */
const placeholders = (text: string): string =>
  [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(',');

/**
 * English keys Spanish may leave to the English fallback. Empty on purpose: a
 * key added here shows English on a Spanish screen, so it needs a reason.
 */
const ES_MAY_FALL_BACK = new Set<string>([]);

function usedKeys(): Map<string, string> {
  const keys = new Map<string, string>();
  for (const dir of SOURCE_DIRS) {
    for (const file of listSources(path.join(ROOT, dir))) {
      // Skip comment lines: doc comments quote example keys that do not exist.
      const text = fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
        .join('\n');
      for (const match of text.matchAll(KEY_PATTERN)) {
        if (!keys.has(match[1])) keys.set(match[1], path.relative(ROOT, file));
      }
    }
  }
  return keys;
}

describe('locale keys', () => {
  it('finds the t() calls it is meant to check', () => {
    const keys = usedKeys();
    expect(keys.has('nav.profile')).toBe(true);
    expect(keys.size).toBeGreaterThan(50);
  });

  it('every literal t() key exists as a string in the English locale', () => {
    const missing = [...usedKeys()]
      .filter(([key]) => typeof resolve(en, key) !== 'string')
      .map(([key, file]) => `${key} (${file})`);
    expect(missing).toEqual([]);
  });

  it('every literal t() key exists as a string in the Spanish locale', () => {
    const missing = [...usedKeys()]
      .filter(([key]) => typeof resolve(es, key) !== 'string')
      .map(([key, file]) => `${key} (${file})`);
    expect(missing).toEqual([]);
  });

  it('Spanish has every key of English (no allowed exceptions)', () => {
    const spanish = leaves(es);
    const missing = Object.entries(leaves(en))
      .filter(([key]) => !(key in spanish) && !ES_MAY_FALL_BACK.has(key))
      .map(([key, english]) => `${key}: ${JSON.stringify(english)}`);
    expect(missing).toEqual([]);
  });

  it('Spanish has no key that English lacks (a typo would never be shown)', () => {
    const english = leaves(en);
    expect(Object.keys(leaves(es)).filter((key) => !(key in english))).toEqual([]);
  });

  it('Spanish keeps the {placeholders} of every English string', () => {
    const spanish = leaves(es);
    const differ = Object.entries(leaves(en))
      .filter(([key]) => key in spanish)
      .filter(([key, english]) => placeholders(english) !== placeholders(spanish[key] as string))
      .map(([key, english]) => `${key}: en ${placeholders(english) || '(none)'} / es ${placeholders(spanish[key] as string) || '(none)'}`);
    expect(differ).toEqual([]);
  });

  it('Spanish never says the English word "roster" (CHG-156: 38 strings did; it is "cuadrante")', () => {
    const english = Object.entries(leaves(es)).filter(([, value]) => /\broster/i.test(String(value))).map(([key]) => key);
    expect(english).toEqual([]);
  });

  it.each(Object.keys(TRANSLATIONS))('%s translates the tab bar labels', (code) => {
    for (const key of TAB_LABEL_KEYS) {
      const value = resolve(TRANSLATIONS[code], key);
      expect(typeof value).toBe('string');
      expect((value as string).length).toBeGreaterThan(0);
    }
  });
});
