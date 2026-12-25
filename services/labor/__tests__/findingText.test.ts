/**
 * Labor findings in the user's language (CHG-156). The 2026-12-25 walkthrough showed
 * "6 h above the 8 h limit is overtime." and the refrigerio warnings in English on a Spanish
 * screen. Every finding that carries a `text` key must read exactly like the engine's English
 * sentence once rendered with the English locale (so the key and the engine cannot drift),
 * and must have a Spanish translation.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import { findingText } from '@/components/scheduler/CompliancePanel';
import { en } from '@/locales/en';
import { es } from '@/locales/es';
import { evaluateShifts } from '../engine';
import type { Finding, LaborShift } from '../types';
import { zonedShiftSpan } from '@/utils/zonedTime';

const lookup = (dict: unknown) => (key: string, params?: Record<string, string>) => {
  const value = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], dict);
  if (typeof value !== 'string') return '';
  return value.replace(/\{(\w+)\}/g, (_, name: string) => params?.[name] ?? `{${name}}`);
};

const shift = (id: string, date: string, start: string, end: string): LaborShift => ({
  id, ...zonedShiftSpan(date, start, end, 'America/Lima'), breaks: [],
});

/** The café of the walkthrough: one barista on both shifts of a day, then a 7-day week. */
const findingsFor = (): Finding[] => {
  const days = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'];
  const shifts = [
    shift('am', '2026-12-26', '07:00', '14:00'),
    shift('pm', '2026-12-26', '14:00', '21:00'),
    ...days.filter((d) => d !== '2026-12-26').map((d) => shift(`d-${d}`, d, '07:00', '17:00')),
  ];
  return evaluateShifts({ jurisdiction: 'PE', timeZone: 'America/Lima' }, { id: 'lucia' }, shifts).findings;
};

describe('labor finding text', () => {
  const findings = findingsFor();
  const keyed = findings.filter((f) => f.text);

  it('the Peru week produces keyed findings for overtime, rest and breaks', () => {
    expect([...new Set(keyed.map((f) => f.text!.key))].sort()).toEqual(expect.arrayContaining(['breakWorked', 'dailyOvertime', 'restUnverified']));
  });

  it('in English, each key renders the engine’s own sentence', () => {
    const mismatched = keyed.filter((f) => findingText(f, lookup(en)) !== f.message).map((f) => [f.text!.key, findingText(f, lookup(en)), f.message]);
    expect(mismatched).toEqual([]);
  });

  it('in Spanish, every keyed finding is translated and no placeholder is left', () => {
    const untranslated = keyed.filter((f) => {
      const text = findingText(f, lookup(es));
      return text === f.message || /\{\w+\}/.test(text);
    }).map((f) => f.text!.key);
    expect(untranslated).toEqual([]);
    expect(findingText(keyed.find((f) => f.text!.key === 'dailyOvertime' && f.shiftIds.includes('am'))!, lookup(es))).toBe('6 h por encima del límite de 8 h son sobretiempo.');
  });

  it('Christmas is named in Spanish with its hours and pay (CHG-160 on top of CHG-156)', () => {
    const christmas = findings.find((f) => f.rule === 'holiday.work')!;
    expect(findingText(christmas, lookup(es))).toBe('10 h en Navidad (2026-12-25), feriado: se paga a 2×, salvo que se dé un descanso sustitutorio.');
  });

  it('every key the engine can emit exists in English and Spanish', () => {
    const engineSource = readFileSync(join(__dirname, '../engine.ts'), 'utf8');
    const keys = [...engineSource.matchAll(/key: (?:span \? )?'(\w+)'(?: : '(\w+)')?/g)].flatMap((m) => [m[1], m[2]].filter(Boolean));
    expect(keys.length).toBeGreaterThanOrEqual(10);
    const missing = keys.filter((k) => !lookup(en)(`compliance.finding.${k}`) || !lookup(es)(`compliance.finding.${k}`));
    expect(missing).toEqual([]);
  });

  it('a finding without a key keeps the English sentence', () => {
    expect(findingText({ message: 'Night workers may not work overtime.' }, lookup(es))).toBe('Night workers may not work overtime.');
  });
});
