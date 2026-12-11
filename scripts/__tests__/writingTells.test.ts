/**
 * AGENTS.md §7.1: user-facing text avoids the habits that mark machine-written
 * prose (Wikipedia:Signs of AI writing, WikiProject AI Cleanup). Pablo,
 * 2026-12-11: "research and avoid slopspeak such as staccato phrases and not x
 * but y and other slop giveaways".
 *
 * A phrase list cannot judge rhythm or staccato fragments; those are left to
 * review against §7.1. What a list can do is stop the stock words and the
 * "not just X" frame from coming back. Older text that still has some is
 * counted in BASELINE: a count may shrink, never grow, and when it shrinks
 * the baseline must be lowered in the same change (as the complexity gate).
 *
 * @jest-environment node
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** Giveaways per language, each a separate pattern so a failure names the phrase. */
const TELLS: Record<'en' | 'es', Record<string, RegExp>> = {
  en: {
    'not just / not only / not merely / not simply': /\bnot (just|only|merely|simply)\b/gi,
    "isn't just / isn't about / it's not about": /\b(isn't (just|about)|it's not about)\b/gi,
    delve: /\bdelv(e|es|ing)\b/gi,
    'game-changer': /\bgame[- ]chang/gi,
    "in today's": /\bin today's\b/gi,
    leverage: /\bleverag/gi,
    empower: /\bempower/gi,
    tapestry: /\btapestry\b/gi,
    'testament to': /\btestament to\b/gi,
    elevate: /\belevat(e|es|ing)\b/gi,
    unleash: /\bunleash/gi,
    supercharge: /\bsupercharg/gi,
    seamless: /\bseamless/gi,
    unlock: /\bunlock/gi,
    gracefully: /\bgracefully\b/gi,
    effortless: /\beffortless/gi,
    'cutting-edge': /\bcutting[- ]edge\b/gi,
    revolutionize: /\brevolution(ize|ise)/gi,
    'em dash': /—/g,
  },
  es: {
    'no solo / no sólo / no simplemente': /\bno (solo|sólo|simplemente)\b/gi,
    'no se trata de / no es solo': /\b(no se trata de|no es solo)\b/gi,
    'sin fisuras': /\bsin fisuras\b/gi,
    desbloquear: /\bdesbloque/gi,
    potenciar: /\bpotenci(ar|a|e)\b/gi,
    revolucionar: /\brevolucion(ar|a)\b/gi,
    'de vanguardia': /\bde vanguardia\b/gi,
    'sin esfuerzo': /\bsin esfuerzo\b/gi,
    'em dash': /—/g,
  },
};

/** Occurrences in text written before this guard (2026-12-11). Lower these as the text is rewritten. */
const BASELINE: Record<'en' | 'es', Record<string, number>> = {
  en: { unlock: 5, seamless: 1, gracefully: 1, 'em dash': 27 },
  es: { desbloquear: 4, 'em dash': 16 },
};

const count = (text: string, re: RegExp) => (text.match(re) ?? []).length;

describe.each(['en', 'es'] as const)('locales/%s.ts', (lang) => {
  const text = read(`locales/${lang}.ts`);
  const found = Object.fromEntries(Object.entries(TELLS[lang]).map(([name, re]) => [name, count(text, re)]));

  it('adds no machine-writing giveaway beyond the baseline', () => {
    const grown = Object.entries(found)
      .filter(([name, n]) => n > (BASELINE[lang][name] ?? 0))
      .map(([name, n]) => `${name}: ${n} (baseline ${BASELINE[lang][name] ?? 0}); rewrite the new text in plain words (AGENTS.md §7.1)`);
    expect(grown).toEqual([]);
  });

  it('keeps the baseline tight: a count that went down is lowered here', () => {
    const stale = Object.entries(BASELINE[lang])
      .filter(([name, n]) => (found[name] ?? 0) < n)
      .map(([name, n]) => `${name}: baseline ${n}, now ${found[name] ?? 0}; set BASELINE.${lang}['${name}'] to ${found[name] ?? 0}`);
    expect(stale).toEqual([]);
  });
});

describe('the patterns themselves', () => {
  // So a broken regex cannot pass every locale silently.
  it.each([
    ['en', 'not just / not only / not merely / not simply', 'It is not just a schedule, it is a plan.'],
    ['en', "isn't just / isn't about / it's not about", "It isn't about speed."],
    ['en', 'em dash', 'Fast — and fair.'],
    ['es', 'no solo / no sólo / no simplemente', 'No solo un horario, sino un plan.'],
  ] as const)('%s %s catches its example', (lang, name, sample) => {
    expect(count(sample, new RegExp(TELLS[lang][name]))).toBe(1);
  });

  it.each([
    ['en', 'Only managers see pay.'],
    ['en', 'This shift does not end at midnight.'],
    ['es', 'Solo los administradores ven la paga.'],
  ] as const)('%s leaves plain text alone: %s', (lang, sample) => {
    expect(Object.values(TELLS[lang]).map((re) => count(sample, new RegExp(re)))).toEqual(Object.values(TELLS[lang]).map(() => 0));
  });
});

it('AGENTS.md carries the writing rule and points at this guard', () => {
  const agents = read('AGENTS.md');
  expect(agents).toContain('### 7.1 Writing for people');
  expect(agents).toContain('Negative parallelism');
  expect(agents).toContain('Staccato fragments');
  expect(agents).toContain('`scripts/__tests__/writingTells.test.ts`');
});
