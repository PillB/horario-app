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
const SPLIT = { 'services/labor/engine.ts': 3, 'services/shiftAssigner.ts': 4 };

/**
 * Measured job minutes on a GitHub runner, per line range [from, to, minutes] of each file, from
 * the run that last had these ranges as shards. Mutants are not spread evenly over a file
 * (shiftAssigner.ts lines 1-263 are mostly types: 25 mutants; lines 264-515 had 313), so a
 * whole-file figure misjudged a shard by 2x. A shard's estimate adds, for each measured range it
 * overlaps, that range's minutes times the share of its lines the shard covers
 * (`estimateMinutes`); mutationShards.test.ts fails when one is above SHARD_BUDGET_MINUTES.
 *
 * engine.ts, overrides.ts, assignerConstraints.ts: run 51052059376 (2026-12-22, 8 shards).
 * shiftAssigner.ts: the same run, cut into 3 (6, 67 and 52 min); before that it was one shard,
 * stopped at the 90-minute limit on 2026-12-21 (run 50857381052, issue 94).
 */
const MEASURED_MINUTES = {
  'services/labor/engine.ts': [[1, 348, 45], [349, 746, 45], [747, 1008, 12]],
  'services/labor/overrides.ts': [[1, Infinity, 3]],
  'services/labor/assignerConstraints.ts': [[1, Infinity, 17]],
  'services/shiftAssigner.ts': [[1, 263, 6], [264, 515, 67], [516, 769, 52]],
};

/** Estimated minutes of one shard pattern (`file` or `file:from-to`) from MEASURED_MINUTES. */
function estimateMinutes(pattern, read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')) {
  const m = /^(.*?)(?::(\d+)-(\d+))?$/.exec(pattern);
  const file = m[1];
  const total = read(file).split('\n').length;
  const from = m[2] ? Number(m[2]) : 1;
  const to = m[2] ? Number(m[3]) : total;
  return (MEASURED_MINUTES[file] ?? []).reduce((sum, [a, b, minutes]) => {
    const end = Math.min(b, total);
    const overlap = Math.min(to, end) - Math.max(from, a) + 1;
    return overlap > 0 ? sum + (minutes * overlap) / (end - a + 1) : sum;
  }, 0);
}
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

module.exports = { cutRanges, shards, score, startsTopLevel, SPLIT, MEASURED_MINUTES, SHARD_BUDGET_MINUTES, estimateMinutes, main };
