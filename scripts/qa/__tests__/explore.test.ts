/**
 * Pure parts of the seeded explorer (CHG-153): what counts as leaked text, and how the next
 * control is chosen.
 */
import { axeFindings, controlKey, HOSTILE_INPUTS, NEVER_PRESS, pickControl, seededRandom, textProblems, type Control } from '../explore';

describe('textProblems', () => {
  it.each([
    ['Hours: NaN h', 'NaN shown'],
    ['Cost $NaN', 'NaN shown'],
    ['Next shift undefined', 'undefined shown'],
    ['Role: [object Object]', 'object shown'],
    ['Starts Invalid Date', 'invalid date shown'],
    ['Coverage Infinity%', 'Infinity shown'],
    ['Location: null', 'null shown'],
    ['scheduler.roster.publishAll', 'raw translation key'],
  ])('flags %j as %s', (text, kind) => {
    expect(textProblems(text).map((p) => p.kind)).toContain(kind);
  });

  it.each([
    'Nancy works Monday',
    'Annual leave is undefined in this plan? No: it is 30 days.'.replace('undefined', 'set'),
    'Visit equipara.app or www.gob.pe for details',
    'Write to help@equipara.app',
    'Null and void clause',
    '',
  ])('leaves ordinary text alone: %j', (text) => {
    expect(textProblems(text)).toEqual([]);
  });

  it('ignores an echo of what the explorer typed, and only the echo', () => {
    expect(textProblems('Name: NaN', ['NaN'])).toEqual([]);
    expect(textProblems('Name: NaN', ['  '])).toHaveLength(1);
    // Typing "0" must not hide a NaN elsewhere on the line (Codex review, PR 99).
    expect(textProblems('Total: NaN h (0 shifts)', ['0']).map((p) => p.kind)).toEqual(['NaN shown']);
    expect(textProblems('Added Ana · cost undefined', ['Ana']).map((p) => p.kind)).toEqual(['undefined shown']);
  });
});

describe('pickControl', () => {
  const controls: Control[] = [
    { page: '/', name: 'Publish', kind: 'press' },
    { page: '/', name: 'Name', kind: 'input' },
  ];

  it('prefers what earlier rounds touched least, without excluding the rest', () => {
    const random = seededRandom(3);
    const touched = { [controlKey(controls[0])]: 9 };
    const counts = { Publish: 0, Name: 0 };
    for (let i = 0; i < 2000; i += 1) counts[pickControl(controls, touched, random)!.name as 'Publish' | 'Name'] += 1;
    // Weights 1/10 and 1: Publish about 9 % of picks.
    expect(counts.Publish / 2000).toBeGreaterThan(0.06);
    expect(counts.Publish / 2000).toBeLessThan(0.12);
  });

  it('returns null with nothing to pick and repeats exactly with the same seed', () => {
    expect(pickControl([], {}, Math.random)).toBeNull();
    const run = (seed: number) => {
      const r = seededRandom(seed);
      return Array.from({ length: 20 }, () => pickControl(controls, {}, r)!.name).join();
    };
    expect(run(42)).toBe(run(42));
  });

  it('folds digits so a row number does not make a new control', () => {
    expect(controlKey({ page: '/', name: 'Remove shift 12', kind: 'press' })).toBe(controlKey({ page: '/', name: 'Remove shift 7', kind: 'press' }));
    expect(controlKey({ page: '/', name: 'Remove [remove-shift-0398161e-af22-43e1-b1b4-556954394afa]', kind: 'press' })).toBe(
      controlKey({ page: '/', name: 'Remove [remove-shift-fbe7490a-fd56-4522-b0cb-042b93578854]', kind: 'press' }),
    );
  });
});

describe('inputs and refusals', () => {
  it('covers the classes it promises', () => {
    expect(HOSTILE_INPUTS).toEqual(expect.arrayContaining(['', '24:00', '2026-02-30', '-1']));
    expect(HOSTILE_INPUTS.some((v) => v.length > 255)).toBe(true);
    expect(HOSTILE_INPUTS.some((v) => /<img/.test(v))).toBe(true);
  });

  it('never presses sign out or payment controls', () => {
    for (const name of ['Sign out', 'Cerrar sesión', 'Checkout', 'Pay now']) expect(NEVER_PRESS.test(name)).toBe(true);
    expect(NEVER_PRESS.test('Publish week')).toBe(false);
  });
});

describe('axeFindings', () => {
  const v = (id: string, impact: string | null, n: number) => ({
    id,
    impact,
    help: `${id} help`,
    nodes: Array.from({ length: n }, (_, i) => ({ target: [`#el${i}`] })),
  });

  it('keeps serious and critical rules and drops minor, moderate and unrated ones', () => {
    const out = axeFindings([v('color-contrast', 'serious', 3), v('image-alt', 'critical', 1), v('region', 'moderate', 9), v('x', 'minor', 1), v('y', null, 1)]);
    expect(out.map((f) => f.kind)).toEqual(['accessibility: color-contrast', 'accessibility: image-alt']);
  });

  it('names the count and the first element so a finding can be found again', () => {
    expect(axeFindings([v('label', 'critical', 2)])[0].detail).toBe('label help (2 elements, first #el0)');
    expect(axeFindings([v('label', 'critical', 1)])[0].detail).toBe('label help (1 element, first #el0)');
  });

  it('adds the first element\'s markup and axe\'s reason when axe gives them', () => {
    const violation = {
      id: 'color-contrast',
      impact: 'serious',
      help: 'Contrast',
      nodes: [{ target: ['#b'], html: '<div class="x">Cook</div>', failureSummary: 'Fix any of the following:\n  Element has insufficient color contrast of 4.01' }],
    };
    expect(axeFindings([violation])[0].detail).toBe('Contrast (1 element, first #b) | html: <div class="x">Cook</div> | why: Element has insufficient color contrast of 4.01');
  });
});
