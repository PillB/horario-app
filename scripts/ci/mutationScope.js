#!/usr/bin/env node
/**
 * Should this pull request run the mutation job? (CI audit, CHG-130)
 *
 * Stryker takes 35 to 45 minutes and holds one of the account's few concurrent runners, so on
 * a busy day every other job of every PR queued behind it. It now runs on a PR only when the PR
 * can change its result: a file that the mutated modules' tests load (found with Jest's own
 * dependency graph, `--findRelatedTests`), or a file that configures the run. When anything here
 * fails, the answer is "run".
 *
 * A push to main is measured the same way against the newest earlier main commit whose CI run
 * succeeded (CHG-133; until then every push ran it, 21 minutes each). A green run means the score
 * at that commit was measured, or was unchanged from an earlier green one, so the score stays
 * verified commit by commit. A run cancelled by the next push is not green, so its changes are
 * still measured by the next run.
 *
 *   node scripts/ci/mutationScope.js <base-sha> [head, default HEAD]
 *   node scripts/ci/mutationScope.js --since-last-green   (needs GITHUB_REPOSITORY, GITHUB_TOKEN)
 *
 * Prints the decision and its reason; with GITHUB_OUTPUT set, writes `run=true|false` there.
 */
/* global __dirname */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const STRYKER_CONFIG = 'stryker.config.json';
/** Files that change how the mutation run behaves, whatever the dependency graph says. */
const CONFIG_FILES = [
  STRYKER_CONFIG, 'jest.mutation.config.js', 'package.json', 'package-lock.json',
  'babel.config.js', 'tsconfig.json', '.github/workflows/ci.yml', 'scripts/ci/mutationScope.js',
  '.github/actions/node-deps/action.yml',
];
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|json)$/;

/**
 * The decision, from plain data so it is testable.
 * @param {{ changed: string[], removed?: string[], mutatedTests: string[], relatedTests: string[] }} input
 *   changed: files the PR changes (relative paths); removed: source files the PR deletes (a
 *   rename counts as a delete of the old path); mutatedTests: tests of the mutated modules;
 *   relatedTests: tests that load any changed source file that still exists.
 * @returns {{ run: boolean, reason: string }}
 */
function decide({ changed, removed = [], mutatedTests, relatedTests }) {
  const config = changed.filter((f) => CONFIG_FILES.includes(f));
  if (config.length > 0) return { run: true, reason: `configuration changed: ${config.join(', ')}` };
  // A deleted file is gone from the dependency graph, so who loaded it cannot be traced: a PR that
  // deletes a mutation test would otherwise skip the run that measures the lower score.
  if (removed.length > 0) return { run: true, reason: `deleted or renamed files cannot be traced: ${removed.join(', ')}` };
  if (mutatedTests.length === 0) return { run: true, reason: 'no tests found for the mutated modules, so nothing can be ruled out' };
  const mutated = new Set(mutatedTests);
  const shared = [...new Set(relatedTests)].filter((t) => mutated.has(t));
  if (shared.length > 0) return { run: true, reason: `changes reach the mutation tests: ${shared.join(', ')}` };
  return { run: false, reason: `none of the ${changed.length} changed files is loaded by the mutation tests` };
}

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });

/** Tests (relative paths) that load any of `files`, per the mutation run's Jest config. */
function relatedTests(files) {
  if (files.length === 0) return [];
  const out = execFileSync(
    process.execPath,
    [require.resolve('jest/bin/jest', { paths: [ROOT] }), '-c', 'jest.mutation.config.js', '--listTests', '--findRelatedTests', ...files],
    { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  return out.split('\n').map((l) => l.trim()).filter(Boolean).map((abs) => path.relative(ROOT, abs));
}

function main(base, head = 'HEAD') {
  if (!base) return { run: true, reason: 'no base commit given (not a pull request)' };
  // --no-renames lists a rename as the old path deleted and the new path added.
  const changed = git(['diff', '--name-only', '--no-renames', `${base}...${head}`]).split('\n').map((l) => l.trim()).filter(Boolean);
  const mutate = JSON.parse(fs.readFileSync(path.join(ROOT, STRYKER_CONFIG), 'utf8')).mutate;
  const sources = changed.filter((f) => SOURCE.test(f));
  const existing = sources.filter((f) => fs.existsSync(path.join(ROOT, f)));
  const removed = sources.filter((f) => !existing.includes(f));
  return decide({ changed, removed, mutatedTests: relatedTests(mutate), relatedTests: relatedTests(existing) });
}

/**
 * Head commits of the branch's successful push runs of the workflow, newest first.
 * @param {{ repo: string, token: string, branch?: string, workflow?: string, fetchImpl?: typeof fetch }} options
 * @returns {Promise<string[]>}
 */
async function greenCommits({ repo, token, branch = 'main', workflow = 'ci.yml', fetchImpl = fetch }) {
  if (!repo || !token) throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are needed to find the last green commit');
  const route = `/repos/${repo}/actions/workflows/${workflow}/runs?branch=${encodeURIComponent(branch)}&event=push&status=success&per_page=30`;
  const response = await fetchImpl(`https://api.github.com${route}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
  });
  if (!response.ok) throw new Error(`GitHub GET ${route} answered ${response.status}: ${(await response.text()).replace(/\s+/g, ' ').slice(0, 300)}`);
  const body = await response.json();
  return (body.workflow_runs ?? []).map((run) => run.head_sha).filter((sha) => typeof sha === 'string');
}

/**
 * The base to measure a push against: the newest green commit that is an ancestor of the pushed
 * commit (and not the pushed commit itself, so re-running a commit measures it).
 * @param {{ green: string[], head: string, isAncestor: (sha: string) => boolean }} input
 * @returns {{ base: string } | { base: null, reason: string }}
 */
function pushBase({ green, head, isAncestor }) {
  if (green.length === 0) return { base: null, reason: 'no earlier green CI run on this branch' };
  const base = green.find((sha) => sha !== head && isAncestor(sha));
  if (!base) return { base: null, reason: `none of the ${green.length} recent green commits is an ancestor of ${head}` };
  return { base };
}

async function sinceLastGreen(env = process.env, fetchImpl = fetch) {
  const head = git(['rev-parse', env.GITHUB_SHA || 'HEAD']).trim();
  const green = await greenCommits({ repo: env.GITHUB_REPOSITORY, token: env.GITHUB_TOKEN, branch: env.GITHUB_REF_NAME || 'main', fetchImpl });
  const isAncestor = (sha) => {
    try {
      execFileSync('git', ['merge-base', '--is-ancestor', sha, head], { cwd: ROOT, stdio: 'ignore' });
      return true;
    } catch {
      return false;
    }
  };
  const picked = pushBase({ green, head, isAncestor });
  if (picked.base === null) return { run: true, reason: `${picked.reason}, so nothing can be ruled out` };
  const result = main(picked.base, head);
  return { ...result, reason: `since the last green commit ${picked.base.slice(0, 7)}: ${result.reason}` };
}

if (require.main === module) {
  const decision = process.argv[2] === '--since-last-green'
    ? sinceLastGreen()
    : Promise.resolve().then(() => main(process.argv[2], process.argv[3]));
  decision
    .catch((error) => ({ run: true, reason: `could not decide (${error instanceof Error ? error.message.split('\n')[0] : String(error)}), so the job runs` }))
    .then((result) => {
      console.log(`Mutation job: ${result.run ? 'runs' : 'skipped'}. ${result.reason}`);
      if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${result.run}\n`);
    });
}

module.exports = { decide, pushBase, greenCommits, sinceLastGreen, CONFIG_FILES };
