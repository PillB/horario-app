import { labelInName } from '@/utils/labelInName';

describe('labelInName', () => {
  it('keeps a label that already contains the visible text, whatever the case, accents and punctuation', () => {
    expect(labelInName('Clock in', 'Clock in Ana for 2026-12-25')).toBe('Clock in Ana for 2026-12-25');
    expect(labelInName('Marcar entrada', 'MARCAR ENTRADA: Ana')).toBe('MARCAR ENTRADA: Ana');
    expect(labelInName('Créer', 'creer un compte')).toBe('creer un compte');
  });

  it('puts the visible text first when the label does not contain it', () => {
    expect(labelInName('Marcar entrada', 'Marcar la entrada de Ana')).toBe('Marcar entrada, Marcar la entrada de Ana');
    expect(labelInName('Create one free', 'Create account')).toBe('Create one free, Create account');
  });

  it('matches whole words only: "in" inside "sign" is not the visible "in"', () => {
    expect(labelInName('in', 'Sign up')).toBe('in, Sign up');
  });

  it('falls back to the visible text with no label, and to the label with no visible text', () => {
    expect(labelInName('Save', '')).toBe('Save');
    expect(labelInName('', 'Close dialog')).toBe('Close dialog');
    expect(labelInName('✓', 'Done')).toBe('Done');
  });
});
