/**
 * Names, roles and skills are one-line labels (QA round 2026-12-30). Before, any string with a
 * non-space character passed, so the server stored a name made only of a zero-width space
 * (an empty-looking row in every list) and a name with a right-to-left override, which shows
 * "\u202Eeman" as "name" in the app and in the week's WhatsApp text (Trojan Source,
 * CVE-2021-42574). A role with a hidden character never matches the template's role, so
 * auto-assign never picks that person and says no one has the role.
 */
import { labelProblem, validateShiftTemplateInput, validateWorkerInput } from '@/utils/schedulingValidation';
import { displayStringProblem } from '@/utils/sanitize';

const worker = (name: string, role = 'Cocinera', skills: string[] = []) => validateWorkerInput({ name, role, skills });

describe('labels: names, roles and skills', () => {
  it.each([
    ['zero-width space only', '\u200B'],
    ['soft hyphen and joiner only', '\u00AD\u200D'],
    ['combining mark only', '\u0301'],
  ])('refuses a name with no visible character (%s)', (_label, name) => {
    expect(labelProblem(name, 100)).toBe('invisible');
    expect(worker(name)).toEqual({ ok: false, error: 'name needs a visible letter or number' });
  });

  it.each([
    ['right-to-left override', '\u202Eeman'],
    ['left-to-right isolate', 'Ana\u2066x\u2069'],
    ['NUL', 'Ana\u0000Bad'],
    ['line break inside', 'Ana\nBea'],
    ['C1 control', 'Ana\u0085'],
  ])('refuses control or text-direction characters (%s)', (_label, name) => {
    expect(labelProblem(name, 100)).toBe('control');
    expect(worker(name)).toEqual({ ok: false, error: 'name contains control or text-direction characters' });
  });

  it('applies the same rule to roles, skills and template names', () => {
    expect(worker('Ana', 'Cook\u200B\u202E')).toEqual({ ok: false, error: 'role contains control or text-direction characters' });
    expect(worker('Ana', 'Cook', ['grill', '\u200B'])).toEqual({ ok: false, error: `skills must be up to 50 short strings` });
    expect(validateShiftTemplateInput({ name: '\u2060', role: 'Cook', startTime: '09:00', endTime: '17:00', coverage: 1 })).toEqual({
      ok: false,
      error: 'name needs a visible letter or number',
    });
  });

  it.each([
    ['accents', 'José Ñúñez'],
    ['an emoji built with a joiner', '👩‍🍳 Cocinera'],
    ['Arabic with a right-to-left mark', 'محمد\u200F'],
    ['Chinese', '王芳'],
    ['punctuation and an ampersand', "O'Brien & Co."],
    ['a zero-width joiner inside Devanagari', 'क्‍ष'],
  ])('keeps real names (%s)', (_label, name) => {
    expect(labelProblem(name, 100)).toBeNull();
    expect(worker(name)).toEqual({ ok: true, value: expect.objectContaining({ name: name.trim() }) });
  });

  it('keeps the old wording for a missing or too long name', () => {
    expect(worker('   ')).toEqual({ ok: false, error: 'name is required (max 100 chars)' });
    expect(worker('x'.repeat(101))).toEqual({ ok: false, error: 'name is required (max 100 chars)' });
    expect(labelProblem('x'.repeat(101), 100)).toBe('tooLong');
    expect(labelProblem(undefined, 100)).toBe('missing');
  });
});

describe('the worker form sees the same problems', () => {
  it('reports hidden text-direction characters and invisible names', () => {
    expect(displayStringProblem('\u202Eeman')).toBe('control');
    expect(displayStringProblem('\u200B')).toBe('invisible');
    expect(displayStringProblem('José')).toBeNull();
    expect(displayStringProblem('<b>')).toBe('html');
  });
});
