/**
 * The mutation job's PR filter (scripts/ci/mutationScope.js, CHG-130): it may skip Stryker only
 * when the PR cannot change the mutation score, and must run it whenever it cannot tell.
 */
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

type Verdict = { run: boolean; reason: string };
type FakeResponse = { ok: boolean; status: number; json: () => Promise<unknown>; text: () => Promise<string> };
type FakeFetch = (url: string, init: { headers: Record<string, string> }) => Promise<FakeResponse>;
type ScopeModule = {
  decide: (input: { changed: string[]; mutatedTests: string[]; relatedTests: string[] }) => Verdict;
  pushBase: (input: { green: string[]; head: string; isAncestor: (sha: string) => boolean }) => { base: string } | { base: null; reason: string };
  greenCommits: (options: { repo?: string; token?: string; branch?: string; fetchImpl: FakeFetch }) => Promise<string[]>;
  sinceLastGreen: (env: Record<string, string>, fetchImpl: FakeFetch) => Promise<Verdict>;
  CONFIG_FILES: string[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const scope = require('../ci/mutationScope.js') as ScopeModule;

/** A GitHub API stand-in that answers the runs listing with these head commits and records the calls. */
function fakeRuns(heads: string[], status = 200) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchImpl: FakeFetch = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const body = status === 200 ? { workflow_runs: heads.map((head_sha) => ({ head_sha })) } : { message: 'Resource not accessible by integration' };
    return { ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body, null, 2) };
  };
  return { fetchImpl, calls };
}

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

describe('pushBase (a push to main is measured since the last green main commit, CHG-133)', () => {
  const history = ['c3', 'c2', 'c1'];
  const isAncestor = (sha: string) => history.includes(sha);

  it('takes the newest green commit that is an ancestor of the pushed commit', () => {
    expect(scope.pushBase({ green: ['x9', 'c2', 'c1'], head: 'c4', isAncestor })).toEqual({ base: 'c2' });
  });

  it('never takes the pushed commit itself, so re-running a green commit measures it again', () => {
    expect(scope.pushBase({ green: ['c4', 'c1'], head: 'c4', isAncestor: (sha) => sha === 'c4' || isAncestor(sha) })).toEqual({ base: 'c1' });
  });

  it('gives no base, with the reason, when nothing green is an ancestor or nothing is green', () => {
    expect(scope.pushBase({ green: ['x9'], head: 'c4', isAncestor })).toEqual({ base: null, reason: 'none of the 1 recent green commits is an ancestor of c4' });
    expect(scope.pushBase({ green: [], head: 'c4', isAncestor })).toEqual({ base: null, reason: 'no earlier green CI run on this branch' });
  });
});

describe('greenCommits', () => {
  it('lists the successful push runs of ci.yml on the branch, authenticated, newest first', async () => {
    const { fetchImpl, calls } = fakeRuns(['aaa', 'bbb']);
    await expect(scope.greenCommits({ repo: 'o/r', token: 't0k', branch: 'main', fetchImpl })).resolves.toEqual(['aaa', 'bbb']);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.github.com/repos/o/r/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=30');
    expect(calls[0].headers.authorization).toBe('Bearer t0k');
  });

  it('fails with the route, the status and the answer on one line when GitHub refuses', async () => {
    const { fetchImpl } = fakeRuns([], 403);
    await expect(scope.greenCommits({ repo: 'o/r', token: 't', fetchImpl })).rejects.toThrow(
      'GitHub GET /repos/o/r/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=30 answered 403: { "message": "Resource not accessible by integration" }',
    );
  });

  it('refuses to guess without a repository or token', async () => {
    const { fetchImpl, calls } = fakeRuns(['aaa']);
    await expect(scope.greenCommits({ repo: 'o/r', fetchImpl })).rejects.toThrow('GITHUB_REPOSITORY and GITHUB_TOKEN are needed');
    expect(calls).toHaveLength(0);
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

  it('on a push, skips when nothing since the last green commit reaches the mutation tests, and runs when something does', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mscope-push-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const commit = (message: string) => git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', message);
    execFileSync('git', ['worktree', 'add', '--detach', dir, 'HEAD'], { cwd: ROOT, stdio: 'ignore' });
    try {
      fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
      fs.copyFileSync(SCRIPT, path.join(dir, 'scripts', 'ci', 'mutationScope.js'));
      // On a clean checkout the copy equals HEAD, so add a line: the commit needs a
      // real change, and the older-base case below needs a configuration change to see
      // (Codex review on PR 81).
      fs.appendFileSync(path.join(dir, 'scripts', 'ci', 'mutationScope.js'), '\n// fixture: a configuration change for the push-scope test\n');
      git('add', 'scripts/ci/mutationScope.js');
      commit('script under test');
      const green = git('rev-parse', 'HEAD');
      fs.writeFileSync(path.join(dir, 'docs', 'mutation-scope-probe.md'), 'docs only\n');
      git('add', 'docs/mutation-scope-probe.md');
      commit('docs only');
      // The copy in the worktree, which finds that repository from its own folder.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const copy = require(path.join(dir, 'scripts', 'ci', 'mutationScope.js')) as ScopeModule;
      const env = { GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't', GITHUB_REF_NAME: 'main', GITHUB_SHA: git('rev-parse', 'HEAD') };

      const docsOnly = await copy.sinceLastGreen(env, fakeRuns([green]).fetchImpl);
      expect(docsOnly).toEqual({ run: false, reason: `since the last green commit ${green.slice(0, 7)}: none of the 1 changed files is loaded by the mutation tests` });

      // The green run was cancelled away: the commit before it is the base, so the script commit is measured.
      const olderBase = await copy.sinceLastGreen(env, fakeRuns(['f'.repeat(40), git('rev-parse', `${green}~1`)]).fetchImpl);
      expect(olderBase.run).toBe(true);
      expect(olderBase.reason).toContain('configuration changed: scripts/ci/mutationScope.js');

      fs.appendFileSync(path.join(dir, 'services', 'forecasting', 'models.ts'), '\n');
      git('add', 'services/forecasting/models.ts');
      commit('touch a mutated module');
      const reaching = await copy.sinceLastGreen({ ...env, GITHUB_SHA: git('rev-parse', 'HEAD') }, fakeRuns([green]).fetchImpl);
      expect(reaching.run).toBe(true);
      expect(reaching.reason).toMatch(/^since the last green commit [0-9a-f]{7}: changes reach the mutation tests: /);

      const noGreen = await copy.sinceLastGreen(env, fakeRuns(['f'.repeat(40)]).fetchImpl);
      expect(noGreen).toEqual({ run: true, reason: `none of the 1 recent green commits is an ancestor of ${env.GITHUB_SHA}, so nothing can be ruled out` });
    } finally {
      execFileSync('git', ['worktree', 'remove', '--force', dir], { cwd: ROOT, stdio: 'ignore' });
    }
  }, 180_000);

  it('runs on a push (no base commit)', () => {
    expect(execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8' })).toContain('runs. no base commit given');
  });
});
