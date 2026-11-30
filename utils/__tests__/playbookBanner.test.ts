/**
 * CHG-110: one banner after a playbook import says what was saved and what the
 * server skipped because the account already had it.
 */
import { en } from '@/locales/en';
import { playbookBanner } from '../playbookBanner';

const t = (path: string, params?: Record<string, string>): string => {
  const value = path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], en);
  return String(value).replace(/\{(\w+)\}/g, (_: string, k: string) => params?.[k] ?? `{${k}}`);
};
const row = (outcome: 'added' | 'already_saved' | 'duplicate', name: string) => ({ outcome, template: { name } });

describe('playbookBanner', () => {
  it('counts the saved templates', () => {
    expect(playbookBanner([row('added', 'Morning Prep'), row('added', 'Floor Open'), row('added', 'Lunch Rush')], t))
      .toEqual({ text: '3 templates saved.', added: 3 });
    expect(playbookBanner([row('added', 'Morning Prep')], t)).toEqual({ text: '"Morning Prep" template saved.', added: 1 });
  });

  it('names the templates the account already had, in the same banner', () => {
    expect(playbookBanner([row('duplicate', 'Morning Prep'), row('added', 'Floor Open'), row('added', 'Lunch Rush')], t)).toEqual({
      text: '2 templates saved. Already in your templates, so not added again: "Morning Prep".',
      added: 2,
    });
  });

  it('says nothing was added when every template was already there', () => {
    expect(playbookBanner([row('duplicate', 'Morning Prep'), row('duplicate', 'Floor Open')], t)).toEqual({
      text: 'Already in your templates, nothing added: "Morning Prep", "Floor Open".',
      added: 0,
    });
  });

  it('counts a retry of a save whose answer was lost as saved', () => {
    expect(playbookBanner([row('already_saved', 'Morning Prep'), row('already_saved', 'Floor Open')], t)).toEqual({ text: '2 templates saved.', added: 2 });
  });
});
