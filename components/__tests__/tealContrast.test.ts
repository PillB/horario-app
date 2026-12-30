// QA U7: teal #0D9488 text on white / #F8FAFC is 3.74:1 / 3.57:1, below the
// 4.5:1 WCAG AA minimum. Teal text and icons use the text-safe token instead.
import fs from 'fs';
import path from 'path';

import { brand, Colors } from '@/constants/Colors';
import { TIER_META } from '@/constants/pricing';

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const ROOT = path.resolve(__dirname, '..', '..');
const DIRS = ['app', 'components', 'styles'];

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__') out.push(...sources(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('teal text contrast', () => {
  it('the fill teal is below AA as text, which is why it is not used for text', () => {
    expect(contrast(brand.primary, '#FFFFFF')).toBeLessThan(4.5);
  });

  it.each(['#FFFFFF', Colors.light.background])('text-safe teal passes AA on %s', (bg) => {
    expect(contrast(Colors.light.tintText, bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(brand.primaryDark, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it('dark-mode text teal passes AA on dark surfaces', () => {
    expect(contrast(Colors.dark.tintText, Colors.dark.surface)).toBeGreaterThanOrEqual(4.5);
  });

  it('no style uses the fill teal as a text colour', () => {
    const pattern = /\bcolor: (brand\.primary|colors\.tint|theme\.tint|Colors\.light\.tint|'#0D9488')\b(?!Text|Dark|Deep|Light|Surface)/i;
    const offenders = DIRS.flatMap((dir) => sources(path.join(ROOT, dir)))
      .flatMap((file) =>
        fs
          .readFileSync(file, 'utf8')
          .split('\n')
          .map((line, i) => ({ line, at: `${path.relative(ROOT, file)}:${i + 1}` })),
      )
      .filter(({ line }) => pattern.test(line))
      .map(({ at, line }) => `${at} ${line.trim()}`);
    expect(offenders).toEqual([]);
  });
});

// CHG-162 (axe scan of the six-hourly QA round): the amber #D97706 was used as text with a
// comment claiming 4.52:1; it is 3.19:1 on white and 3.07:1 on the amber surface.
describe('amber text contrast', () => {
  it('the fill amber is below AA as text, the text amber passes on white and on the amber surface', () => {
    expect(contrast(brand.accentDark, '#FFFFFF')).toBeLessThan(4.5);
    expect(contrast(brand.accentText, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(brand.accentText, brand.accentSurface)).toBeGreaterThanOrEqual(4.5);
  });

  it('no style uses the fill amber as a text colour', () => {
    const pattern = /\b(color|fg|badgeColor): (brand\.accentDark|'#D97706')/i;
    const offenders = DIRS.flatMap((dir) => sources(path.join(ROOT, dir)))
      .flatMap((file) =>
        fs
          .readFileSync(file, 'utf8')
          .split('\n')
          .map((line, i) => ({ line, at: `${path.relative(ROOT, file)}:${i + 1}` })),
      )
      .filter(({ line }) => pattern.test(line))
      .map(({ at, line }) => `${at} ${line.trim()}`);
    expect(offenders).toEqual([]);
  });
});


describe('plan label colors', () => {
  // TIER_META colors are drawn as text in the plan headers (PricingModal, CapabilityMatrix)
  // on white and on the Slate 100 row tint. Gratis was #6B7280 at 4.41:1 on Slate 100.
  it.each(Object.entries(TIER_META))('%s reaches 4.5:1 on white and on Slate 100', (_tier, meta) => {
    expect(contrast(meta.color, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(meta.color, Colors.light.surfaceSecondary)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('error text contrast', () => {
  // Error text sits on white and on the error surface (an armed "Tap again to remove").
  // Red 600 #DC2626 was 4.38:1 on #FEF2F2; QA round 4's axe scan found it (CHG-163).
  it('light error text reaches 4.5:1 on white and on the error surface', () => {
    expect(contrast(Colors.light.error, '#FFFFFF')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(Colors.light.error, Colors.light.errorSurface)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('warning text in both themes', () => {
  // Warnings on a themed card use colors.warning, not a fixed amber: Amber 700 on the dark card
  // is 2.91:1 (Codex review, PR 101; CHG-162).
  it('reaches 4.5:1 on the card surface in light and in dark', () => {
    expect(contrast(Colors.light.warning, Colors.light.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(Colors.dark.warning, Colors.dark.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(brand.accentText, Colors.dark.surface)).toBeLessThan(4.5);
  });
  it('the demand step warning follows the theme', () => {
    const src = fs.readFileSync(path.join(__dirname, '../scheduler/DemandSection.tsx'), 'utf8');
    expect(src).toMatch(/warningText: \{ color: colors\.warning/);
  });
});

// QA round 2026-12-28 (axe on the Demand step at 390 px and on Diagnostics): white button
// text sat on the fill teal, 3.74:1 (2.1:1 with the choose-file button's extra 0.75 opacity).
// A style `X` filled with teal whose text style `XText` is white is the pattern; white text
// sits on brand.primaryDark (5.47:1).
describe('white text on a teal fill', () => {
  const FILL_TEAL = /backgroundColor: (PRIMARY|brand\.primary|colors\.tint|C\.tint|theme\.tint|'#0D9488')\s*,/;
  const WHITE = /color: ('#FFFFFF'|'#FFF'|'#fff'|'#ffffff'|'white')/i;

  /** Style name → body of its block, for the flat `name: { … }` blocks of a StyleSheet. */
  const blocks = (src: string): Map<string, string> => {
    const out = new Map<string, string>();
    for (const m of src.matchAll(/^\s*(\w+): \{\n([\s\S]*?)^\s*\},?$/gm)) out.set(m[1] as string, m[2] as string);
    return out;
  };

  it('finds the pattern (white text style beside a teal button style)', () => {
    const sample = "  go: {\n    backgroundColor: PRIMARY,\n  },\n  goText: {\n    color: '#FFFFFF',\n  },\n";
    const b = blocks(sample);
    expect(FILL_TEAL.test(b.get('go') ?? '')).toBe(true);
    expect(WHITE.test(b.get('goText') ?? '')).toBe(true);
  });

  it('no teal-filled style has a white text style', () => {
    const offenders = DIRS.flatMap((dir) => sources(path.join(ROOT, dir))).flatMap((file) => {
      const b = blocks(fs.readFileSync(file, 'utf8'));
      return [...b.entries()]
        .filter(([name, body]) => FILL_TEAL.test(body) && WHITE.test(b.get(`${name}Text`) ?? ''))
        .map(([name]) => `${path.relative(ROOT, file)} ${name}`);
    });
    expect(offenders).toEqual([]);
  });

  it('the diagnostics copy button is not teal-filled behind its white text', () => {
    const src = fs.readFileSync(path.join(ROOT, 'app/(tabs)/diagnostics.tsx'), 'utf8');
    expect(src).not.toMatch(/: brand\.(primary|success|error);/);
  });
});
