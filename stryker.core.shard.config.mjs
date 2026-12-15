/**
 * One shard of the weekly mutation run (CHG-144): stryker.core.config.json with `mutate` set to
 * shard MUTATION_SHARD of scripts/ci/mutationShards.js, its own report files and temp folder,
 * and no break score (the shards are scored together by `mutationShards.js score`).
 *
 *   MUTATION_SHARD=0 npx stryker run stryker.core.shard.config.mjs
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { shards } = require('./scripts/ci/mutationShards.js');

const base = JSON.parse(fs.readFileSync(new URL('./stryker.core.config.json', import.meta.url), 'utf8'));
const index = Number(process.env.MUTATION_SHARD);
const list = shards(base);
if (!Number.isInteger(index) || index < 0 || index >= list.length) {
  throw new Error(`MUTATION_SHARD must be 0 to ${list.length - 1}, got "${process.env.MUTATION_SHARD ?? ''}".`);
}

export default {
  ...base,
  mutate: list[index],
  thresholds: { ...base.thresholds, break: null },
  jsonReporter: { fileName: `reports/mutation-core/shard-${index}.json` },
  htmlReporter: { fileName: `reports/mutation-core/shard-${index}.html` },
  tempDirName: `.stryker-tmp-core-${index}`,
};
