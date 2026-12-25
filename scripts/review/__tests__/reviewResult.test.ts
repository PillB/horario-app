/**
 * The reviewer-result parser (CHG-166): a broken, missing or off-card review
 * must never read as approval. The expected outcomes are written out here,
 * never read from the parser's own constants.
 *
 * @jest-environment node
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

type Card = Record<string, string>;
type Parsed = { ok: boolean; reason?: string; verdict?: string; findings?: string[] };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { parseVerdict, combineRuns } = require('../reviewResult.js') as {
  parseVerdict: (t: string) => Parsed;
  combineRuns: (t: string[], c?: Card) => { outcome: string; reasons: string[] };
};

const CARD: Card = { role: 'SEC', gate: 'G3b', artifact: '8175908', 'prompt-version': '1.0' };
const block = (verdict: string, extra = '', findings: string[] = [], card = CARD) =>
  [
    'notes the reviewer wrote first', 'REVIEW-RESULT v1', `role: ${card.role}`, `gate: ${card.gate}`,
    `artifact: ${card.artifact}`, `prompt-version: ${card['prompt-version']}`, `verdict: ${verdict}`, extra,
    `findings: ${findings.length}`, ...findings, 'END-REVIEW-RESULT',
  ].filter(Boolean).join('\n');
const F = '- [in-scope] high | lockfile pinned (bug bar 3) | package.json:12 adds ^ | pin the version';
const VETO = block('VETO', 'scope: bug bar 3', [F]);

describe('parseVerdict', () => {
  it('reads a well-formed result, CRLF line endings included', () => {
    expect(parseVerdict(block('APPROVE'))).toMatchObject({ ok: true, verdict: 'APPROVE', findings: [] });
    expect(parseVerdict(VETO)).toMatchObject({ ok: true, verdict: 'VETO', findings: [F] });
    expect(parseVerdict(VETO.replace(/\n/g, '\r\n') + '\r\n').ok).toBe(true);
  });

  it.each([
    ['an empty answer', '', /0 result blocks/],
    ['two blocks', `${block('APPROVE')}\n${block('APPROVE')}`, /2 result blocks/],
    ['text after the block', `${block('APPROVE')}\nverdict: APPROVE`, /text after/],
    ['a repeated key', VETO.replace('findings: 1', 'verdict: APPROVE\nfindings: 1'), /repeated key "verdict"/],
    ['an unknown verdict', block('LGTM'), /unknown verdict/],
    ['a veto without a scope', block('VETO', '', [F]), /VETO needs a scope/],
    ['a veto on an out-of-scope finding', block('VETO', 'scope: x', [F.replace('in-scope', 'out-of-scope')]), /VETO needs .* in-scope finding/],
    ['a branch name in place of a commit', block('APPROVE').replace('8175908', 'main'), /not a commit SHA/],
    ['a count that does not match', block('APPROVE').replace('findings: 0', 'findings: 2'), /findings says 2, lists 0/],
    ['a finding without evidence', block('APPROVE', '', ['- [in-scope] high | no evidence']), /bad finding line/],
    ['an unknown severity', block('APPROVE', '', [F.replace('high', 'blocker')]), /bad finding line/],
    ['an unknown scope mark', block('APPROVE', '', [F.replace('in-scope', 'maybe')]), /bad finding line/],
    ...['role', 'gate', 'artifact', 'prompt-version', 'verdict', 'findings'].map(
      (key): [string, string, RegExp] => [`no ${key}`, block('APPROVE').replace(new RegExp(`^${key}: .*\\n`, 'm'), ''), new RegExp(`missing ${key}`)],
    ),
  ])('refuses %s, with the reason', (_name, text, reason) => {
    const r = parseVerdict(text);
    expect(r).toEqual({ ok: false, reason: expect.stringMatching(reason) });
  });
});

describe('combineRuns', () => {
  it('approves only when every run parses, matches the card and approves', () => {
    expect(combineRuns([block('APPROVE'), block('APPROVE'), block('APPROVE')], CARD)).toEqual({ outcome: 'APPROVE', reasons: [] });
    expect(combineRuns([], CARD).outcome).toBe('NOT REVIEWED');
    expect(combineRuns([block('APPROVE'), 'timed out'], CARD).outcome).toBe('NOT REVIEWED');
    expect(() => combineRuns([block('APPROVE')])).toThrow(/card needs/);
  });

  it.each([['role', 'QRE'], ['gate', 'G1'], ['artifact', 'abcdef1'], ['prompt-version', '0.9']])(
    'does not count a run whose %s is not the card’s',
    (key, value) => {
      expect(combineRuns([block('APPROVE', '', [], { ...CARD, [key]: value })], CARD).outcome).toBe('NOT REVIEWED');
    },
  );

  it('sends one vetoing run to verification, whatever the others say', () => {
    expect(combineRuns([block('APPROVE'), VETO, block('APPROVE')], CARD).outcome).toBe('VERIFY VETO');
    expect(combineRuns([VETO, ''], CARD).outcome).toBe('VERIFY VETO');
  });

  it('takes the most severe verdict when runs disagree, and says that they did', () => {
    expect(combineRuns([block('APPROVE'), block('ADVICE ONLY')], CARD)).toEqual({
      outcome: 'ADVICE ONLY', reasons: ['runs disagree: the most severe verdict stands'],
    });
    expect(combineRuns([block('ADVICE ONLY'), block('APPROVE WITH CHANGES'), block('APPROVE')], CARD).outcome).toBe('APPROVE WITH CHANGES');
  });

  it('never lets an in-scope finding pass as a plain approval', () => {
    expect(combineRuns([block('APPROVE', '', [F])], CARD).outcome).toBe('APPROVE WITH CHANGES');
    expect(combineRuns([block('APPROVE', '', [F.replace('in-scope', 'out-of-scope')])], CARD).outcome).toBe('APPROVE');
  });
});

describe('the command', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-result-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = (text: string) => {
    fs.writeFileSync(path.join(dir, 'card.json'), JSON.stringify(CARD));
    fs.writeFileSync(path.join(dir, 'run.txt'), text);
    return spawnSync(process.execPath, [path.join(__dirname, '..', 'reviewResult.js'), path.join(dir, 'card.json'), path.join(dir, 'run.txt')], { encoding: 'utf8' });
  };

  it('exits 0 for an approval and 1 for a veto or a review that did not parse', () => {
    expect(run(block('APPROVE'))).toMatchObject({ status: 0, stdout: 'SEC at G3b on 8175908: APPROVE\n' });
    expect(run(VETO).status).toBe(1);
    expect(run('looks good to me')).toMatchObject({ status: 1, stdout: expect.stringContaining('0 result blocks') });
  });
});
