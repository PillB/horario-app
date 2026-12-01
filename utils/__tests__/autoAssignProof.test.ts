import { shortfallProof } from '../autoAssignProof';

describe('shortfallProof (CHG-113)', () => {
  it('is proven when the run filled exactly the proven maximum', () => {
    expect(shortfallProof(42, 42)).toEqual({ kind: 'proven' });
    expect(shortfallProof(0, 0)).toEqual({ kind: 'proven' });
  });

  it('is open, with how many more might fit, when the bound is higher', () => {
    expect(shortfallProof(40, 43)).toEqual({ kind: 'open', more: 3 });
  });

  it('claims nothing without a bound, or with a bound below what was filled (a solver error)', () => {
    expect(shortfallProof(5, undefined)).toBeNull();
    expect(shortfallProof(5, Number.NaN)).toBeNull();
    expect(shortfallProof(5, 4)).toBeNull();
  });
});
