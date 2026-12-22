#!/usr/bin/env node
/**
 * Splits the weekly mutation run on the labor engine and the assigner into shards, and scores
 * the shards' reports together (CHG-144).
 *
 * Why: the run grew to about 2,800 mutants (engine.ts alone 1,650) at about 4.5 s each on a
 * GitHub runner, roughly 3.7 hours, while a job may run 90 minutes (workflowBudget.test.ts). The
 * job was stopped at 90 minutes on 2026-12-15 with 40 % tested, and a stopped job runs no
 * further steps, so no issue was opened and the guard failed silently.
 *
 *   node scripts/ci/mutationShards.js matrix          JSON list of shard indexes for the workflow
 *   node scripts/ci/mutationShards.js describe <i>    the files and line ranges of shard i
 *   node scripts/ci/mutationShards.js score <dir>     score every shard-*.json in dir together;
 *                                                     exits 1 below the break score, or when a
 *                                                     shard's report is missing
 *
 * A file in SPLIT is cut into line ranges at the start of a top-level statement, so no mutant
 * spans two shards (Stryker only takes mutants inside the range, and a mutant never spans two
 * top-level statements). Every other file of stryker.core.config.json is its own shard, so a
 * file added there is sharded without editing this script.
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const BASE_CONFIG = path.join(ROOT, 'stryker.core.config.json');
/** Files cut into this many shards: engine.ts has about 60 % of the mutants, shiftAssigner.ts the slowest tests. */
const SPLIT = { 'services/labor/engine.ts': 3, 'services/shiftAssigner.ts': 3 };

/**
 * Minutes each whole file took on a GitHub runner, measured on the weekly run of 2026-12-21
 * (run 50857381052). shiftAssigner.ts was one shard there and was stopped at the 90-minute job
 * limit with 483 of 566 mutants tested (about 11 s each, 25 timeouts), so its figure is that
 * rate times 566. A shard's estimate is its share of the file's lines times the file's minutes;
 * mutationShards.test.ts fails when a shard's estimate is above SHARD_BUDGET_MINUTES.
 */
const MEASURED_MINUTES = {
  'services/labor/engine.ts': 99,
  'services/labor/overrides.ts': 4,
  'services/labor/assignerConstraints.ts': 17,
  'services/shiftAssigner.ts': 105,
};
/** 90-minute job limit, less checkout, install and room for a slower runner. */
const SHARD_BUDGET_MINUTES = 60;

const readConfig = () => JSON.parse(fs.readFileSync(BASE_CONFIG, 'utf8'));

/** True for a line that starts a top-level statement (column 0, not a comment or a closing bracket). */
const startsTopLevel = (line) => /^(export\s+)?(const|let|function|async|type|interface|class|enum)\b/.test(line);

/**
 * Cuts `lines` into `parts` contiguous 1-based line ranges, each cut moved down to the next
 * top-level statement. Returns fewer ranges when the file has too few statements to cut.
 */
function cutRanges(lines, parts) {
  const total = lines.length;
  const cuts = [];
  for (let k = 1; k < parts; k++) {
    let line = Math.round((total * k) / parts); // 0-based index of the target line
    while (line < total && !startsTopLevel(lines[line])) line++;
    if (line < total && line > (cuts.at(-1) ?? 0)) cuts.push(line);
  }
  const starts = [0, ...cuts];
  return starts.map((start, i) => [start + 1, i + 1 < starts.length ? starts[i + 1] : total]);
}

/** Every shard as the list of Stryker `mutate` patterns it runs. */
function shards(config = readConfig(), read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')) {
  return config.mutate.flatMap((file) => {
    const parts = SPLIT[file];
    if (!parts) return [[file]];
    return cutRanges(read(file).split('\n'), parts).map(([from, to]) => [`${file}:${from}-${to}`]);
  });
}

const DETECTED = new Set(['Killed', 'Timeout']);
const UNDETECTED = new Set(['Survived', 'NoCoverage']);

/** Stryker's mutation score over several mutation-testing-report-schema reports. */
function score(reports) {
  let detected = 0;
  let undetected = 0;
  const survivedByFile = {};
  for (const report of reports) {
    for (const [file, { mutants }] of Object.entries(report.files ?? {})) {
      for (const m of mutants) {
        if (DETECTED.has(m.status)) detected++;
        else if (UNDETECTED.has(m.status)) {
          undetected++;
          survivedByFile[file] = (survivedByFile[file] ?? 0) + 1;
        }
      }
    }
  }
  const valid = detected + undetected;
  return { detected, undetected, score: valid ? (100 * detected) / valid : 0, survivedByFile };
}

function main(argv) {
  const [command, arg] = argv;
  if (command === 'matrix') {
    process.stdout.write(JSON.stringify(shards().map((_, i) => i)));
    return 0;
  }
  if (command === 'describe') {
    const list = shards();
    const i = Number(arg);
    if (!Number.isInteger(i) || i < 0 || i >= list.length) {
      console.error(`No shard ${arg}: there are ${list.length} (0 to ${list.length - 1}).`);
      return 1;
    }
    process.stdout.write(list[i].join(','));
    return 0;
  }
  if (command === 'score') {
    const dir = arg ?? 'reports/mutation-core';
    const expected = shards().length;
    const files = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).filter((f) => /shard-\d+\.json$/.test(f)) : [];
    const breakAt = readConfig().thresholds.break;
    const lines = [`Weekly mutation run: ${files.length} of ${expected} shard reports found in ${dir}.`];
    if (files.length !== expected) {
      lines.push('A shard did not finish (stopped at its time limit, or failed before writing its report). Open the run to see which, then split that shard further in scripts/ci/mutationShards.js.');
      console.log(lines.join('\n'));
      return 1;
    }
    const result = score(files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))));
    lines.push(`Mutation score ${result.score.toFixed(2)} % (${result.detected} detected, ${result.undetected} survived or not covered); break at ${breakAt} %.`);
    for (const [file, n] of Object.entries(result.survivedByFile).sort((a, b) => b[1] - a[1])) lines.push(`  ${file}: ${n} undetected`);
    const below = breakAt != null && result.score < breakAt;
    if (below) lines.push(`Below the break score: each undetected mutant is a change to the rules no test noticed (HTML reports in the run's artifacts).`);
    console.log(lines.join('\n'));
    return below ? 1 : 0;
  }
  console.error('Usage: mutationShards.js matrix | describe <i> | score <dir>');
  return 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { cutRanges, shards, score, startsTopLevel, SPLIT, MEASURED_MINUTES, SHARD_BUDGET_MINUTES, main };
