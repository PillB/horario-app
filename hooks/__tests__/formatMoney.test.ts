/** CHG-124: money on the labor cost card. */
import { formatMoney } from '../useLocale';

describe('formatMoney', () => {
  it('writes soles as S/ with the language separators', () => {
    expect(formatMoney(1234.5, 'PEN', 'en')).toBe('S/ 1,234.50');
    // Spanish is es-MX here, which writes a decimal point, as Peru does.
    expect(formatMoney(1234.5, 'PEN', 'es')).toBe('S/ 1,234.50');
    expect(formatMoney(75, 'PEN', 'de')).toBe('S/ 75,00');
  });
  it('uses Intl currency style for other currencies', () => {
    expect(formatMoney(1040, 'USD', 'en')).toBe('$1,040.00');
  });
  it('falls back to the amount and code for a code Intl refuses', () => {
    expect(formatMoney(5, 'NOT-A-CODE', 'en')).toBe('5.00 NOT-A-CODE');
  });
});
