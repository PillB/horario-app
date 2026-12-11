/**
 * The mutation job's PR filter (scripts/ci/mutationScope.js, CHG-130): it may skip Stryker only
 * when the PR cannot change the mutation score, and must run it whenever it cannot tell.
 */
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const scope = require('../ci/mutationScope.js') as {
  decide: (input: { changed: string[]; mutatedTests: string[]; relatedTests: string[] }) => { run: boolean; reason: string };
  CONFIG_FILES: string[];
};

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'ci', 'mutationScope.js');
const MUTATION_TESTS = ['services/forecasting/__tests__/selection.test.ts', 'utils/__tests__/autoAssignProof.test.ts'];

describe('decide', () => {
  it('skips when no changed file is loaded by the mutation tests', () => {
    const verdict = scope.decide({ changed: ['services/shiftAssigner.ts'], mutatedTests: MUTATION_TESTS, relatedTests: ['services/__tests__/shiftAssigner.test.ts'] });
    expect(verdict.run).toBe(false);
    expect(verdict.reason).toContain('1 changed files');
  });

  it('runs when a changed file reaches a mutation test, and names that test', () => {
    const verdict = scope.decide({ changed: ['services/forecasting/models.ts'], mutatedTests: MUTATION_TESTS, relatedTests: ['services/forecasting/__tests__/selection.test.ts', 'other.test.ts'] });
    expect(verdict).toEqual({ run: true, reason: 'changes reach the mutation tests: services/forecasting/__tests__/selection.test.ts' });
  });

  it('runs on any configuration change, even one no test loads', () => {
    for (const file of ['package-lock.json', 'stryker.config.json', '.github/workflows/ci.yml']) {
      const verdict = scope.decide({ changed: ['README.md', file], mutatedTests: MUTATION_TESTS, relatedTests: [] });
      expect(verdict.run).toBe(true);
      expect(verdict.reason).toContain(file);
    }
  });

  it('runs when the PR deletes or renames a file, whose former dependents cannot be traced', () => {
    const verdict = scope.decide({
      changed: ['services/forecasting/__tests__/selection.test.ts'],
      removed: ['services/forecasting/__tests__/selection.test.ts'],
      mutatedTests: MUTATION_TESTS.slice(1),
      relatedTests: [],
    });
    expect(verdict).toEqual({ run: true, reason: 'deleted or renamed files cannot be traced: services/forecasting/__tests__/selection.test.ts' });
  });

  it('runs when the mutated modules have no tests listed, since nothing can be ruled out', () => {
    expect(scope.decide({ changed: ['README.md'], mutatedTests: [], relatedTests: [] }).run).toBe(true);
  });
});

describe('the files that configure the run', () => {
  it('include the Jest config Stryker uses and Stryker\'s own config', () => {
    const stryker = JSON.parse(fs.readFileSync(path.join(ROOT, 'stryker.config.json'), 'utf8')) as { jest: { configFile: string } };
    expect(scope.CONFIG_FILES).toEqual(expect.arrayContaining(['stryker.config.json', stryker.jest.configFile]));
  });
});

describe('the command', () => {
  it('answers "run" with its reason when it cannot read the diff, and writes run=true for the workflow', () => {
    const output = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mscope-')), 'out');
    const printed = execFileSync(process.execPath, [SCRIPT, 'no-such-commit-0000'], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: output } });
    expect(printed).toMatch(/^Mutation job: runs\. could not decide \(/);
    expect(fs.readFileSync(output, 'utf8')).toBe('run=true\n');
  });

  it('runs for a commit that only deletes a mutation test (Codex review on PR 78)', () => {
    // A throwaway worktree with one commit that deletes a test the mutation run uses.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mscope-wt-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    execFileSync('git', ['worktree', 'add', '--detach', dir, 'HEAD'], { cwd: ROOT, stdio: 'ignore' });
    try {
      fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
      // The script under test, not the committed one (it finds the repository from its own folder).
      fs.copyFileSync(SCRIPT, path.join(dir, 'scripts', 'ci', 'mutationScope.js'));
      const victim = 'app/(tabs)/__tests__/schedulerMetrics.test.ts';
      git('rm', '-q', victim);
      git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'delete a mutation test');
      const printed = execFileSync(process.execPath, [path.join(dir, 'scripts', 'ci', 'mutationScope.js'), 'HEAD~1', 'HEAD'], { cwd: dir, encoding: 'utf8' });
      expect(printed).toBe(`Mutation job: runs. deleted or renamed files cannot be traced: ${victim}\n`);
    } finally {
      execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: ROOT, stdio: 'ignore' });
    }
  }, 60_000);

  it('runs on a push (no base commit)', () => {
    expect(execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8' })).toContain('runs. no base commit given');
  });
});
