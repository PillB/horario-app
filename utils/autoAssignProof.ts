/**
 * What the solver proved about an auto-assign run's gaps (CHG-113). Pure.
 *
 * `coverageBound` is the MIP dual bound of the coverage stage: no schedule that keeps to
 * the hard rules (role, availability, days off, overlap, rest, hour limits) fills more
 * positions. When the run filled exactly that many, the gaps left are unavoidable with the
 * people and availability entered: no reshuffle closes them. When the bound is higher, the
 * solver stopped at its time limit and a better schedule may exist.
 */
export type ShortfallProof = { kind: 'proven' } | { kind: 'open'; more: number };

export function shortfallProof(filled: number, coverageBound: number | undefined): ShortfallProof | null {
  if (coverageBound === undefined || !Number.isFinite(coverageBound) || coverageBound < filled) return null;
  return coverageBound === filled ? { kind: 'proven' } : { kind: 'open', more: coverageBound - filled };
}
