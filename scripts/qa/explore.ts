/**
 * Pure parts of the seeded browser explorer (e2e/explore.spec.ts, CHG-153).
 *
 * The click sweep (e2e/sweep.spec.ts) presses every control once from a fresh page and
 * takes over an hour. The explorer is its complement for the six-hourly rounds: in a fixed
 * time budget it walks the app like an impatient user, types hostile values into forms and
 * presses controls in sequence (state carries over between steps), choosing what earlier
 * rounds touched least. Every step is drawn from a seeded generator, so a finding replays
 * with the same seed.
 */
import { seededRandom } from '@/services/forecasting/evaluation';

/**
 * Values a real user (or a paste from a spreadsheet) puts into a form field. Each probes a
 * known class: empty and whitespace, length limits, numbers out of range or in another
 * locale's format, impossible dates and times (DST gap, 24:00, Feb 30), markup and SQL
 * text that must be shown as text, and Unicode that breaks naive length or case handling.
 */
export const HOSTILE_INPUTS: readonly string[] = [
  '',
  '   ',
  'a'.repeat(300),
  '0',
  '-1',
  '1e309',
  '9999999999',
  '3,5',
  '2,000.50',
  'NaN',
  '2026-02-30',
  '2026-13-01',
  '31/12/2026',
  '24:00',
  '02:30',
  '23:59:60',
  '<img src=x onerror=alert(1)>',
  "Robert'); DROP TABLE workers;--",
  '{{7*7}}',
  'Zoë Ñúñez-O\u2019Brien',
  '\u202Eevil',
  '👩🏽‍🍳👨‍👩‍👧',
  'null',
  'undefined',
];

/** Text that must never reach the screen: a value the code failed to format or look up. */
const BAD_TEXT: readonly { kind: string; re: RegExp }[] = [
  { kind: 'NaN shown', re: /(^|[\s(:$€£¥])NaN($|[\s).,%h])/ },
  { kind: 'undefined shown', re: /(^|\s)undefined($|[\s.,])/ },
  { kind: 'object shown', re: /\[object (Object|Promise|Array)\]/ },
  { kind: 'invalid date shown', re: /Invalid Date|Invalid time value/ },
  { kind: 'Infinity shown', re: /(^|\s)-?Infinity($|[\s.,%])/ },
  { kind: 'null shown', re: /(^|[\s:])null($|[\s.,])/ },
  { kind: 'raw translation key', re: /\b(?:[a-z][a-zA-Z]+\.){2,}[a-z][a-zA-Z]+\b/ },
];

/**
 * Problems in the visible text of a page. `typed` is what the explorer entered on this page:
 * each typed value is cut out of a line before the line is checked, so an echo of it ("Added
 * NaN") is not a finding but anything else on the line still is (Codex review, PR 99).
 */
export function textProblems(text: string, typed: readonly string[] = []): { kind: string; excerpt: string }[] {
  const out: { kind: string; excerpt: string }[] = [];
  const echoes = typed.map((t) => t.trim()).filter((t) => t.length > 0);
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const checked = echoes.reduce((rest, t) => rest.split(t).join(' '), trimmed);
    for (const { kind, re } of BAD_TEXT) {
      if (kind === 'raw translation key' && /https?:|www\.|@|\.(com|app|dev|org|pe|es|ts|tsx|json|md)\b/.test(checked)) continue;
      if (re.test(checked)) out.push({ kind, excerpt: trimmed.slice(0, 120) });
    }
  }
  return out;
}

export type Control = { page: string; name: string; kind: 'press' | 'input' };

/** A stable key for the coverage ledger: page and accessible name, ids and digits folded (rows differ per run). */
export const controlKey = (c: Control) =>
  `${c.page} :: ${c.kind} :: ${c.name.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>').replace(/\d+/g, '#')}`;

/**
 * Picks the next control: weight 1 / (1 + times touched in earlier rounds and this one), so
 * a control no round has touched is the most likely and none is ever excluded.
 */
export function pickControl(controls: readonly Control[], touched: Readonly<Record<string, number>>, random: () => number): Control | null {
  if (controls.length === 0) return null;
  const weights = controls.map((c) => 1 / (1 + (touched[controlKey(c)] ?? 0)));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = random() * total;
  for (let i = 0; i < controls.length; i += 1) {
    r -= weights[i];
    if (r <= 0) return controls[i];
  }
  return controls[controls.length - 1];
}

/** Presses the explorer never makes: they end the session, leave the app or spend real money. */
export const NEVER_PRESS = /sign out|log out|cerrar sesi|delete account|eliminar cuenta|checkout|pay now|pagar|subscribe|suscrib/i;

export { seededRandom };

/** The WCAG 2.x A and AA rule tags the explorer asks axe-core to check (CHG-155). */
export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** The part of an axe-core violation the explorer reads. */
export type AxeViolation = { id: string; impact?: string | null; help: string; nodes: { target: unknown[]; html?: string; failureSummary?: string }[] };

/**
 * Turns axe-core violations into findings: serious and critical only (a minor or moderate
 * rule is reported by the scan but does not fail a round), one per rule, naming how many
 * elements break it and the first one.
 */
export function axeFindings(violations: AxeViolation[]): { kind: string; detail: string }[] {
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => ({
      kind: `accessibility: ${v.id}`,
      // The first element's markup and axe's reason, so a finding can be fixed without a rerun
      // (round 4's findings named only class selectors, CHG-156).
      detail: [
        `${v.help} (${v.nodes.length} element${v.nodes.length === 1 ? '' : 's'}, first ${String(v.nodes[0]?.target.join(' ') ?? '?')})`,
        v.nodes[0]?.html ? `html: ${v.nodes[0].html.slice(0, 200)}` : '',
        v.nodes[0]?.failureSummary ? `why: ${v.nodes[0].failureSummary.split('\n').slice(1).join(' ').trim().slice(0, 240)}` : '',
      ]
        .filter(Boolean)
        .join(' | '),
    }));
}
