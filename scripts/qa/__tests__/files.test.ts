/** readIfPresent (CHG-153): absent file is null, other errors are not hidden. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { readIfPresent } from '../files';

describe('readIfPresent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-files-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('returns the text of a file, and null for a missing one', () => {
    const file = path.join(dir, 'ledger.jsonl');
    expect(readIfPresent(file)).toBeNull();
    fs.writeFileSync(file, '{"round":1}\n');
    expect(readIfPresent(file)).toBe('{"round":1}\n');
  });

  it('throws for any other failure, such as reading a directory', () => {
    expect(() => readIfPresent(dir)).toThrow(/EISDIR/);
  });
});
