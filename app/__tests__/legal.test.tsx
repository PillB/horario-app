/**
 * Terms of Service and Privacy Policy (CHG-111): public routes, both
 * languages, the draft banner until a lawyer reviews them, every unknown fact
 * shown as "Pending" (never invented), the links from every entry point, and
 * a privacy entry for every table in supabase/migrations.
 */
import fs from 'fs';
import path from 'path';
import React from 'react';

import renderer, { act } from 'react-test-renderer';

import { en } from '@/locales/en';
import { es } from '@/locales/es';
import { PressableType } from '@/hooks/testUtils/hostTypes';

jest.mock('expo-router/head', () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => children }));
jest.mock('expo-router', () => ({
  Link: function MockLink({ children }: { children: React.ReactNode; href: string }) {
    return children;
  },
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));
jest.mock('expo-localization', () => ({ getLocales: () => [{ regionCode: null }] }));
jest.mock('@clerk/expo/legacy', () => ({
  useSignIn: () => ({ signIn: undefined, setActive: jest.fn(), isLoaded: false }),
  useSignUp: () => ({ signUp: undefined, setActive: jest.fn(), isLoaded: false }),
}));
jest.mock('@/services/analytics', () => ({ trackEvent: jest.fn(async () => undefined) }));

const mockLang = { current: 'en' as 'en' | 'es' };
jest.mock('@/contexts/LocaleContext', () => {
  const lookup = (locale: unknown, key: string): unknown =>
    key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), locale);
  return {
    useT: () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const locale = mockLang.current === 'es' ? require('@/locales/es').es : require('@/locales/en').en;
      const t = (key: string, params?: Record<string, string>) => {
        const value = lookup(locale, key);
        // A missing key renders its name, so a test can see it.
        if (typeof value !== 'string') return `MISSING(${key})`;
        return value.replace(/\{(\w+)\}/g, (whole: string, name: string) => params?.[name] ?? whole);
      };
      return { t, langCode: mockLang.current };
    },
  };
});

type Tree = renderer.ReactTestRenderer;
const ROOT = path.resolve(__dirname, '..', '..');

function render(element: React.ReactElement): Tree {
  let tree!: Tree;
  act(() => {
    tree = renderer.create(element);
  });
  return tree;
}

function textOf(tree: Tree): string {
  return tree.root
    .findAll((node) => typeof node.type === 'string' && (typeof node.props.children === 'string' || Array.isArray(node.props.children)))
    .flatMap((node) => ([] as unknown[]).concat(node.props.children).filter((c): c is string => typeof c === 'string'))
    .join('\n');
}

const at = (locale: unknown, keyPath: string): unknown =>
  keyPath.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), locale);

/* eslint-disable @typescript-eslint/no-require-imports */
const loadScreen = (file: string) => require(file).default as React.ComponentType;
const legal = () => require('@/constants/legal') as typeof import('@/constants/legal');
/* eslint-enable @typescript-eslint/no-require-imports */

const LOCALES = [['en', en, 'Pending'], ['es', es, 'Pendiente']] as const;
const DOCS = [['terms', '../terms'], ['privacy', '../privacy']] as const;

describe.each(LOCALES)('legal pages in %s', (lang, locale, pendingWord) => {
  beforeEach(() => {
    mockLang.current = lang;
  });

  it.each(DOCS)('/%s renders its title, every section, the draft banner and no raw placeholder', (doc, file) => {
    const { LEGAL_SECTIONS } = legal();
    const tree = render(React.createElement(loadScreen(file)));
    const titleNode = tree.root.findAll((node) => node.type === 'title');
    expect(titleNode.map((node) => node.props.children)).toEqual([`${at(locale, `legal.${doc}.pageTitle`)} · Equipara`]);

    const text = textOf(tree);
    const missingSections = LEGAL_SECTIONS[doc].map((s) => at(locale, `legal.${doc}.${s.id}.title`) as string).filter((title) => !text.includes(title));
    expect(missingSections).toEqual([]);
    expect(text).not.toMatch(/MISSING\(/);
    // Every {fact} was replaced: by its value or by the "[Pending: …]" marker, never left raw.
    expect(text.match(/\{\w+\}/g) ?? []).toEqual([]);
    expect(text).toContain(`[${pendingWord}: `);
    expect(text).toContain(at(locale, 'legal.draftBanner') as string);
    expect(tree.root.findAll((node) => node.props.testID === 'legal-draft-banner' && typeof node.type === 'string')).toHaveLength(1);
    expect(text).toContain(`${String(at(locale, 'legal.lastUpdated')).replace('{updated}', '')}2026-`);
  });

  it('the privacy page lists every data group and every service provider', () => {
    const { DATA_CATEGORIES, PROCESSORS } = legal();
    const text = textOf(render(React.createElement(loadScreen('../privacy'))));
    const missing = [
      ...DATA_CATEGORIES.map((id) => at(locale, `legal.privacy.data.${id}.title`) as string),
      ...PROCESSORS.map((id) => (at(locale, `legal.privacy.processors.${id}`) as string).split(':')[0]),
    ].filter((item) => !text.includes(item));
    expect(missing).toEqual([]);
  });
});

describe('legal page structure matches the locales', () => {
  it.each(LOCALES)('%s: every section has a title and exactly the paragraphs the page renders', (_lang, locale) => {
    const { LEGAL_SECTIONS } = legal();
    const problems: string[] = [];
    for (const doc of ['terms', 'privacy'] as const) {
      for (const section of LEGAL_SECTIONS[doc]) {
        const base = `legal.${doc}.${section.id}`;
        if (typeof at(locale, `${base}.title`) !== 'string') problems.push(`${base}.title missing`);
        for (let i = 1; i <= section.paragraphs; i += 1) {
          const value = at(locale, `${base}.p${i}`);
          if (typeof value !== 'string' || value.trim() === '') problems.push(`${base}.p${i} missing`);
        }
        if (at(locale, `${base}.p${section.paragraphs + 1}`) !== undefined) problems.push(`${base}.p${section.paragraphs + 1} is never rendered`);
      }
      // A section in the locale but not in LEGAL_SECTIONS would never be shown.
      const shown = new Set<string>([...LEGAL_SECTIONS[doc].map((s) => s.id), 'pageTitle', 'title', 'intro', 'processors']);
      const orphans = Object.keys(at(locale, `legal.${doc}`) as object).filter((key) => !shown.has(key));
      problems.push(...orphans.map((key) => `legal.${doc}.${key} is never rendered`));
    }
    expect(problems).toEqual([]);
  });

  it.each(LOCALES)('%s: data groups, providers, Paddle links and facts all have text', (_lang, locale) => {
    const { DATA_CATEGORIES, PROCESSORS, PADDLE_LINKS, LEGAL_FACT_KEYS } = legal();
    const keysOf = (keyPath: string) => Object.keys(at(locale, keyPath) as object).sort();
    expect(keysOf('legal.privacy.data')).toEqual(['p1', 'title', ...DATA_CATEGORIES].sort());
    expect(keysOf('legal.privacy.processors')).toEqual([...PROCESSORS].sort());
    expect(keysOf('legal.paddle')).toEqual(Object.keys(PADDLE_LINKS).sort());
    expect(keysOf('legal.fact')).toEqual([...LEGAL_FACT_KEYS].sort());
  });
});

describe('facts and review state', () => {
  afterEach(() => {
    jest.dontMock('@/constants/legal');
  });

  it('nothing is invented: every unknown fact is null today', () => {
    const { LEGAL_FACTS, LEGAL_REVIEWED } = legal();
    expect(LEGAL_REVIEWED).toBe(false);
    expect(Object.entries(LEGAL_FACTS).filter(([, value]) => value !== null)).toEqual([]);
  });

  it('once reviewed and filled, the banner and every "Pending" marker go away and the facts show', () => {
    mockLang.current = 'en';
    jest.isolateModules(() => {
      const actual = jest.requireActual('@/constants/legal') as typeof import('@/constants/legal');
      const filled = Object.fromEntries(actual.LEGAL_FACT_KEYS.map((key) => [key, `FACT_${key}`]));
      jest.doMock('@/constants/legal', () => ({
        ...actual,
        LEGAL_REVIEWED: true,
        LEGAL_FACTS: filled,
        legalFactParams: (t: Parameters<typeof actual.legalFactParams>[0]) => actual.legalFactParams(t, filled as typeof actual.LEGAL_FACTS),
      }));
      // The isolated registry has its own React: render with it, not the outer one.
      /* eslint-disable @typescript-eslint/no-require-imports */
      const IsolatedReact = require('react') as typeof React;
      const isolatedRenderer = require('react-test-renderer') as typeof renderer;
      /* eslint-enable @typescript-eslint/no-require-imports */
      for (const [, file] of DOCS) {
        let tree!: Tree;
        isolatedRenderer.act(() => {
          tree = isolatedRenderer.create(IsolatedReact.createElement(loadScreen(file)));
        });
        const text = textOf(tree);
        expect(text).not.toContain('[Pending');
        expect(text).not.toContain(en.legal.draftBanner);
        expect(tree.root.findAll((node) => node.props.testID === 'legal-draft-banner')).toEqual([]);
        expect(text).toContain('FACT_entityName');
        expect(text).toContain('FACT_contactEmail');
      }
    });
  });
});

describe('Paddle as merchant of record', () => {
  it('the terms name Paddle as merchant of record and open its buyer terms and refund policy', () => {
    mockLang.current = 'en';
    const { PADDLE_LINKS } = legal();
    expect(en.legal.terms.plans.p2).toMatch(/merchant of record/i);
    expect(es.legal.terms.plans.p2).toMatch(/comerciante registrado/i);
    const tree = render(React.createElement(loadScreen('../terms')));
    // Each Paddle page is a real link (an <a href> on the web, opened in a new tab).
    const links = tree.root
      .findAll((node) => typeof node.type === 'function' && typeof node.props.href === 'string' && /^https:/.test(node.props.href))
      .map((node) => [node.props.href, node.props.target]);
    expect(links).toEqual(expect.arrayContaining([[PADDLE_LINKS.buyerTerms, '_blank'], [PADDLE_LINKS.refundPolicy, '_blank']]));
  });
});

describe('links to the legal pages', () => {
  const hrefs = (tree: Tree) =>
    tree.root.findAll((node) => typeof node.type === 'function' && typeof node.props.href === 'string').map((node) => node.props.href as string);

  it('LegalLinks points to /terms and /privacy with a label and a hint each', () => {
    mockLang.current = 'en';
    const { LegalLinks } = require('@/components/legal/LegalLinks') as typeof import('@/components/legal/LegalLinks'); // eslint-disable-line @typescript-eslint/no-require-imports
    const tree = render(React.createElement(LegalLinks));
    expect(hrefs(tree)).toEqual(['/terms', '/privacy']);
    const links = tree.root.findAllByType(PressableType);
    expect(links.map((node) => [node.props.accessibilityLabel, Boolean(node.props.accessibilityHint)])).toEqual([
      ['Terms of Service', true],
      ['Privacy Policy', true],
    ]);
  });

  it.each([
    ['welcome', '../welcome'],
    ['sign-in', '../(auth)/sign-in'],
    ['sign-up', '../(auth)/sign-up'],
  ])('%s links both legal pages', (_name, file) => {
    mockLang.current = 'en';
    const tree = render(React.createElement(loadScreen(file)));
    expect(hrefs(tree)).toEqual(expect.arrayContaining(['/terms', '/privacy']));
  });

  it('both pages are public: at the app root, outside the signed-in (tabs) group, and registered in the root stack', () => {
    for (const name of ['terms', 'privacy']) {
      expect(fs.existsSync(path.join(ROOT, 'app', `${name}.tsx`))).toBe(true);
      expect(fs.existsSync(path.join(ROOT, 'app', '(tabs)', `${name}.tsx`))).toBe(false);
    }
    const rootLayout = fs.readFileSync(path.join(ROOT, 'app', '_layout.tsx'), 'utf8');
    expect(rootLayout).toMatch(/<Stack\.Screen name="terms"/);
    expect(rootLayout).toMatch(/<Stack\.Screen name="privacy"/);
  });
});

/**
 * A new table must say whether it holds personal data before it ships: the
 * Privacy Policy is only true while it covers every table.
 */
describe('privacy inventory covers every table', () => {
  const migrationTables = (): string[] => {
    const dir = path.join(ROOT, 'supabase', 'migrations');
    const names = new Set<string>();
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql'))) {
      const sql = fs.readFileSync(path.join(dir, file), 'utf8').replace(/--[^\n]*/g, '');
      for (const match of sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?public"?\.)?"?([a-z_][a-z0-9_]*)"?/gi)) {
        names.add(match[1].toLowerCase());
      }
    }
    return [...names].sort();
  };

  it('finds the tables it is meant to check', () => {
    expect(migrationTables()).toEqual(expect.arrayContaining(['workers', 'roster', 'locations', 'paddle_events']));
  });

  it('every table in the migrations has a privacy entry, and every entry is a real table', () => {
    const { TABLE_PRIVACY } = legal();
    const tables = migrationTables();
    expect(tables.filter((name) => !(name in TABLE_PRIVACY)).map((name) => `${name}: add it to TABLE_PRIVACY in constants/legal.ts and to the Privacy Policy`)).toEqual([]);
    expect(Object.keys(TABLE_PRIVACY).filter((name) => !tables.includes(name)).map((name) => `${name}: no such table in supabase/migrations`)).toEqual([]);
  });

  it('every personal table belongs to a data group the policy shows, and every group covers a table', () => {
    const { TABLE_PRIVACY, DATA_CATEGORIES } = legal();
    const used = new Set<string>();
    const problems: string[] = [];
    for (const [name, entry] of Object.entries(TABLE_PRIVACY)) {
      if ('category' in entry) {
        used.add(entry.category);
        if (!(DATA_CATEGORIES as readonly string[]).includes(entry.category)) problems.push(`${name}: unknown group ${entry.category}`);
      } else if (entry.why.trim().length < 10) {
        problems.push(`${name}: say why it holds no personal data`);
      }
    }
    problems.push(...DATA_CATEGORIES.filter((id) => !used.has(id)).map((id) => `group ${id} covers no table`));
    expect(problems).toEqual([]);
  });

  it('tables that name or identify a person are never marked "no personal data"', () => {
    const { TABLE_PRIVACY } = legal();
    const dir = path.join(ROOT, 'supabase', 'migrations');
    const sql = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    // Columns that point at a person. ("name" is left out: shift_templates.name names a shift.)
    const personalColumn = /\b(\w*worker_id|\w*user_id|birth_date|email|phone|\w+_by)\b/i;
    const columnsOf = (table: string): string => {
      const body = new RegExp(`create table if not exists public\\.${table} \\(([\\s\\S]*?)\\n\\);`, 'i').exec(sql)?.[1] ?? '';
      const added = [...sql.matchAll(new RegExp(`alter table public\\.${table}\\s+add column if not exists (\\w+)`, 'gi'))].map((m) => m[1]);
      return `${body} ${added.join(' ')}`;
    };
    expect(columnsOf('workers')).toMatch(personalColumn); // the check can see a personal column
    const wrong = Object.entries(TABLE_PRIVACY)
      .filter(([table, entry]) => !('category' in entry) && personalColumn.test(columnsOf(table)))
      .map(([table]) => `${table}: ${personalColumn.exec(columnsOf(table))?.[0]}`);
    expect(wrong).toEqual([]);
  });
});

/**
 * What the policy says about attendance matches the database (CHG-111): the
 * purge exists, refuses anything younger than the years the policy states, and
 * the policy no longer claims the records are "never deleted".
 */
describe('privacy text and the attendance purge', () => {
  const sql = fs
    .readdirSync(path.join(ROOT, 'supabase', 'migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => fs.readFileSync(path.join(ROOT, 'supabase', 'migrations', f), 'utf8'))
    .join('\n');

  it('states the purge minimum the SQL enforces, in both languages', () => {
    const minimum = /p_older_than < interval '(\d+) years'/.exec(sql)?.[1];
    expect(minimum).toBe('5');
    expect(en.legal.privacy.data.schedule.body).toMatch(/purge for closed records older than five years/);
    expect(es.legal.privacy.data.schedule.body).toMatch(/depuración de los registros cerrados de más de cinco años/);
    // The purge is not scheduled: no migration calls it from pg_cron, and the policy says so.
    expect(sql).not.toMatch(/cron\.schedule[\s\S]{0,200}purge_attendance/);
    expect(en.legal.privacy.data.schedule.body).toMatch(/does not run on its own yet/);
    expect(es.legal.privacy.data.schedule.body).toMatch(/todavía no se ejecuta sola/);
    expect(en.legal.privacy.data.schedule.body).not.toMatch(/never deleted/);
    expect(es.legal.privacy.data.schedule.body).not.toMatch(/nunca se borran/);
  });

});
