/** CHG-124: hourly pay as typed and as sent to the proxy. */
import { HOURLY_RATE_MAX, parseHourlyRate, rateFromRow, validateWorkerPay } from '../workerPay';

describe('parseHourlyRate', () => {
  it.each([
    ['', null],
    ['  ', null],
    ['7', 7],
    ['7.5', 7.5],
    ['7,50', 7.5],
    ['7.1', 7.1],
    ['0', 0],
    [String(HOURLY_RATE_MAX), HOURLY_RATE_MAX],
    ['25000', 25000],
  ])('reads %p as %p', (input, value) => {
    expect(parseHourlyRate(input)).toEqual({ ok: true, value });
  });

  it.each([
    ['abc', 'RATE_INVALID'],
    ['-3', 'RATE_INVALID'],
    ['1,234.50', 'RATE_INVALID'],
    ['7.', 'RATE_INVALID'],
    ['7.125', 'RATE_DECIMALS'],
    [String(HOURLY_RATE_MAX + 1), 'RATE_RANGE'],
  ])('refuses %p with %s', (input, code) => {
    expect(parseHourlyRate(input)).toEqual({ ok: false, code });
  });
});

describe('validateWorkerPay', () => {
  it('leaves an absent rate out, so an edit keeps the stored one', () => {
    expect(validateWorkerPay({})).toEqual({ ok: true, values: {} });
  });
  it('clears with null', () => {
    expect(validateWorkerPay({ hourlyRate: null })).toEqual({ ok: true, values: { hourlyRate: null } });
  });
  it('accepts a number with up to 2 decimals', () => {
    expect(validateWorkerPay({ hourlyRate: 12.35 })).toEqual({ ok: true, values: { hourlyRate: 12.35 } });
  });
  it.each([
    ['7.50', 'RATE_INVALID'],
    [Number.NaN, 'RATE_INVALID'],
    [-0.01, 'RATE_RANGE'],
    [0.001, 'RATE_DECIMALS'],
  ])('refuses %p (%s)', (hourlyRate, code) => {
    const r = validateWorkerPay({ hourlyRate });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe(code);
  });
});

describe('rateFromRow', () => {
  it('reads the string PostgREST sends for numeric, and null', () => {
    expect(rateFromRow('7.50')).toBe(7.5);
    expect(rateFromRow(8)).toBe(8);
    expect(rateFromRow(null)).toBeNull();
    expect(rateFromRow(undefined)).toBeNull();
    expect(rateFromRow('x')).toBeNull();
  });
});
