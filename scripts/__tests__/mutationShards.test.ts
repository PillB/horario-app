/**
 * CHG-144: the weekly mutation run on the labor engine and the assigner is split into shards
 * that each fit the 90-minute job limit, and scored together. Before, one job needed about
 * 3.7 hours, was stopped at 90 minutes, and a stopped job opened no issue.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const shardsModule = require('../ci/mutationShards.js') as {
  cutRanges: (lines: string[], parts: number) => [number, number][];
  shards: (config?: { mutate: string[] }, read?: (file: string) => string) => string[][];
  score: (reports: unknown[]) => { detected: number; undetected: number; score: number; survivedByFile: Record<string, number> };
  startsTopLevel: (line: string) => boolean;
  SPLIT: Record<string, number>;
  MEASURED_MINUTES: Record<string, [number, number, number][]>;
  SHARD_BUDGET_MINUTES: number;
  estimateMinutes: (pattern: string, read?: (file: string) => string) => number;
  main: (argv: string[]) => number;
};
const { cutRanges, shards, score, startsTopLevel, SPLIT, MEASURED_MINUTES, SHARD_BUDGET_MINUTES, estimateMinutes, main } = shardsModule;

const ROOT = path.join(__dirname, '..', '..');
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'stryker.core.config.json'), 'utf8')) as { mutate: string[]; thresholds: { break: number } };
const yaml = jest.requireActual<{ load: (text: string) => unknown }>('js-yaml');

describe('cutRanges', () => {
  it('moves each cut down to the next top-level statement, so no statement is split', () => {
    const lines = [
      'import x from "y";', // 1
      'export function a() {', // 2
      '  return 1;', // 3
      '}', // 4
      '', // 5
      'const b = () => {', // 6
      '  return 2;', // 7
      '};', // 8
      'export type C = number;', // 9
      '// end', // 10
    ];
    // Targets at line index 5 (line 6) and 7 (line 8, inside b): the second cut moves to line 9.
    expect(cutRanges(lines, 2)).toEqual([[1, 5], [6, 10]]);
    expect(cutRanges(lines, 3)).toEqual([[1, 5], [6, 8], [9, 10]]);
  });

  it('returns one range when there is nothing to cut at', () => {
    expect(cutRanges(['{', '  a: 1,', '}'], 3)).toEqual([[1, 3]]);
  });
});

describe('shards of stryker.core.config.json', () => {
  const list = shards();

  it('covers every mutated file, and a split file from its first line to its last without gaps', () => {
    const covered = new Set(list.flat().map((p) => p.replace(/:\d+-\d+$/, '')));
    expect([...covered].sort()).toEqual([...config.mutate].sort());
    for (const [file, parts] of Object.entries(SPLIT)) {
      const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
      const ranges = list.flat().filter((p) => p.startsWith(`${file}:`)).map((p) => p.slice(file.length + 1).split('-').map(Number));
      expect([file, ranges.length]).toEqual([file, parts]);
      expect(ranges[0][0]).toBe(1);
      expect(ranges.at(-1)![1]).toBe(lines.length);
      for (let i = 1; i < ranges.length; i++) {
        expect([file, ranges[i][0]]).toEqual([file, ranges[i - 1][1] + 1]);
        // A cut sits on a top-level statement: Stryker keeps only mutants inside a range.
        expect([file, ranges[i][0], startsTopLevel(lines[ranges[i][0] - 1])]).toEqual([file, ranges[i][0], true]);
      }
    }
  });

  // 2026-12-21: shiftAssigner.ts was one shard, needed about 105 minutes and was stopped at the
  // 90-minute job limit (issue 94). 2026-12-22: cut by lines into 3, its middle third held 313 of
  // 566 mutants and took 67 minutes, over the budget, so estimates now use measured line ranges.
  it('estimates every shard under the job budget from the measured minutes per line range', () => {
    expect(Object.keys(MEASURED_MINUTES).sort()).toEqual([...config.mutate].sort());
    const over = list.flat()
      .map((pattern) => [pattern, Math.round(estimateMinutes(pattern))] as const)
      .filter(([, minutes]) => minutes > SHARD_BUDGET_MINUTES)
      .map(([pattern, minutes]) => `${pattern}: about ${minutes} min`);
    expect(over).toEqual([]);
  });
});

describe('estimateMinutes', () => {
  const file = Array.from({ length: 100 }, () => 'x').join('\n'); // 100 lines
  const read = () => file;
  it('adds each measured range in proportion to the lines the shard covers', () => {
    // services/shiftAssigner.ts is measured as 6 min (1-263), 67 (264-515), 52 (516-769).
    expect(estimateMinutes('services/shiftAssigner.ts:264-515')).toBeCloseTo(67);
    expect(estimateMinutes('services/shiftAssigner.ts:1-263')).toBeCloseTo(6);
    // Half of the dense range and none of the others.
    expect(estimateMinutes('services/shiftAssigner.ts:264-389')).toBeCloseTo(67 * 126 / 252);
    // A whole-file pattern sums every range; a file with no measurement estimates 0.
    expect(estimateMinutes('services/labor/overrides.ts', read)).toBeCloseTo(3);
    expect(estimateMinutes('services/unmeasured.ts', read)).toBe(0);
  });
});

describe('score', () => {
  const report = (file: string, statuses: string[]) => ({ files: { [file]: { mutants: statuses.map((status, id) => ({ id: String(id), status })) } } });

  it("is Stryker's score: (killed + timeout) / (killed + timeout + survived + no coverage)", () => {
    // Hand count: detected 3 + 1 = 4, undetected 1 + 1 = 2, ignored and compile errors left out: 4 / 6.
    const result = score([
      report('a.ts', ['Killed', 'Killed', 'Survived', 'Ignored']),
      report('b.ts', ['Killed', 'Timeout', 'NoCoverage', 'CompileError', 'RuntimeError']),
    ]);
    expect(result).toEqual({ detected: 4, undetected: 2, score: (100 * 4) / 6, survivedByFile: { 'a.ts': 1, 'b.ts': 1 } });
  });
});

describe('score command', () => {
  const writeShards = (dir: string, count: number, statuses: string[]) => {
    for (let i = 0; i < count; i++) {
      // As actions/download-artifact lays them out: one folder per artifact.
      const sub = path.join(dir, `mutation-core-shard-${i}`);
      fs.mkdirSync(sub, { recursive: true });
      fs.writeFileSync(path.join(sub, `shard-${i}.json`), JSON.stringify({ files: { [`f${i}.ts`]: { mutants: statuses.map((status) => ({ status })) } } }));
    }
  };
  let log: jest.SpyInstance;
  beforeEach(() => { log = jest.spyOn(console, 'log').mockImplementation(() => undefined); });
  afterEach(() => log.mockRestore());

  it('fails, naming the cause, when a shard left no report (stopped at its time limit)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shards-'));
    writeShards(dir, shards().length - 1, ['Killed']);
    expect(main(['score', dir])).toBe(1);
    expect(log.mock.calls.flat().join('\n')).toMatch(new RegExp(`${shards().length - 1} of ${shards().length} shard reports found[\\s\\S]*did not finish`));
  });

  it('passes at or above the break score and fails below it', () => {
    const above = fs.mkdtempSync(path.join(os.tmpdir(), 'shards-'));
    writeShards(above, shards().length, ['Killed', 'Killed', 'Killed', 'Survived']); // 75 %
    expect(main(['score', above])).toBe(config.thresholds.break <= 75 ? 0 : 1);
    const below = fs.mkdtempSync(path.join(os.tmpdir(), 'shards-'));
    writeShards(below, shards().length, ['Killed', 'Survived']); // 50 %
    expect(main(['score', below])).toBe(1);
    expect(log.mock.calls.flat().join('\n')).toContain('Below the break score');
  });
});

describe('mutation-core.yml', () => {
  type Job = { needs?: string; if?: string; 'timeout-minutes'?: number; strategy?: { matrix: { shard: string } }; steps: { run?: string; uses?: string; env?: Record<string, string>; if?: string }[] };
  const workflow = yaml.load(fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'mutation-core.yml'), 'utf8')) as { jobs: Record<string, Job> };

  it('runs one job per shard from the script, and scores and reports even when a shard failed or stopped', () => {
    const { plan, shard, score: scoreJob } = workflow.jobs;
    expect(plan.steps.some((s) => (s.run ?? '').includes('node scripts/ci/mutationShards.js matrix'))).toBe(true);
    expect(shard.strategy?.matrix.shard).toBe('${{ fromJSON(needs.plan.outputs.shards) }}');
    expect(shard.steps.find((s) => (s.run ?? '').includes('stryker.core.shard.config.mjs'))?.env?.MUTATION_SHARD).toBe('${{ matrix.shard }}');
    expect(scoreJob.needs).toBe('shard');
    expect(scoreJob.if).toBe('always()');
    expect(scoreJob.steps.some((s) => (s.run ?? '').includes('node scripts/ci/mutationShards.js score'))).toBe(true);
    const issue = scoreJob.steps.find((s) => (s.run ?? '').includes('checkIssue.js --check mutation-core'));
    expect(issue?.if).toBe('always()');
  });
});
