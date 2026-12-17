/**
 * Every PHASE_CONFIRMATIONS entry must name a dated value that exists in its pack, and a record
 * that exists in the repository (CHG-145). A typo in `path` or `from` would leave the real phase
 * unconfirmed; a confirmation that names a phase nobody encoded would claim a check that guards nothing.
 */
import fs from 'node:fs';
import path from 'node:path';

import { PACKS } from '../packs';
import { walkPack } from '../sourceDrift';
import { PHASE_CONFIRMATIONS } from '../sourceReview';

const ROOT = path.join(__dirname, '..', '..', '..');

describe.each(PHASE_CONFIRMATIONS.map((c) => [`${c.pack} › ${c.path} from ${c.from}`, c] as const))('confirmation %s', (_name, c) => {
  it('names a dated value of its pack that starts on that date', () => {
    const pack = PACKS[c.pack];
    expect(pack).toBeDefined();
    const starts = walkPack(c.pack, pack).dated.flat().filter((e) => e.path === c.path).map((e) => e.from);
    expect(starts).toContain(c.from);
  });

  it('points to a record file that exists, written on or before the phase starts', () => {
    const file = c.record.replace(/\s*\(.*\)$/, '');
    expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
    expect(c.confirmedOn <= c.from).toBe(true);
  });
});

it('finds a confirmation whose path has a typo (the check above is not vacuous)', () => {
  const starts = walkPack('BR', PACKS.BR).dated.flat().filter((e) => e.path === 'dailyOrdinaryMax.hourz').map((e) => e.from);
  expect(starts).not.toContain('2026-12-16');
});
