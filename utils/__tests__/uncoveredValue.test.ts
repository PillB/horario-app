import { accountCurrency, parseUncoveredValue, uncoveredMoney, validateUncoveredValue } from '@/utils/uncoveredValue';

describe('accountCurrency (CHG-147)', () => {
  it('is the labor pack currency shared by every location', () => {
    expect(accountCurrency([{ jurisdictionCode: 'PE' }])).toBe('PEN');
    expect(accountCurrency([{ jurisdictionCode: 'PE' }, { jurisdictionCode: 'PE' }])).toBe('PEN');
  });
  it('is null with no location, or with locations in two currencies', () => {
    expect(accountCurrency([])).toBeNull();
    expect(accountCurrency([{ jurisdictionCode: 'PE' }, { jurisdictionCode: 'MX' }])).toBeNull();
  });
});

describe('validateUncoveredValue', () => {
  it.each([
    [null, null],
    [0.01, 0.01],
    [325, 325],
    [1_000_000, 1_000_000],
  ])('accepts %p', (input, value) => {
    expect(validateUncoveredValue(input)).toEqual({ ok: true, value });
  });
  // 150.55 * 100 === 15055.000000000002 in binary floating point; an exact comparison refused these.
  it.each([150.55, 325.1, 1.1, 0.29, 999_999.99])('accepts %p, whose cents are not exact in binary', (input) => {
    expect(validateUncoveredValue(input)).toEqual({ ok: true, value: input });
  });
  it('parses "150,55" to a value the server accepts', () => {
    expect(parseUncoveredValue('150,55')).toBe(150.55);
  });
  it.each([0, -1, 1_000_000.01, 1.005, Number.NaN, Infinity, '325', undefined])('refuses %p', (input) => {
    expect(validateUncoveredValue(input).ok).toBe(false);
  });
});

describe('parseUncoveredValue', () => {
  it.each([
    ['325', 325],
    [' 325.5 ', 325.5],
    ['325,50', 325.5],
    ['1,250', 1250],
    ['1.250', 1250],
    ['1.250,5', 1250.5],
    ['1,250.75', 1250.75],
  ])('reads %p as %p', (text, value) => {
    expect(parseUncoveredValue(text)).toBe(value);
  });
  it.each(['', 'abc', '-5', '0', '12.345.678,999', '2000000', 'S/ 100'])('refuses %p', (text) => {
    expect(parseUncoveredValue(text)).toBeNull();
  });
});

describe('uncoveredMoney', () => {
  const pen = { value: 150, currency: 'PEN' };
  it('multiplies the count by the business\'s own value', () => {
    expect(uncoveredMoney(13, pen, 'PEN')).toEqual({ amount: 1950, currency: 'PEN', perPosition: 150 });
    expect(uncoveredMoney(3, { value: 0.1, currency: 'PEN' }, 'PEN')).toEqual({ amount: 0.3, currency: 'PEN', perPosition: 0.1 });
  });
  it('is null without a value, or when the value is in another currency than the locations use now', () => {
    expect(uncoveredMoney(13, null, 'PEN')).toBeNull();
    expect(uncoveredMoney(13, { value: null, currency: null }, 'PEN')).toBeNull();
    expect(uncoveredMoney(13, pen, 'USD')).toBeNull();
    expect(uncoveredMoney(13, pen, null)).toBeNull();
  });
});
