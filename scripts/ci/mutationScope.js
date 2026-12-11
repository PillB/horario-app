#!/usr/bin/env node
/**
 * Should this pull request run the mutation job? (CI audit, CHG-130)
 *
 * Stryker takes 35 to 45 minutes and holds one of the account's few concurrent runners, so on
 * a busy day every other job of every PR queued behind it. It now runs on a PR only when the PR
 * can change its result: a file that the mutated modules' tests load (found with Jest's own
 * dependency graph, `--findRelatedTests`), or a file that configures the run. Pushes to main
 * always run it, so main keeps the full gate. When anything here fails, the answer is "run".
 *
 *   node scripts/ci/mutationScope.js <base-sha> [head, default HEAD]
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

if (require.main === module) {
  let result;
  try {
    result = main(process.argv[2], process.argv[3]);
  } catch (error) {
    result = { run: true, reason: `could not decide (${error instanceof Error ? error.message.split('\n')[0] : String(error)}), so the job runs` };
  }
  console.log(`Mutation job: ${result.run ? 'runs' : 'skipped'}. ${result.reason}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${result.run}\n`);
}

module.exports = { decide, CONFIG_FILES };
