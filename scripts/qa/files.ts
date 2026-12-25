/**
 * Reads a file that may not exist yet (the first round has no ledger). One read, no prior
 * existence check: a check followed by a read or write is a file-system race (CodeQL
 * js/file-system-race, PR 99).
 */
import fs from 'node:fs';

export function readIfPresent(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}
