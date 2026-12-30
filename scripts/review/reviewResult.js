#!/usr/bin/env node
/**
 * Reads the REVIEW-RESULT v1 block every reviewer run ends with, and combines
 * repeated runs of one role at one gate (docs/process/REVIEW_ROLES.md §7).
 *
 * Fails closed: a missing, duplicated or malformed block is "not reviewed",
 * never an approval, and a run that names another commit, role, gate or prompt
 * version than its run card does not count.
 *
 * Usage: node scripts/review/reviewResult.js <card.json> <run1.txt> [run2.txt …]
 *   card.json: { "role": "SEC", "gate": "G3b", "artifact": "<commit SHA>", "prompt-version": "1.0" }
 *   Exit 0 only for APPROVE, APPROVE WITH CHANGES or ADVICE ONLY; 1 for VERIFY VETO and
 *   NOT REVIEWED; 2 when the card or a file cannot be read.
 */
'use strict';

const fs = require('fs');

const VERDICTS = new Set(['APPROVE', 'APPROVE WITH CHANGES', 'VETO', 'ADVICE ONLY']);
const REQUIRED = ['role', 'gate', 'artifact', 'prompt-version', 'verdict', 'findings'];
const CARD = ['role', 'gate', 'artifact', 'prompt-version'];
/** Least to most severe. Runs that disagree resolve to the most severe one. */
const SEVERITY = ['APPROVE', 'ADVICE ONLY', 'APPROVE WITH CHANGES', 'VETO'];
const FINDING = /^- \[(in-scope|out-of-scope)\] (critical|high|medium|low) \| [^|]+ \| [^|]+ \| [^|]+$/;
const IN_SCOPE = '- [in-scope]';

function fields(body) {
  const out = {};
  for (const m of body.matchAll(/^([a-z-]+): (.+)$/gm)) {
    if (m[1] in out) return { repeated: m[1] };
    out[m[1]] = m[2].trim();
  }
  return out;
}

function fieldProblem(f) {
  if (f.repeated) return `repeated key "${f.repeated}"`;
  const missing = REQUIRED.filter((k) => !f[k]);
  if (missing.length) return `missing ${missing.join(', ')}`;
  if (!VERDICTS.has(f.verdict)) return `unknown verdict "${f.verdict}"`;
  return /^[0-9a-f]{7,40}$/.test(f.artifact) ? null : 'artifact is not a commit SHA';
}

function findingProblem(f, findings) {
  if (Number(f.findings) !== findings.length) return `findings says ${f.findings}, lists ${findings.length}`;
  const bad = findings.find((l) => !FINDING.test(l));
  if (bad) return `bad finding line "${bad}"`;
  const vetoOk = f.scope && findings.some((l) => l.startsWith(IN_SCOPE));
  return f.verdict === 'VETO' && !vetoOk ? 'VETO needs a scope and an in-scope finding' : null;
}

/** One run's output → { ok: true, role, gate, …, findings } or { ok: false, reason }. */
function parseVerdict(text) {
  const clean = String(text).replace(/\r\n/g, '\n').trimEnd();
  const blocks = [...clean.matchAll(/^REVIEW-RESULT v1\n([\s\S]*?)\nEND-REVIEW-RESULT$/gm)];
  if (blocks.length !== 1) return { ok: false, reason: `${blocks.length} result blocks, need exactly 1` };
  if (!clean.endsWith('END-REVIEW-RESULT')) return { ok: false, reason: 'text after the result block' };
  const body = blocks[0][1];
  const f = fields(body);
  const findings = body.split('\n').filter((l) => l.startsWith('- '));
  const reason = fieldProblem(f) || findingProblem(f, findings);
  return reason ? { ok: false, reason } : { ok: true, ...f, findings };
}

const notReviewed = (reasons) => ({ outcome: 'NOT REVIEWED', reasons });

/** The most severe verdict; an in-scope finding is at least APPROVE WITH CHANGES. */
function worstVerdict(valid) {
  const inScope = valid.some((r) => r.findings.some((l) => l.startsWith(IN_SCOPE)));
  const floor = inScope ? SEVERITY.indexOf('APPROVE WITH CHANGES') : 0;
  return SEVERITY[Math.max(floor, ...valid.map((r) => SEVERITY.indexOf(r.verdict)))];
}

/**
 * Runs that were all started with the same run card. A valid VETO in any run
 * goes to verification even if another run broke (a majority vote would drop
 * real defects); otherwise every run must parse, and the most severe stands.
 */
function combineRuns(texts, card) {
  if (!card || CARD.some((k) => !card[k])) throw new Error(`card needs ${CARD.join(', ')}`);
  if (texts.length === 0) return notReviewed(['no runs']);
  const runs = texts.map(parseVerdict);
  const valid = runs.filter((r) => r.ok);
  const reasons = runs.filter((r) => !r.ok).map((r) => r.reason);
  if (valid.some((r) => CARD.some((k) => r[k] !== card[k]))) return notReviewed(['a run does not match the run card']);
  if (valid.some((r) => r.verdict === 'VETO')) return { outcome: 'VERIFY VETO', reasons };
  if (reasons.length) return notReviewed(reasons);
  const agree = new Set(valid.map((r) => r.verdict)).size === 1;
  return { outcome: worstVerdict(valid), reasons: agree ? [] : ['runs disagree: the most severe verdict stands'] };
}

function main([cardFile, ...runFiles]) {
  if (!cardFile || runFiles.length === 0) {
    console.error('Usage: node scripts/review/reviewResult.js <card.json> <run1.txt> [run2.txt …]');
    return 2;
  }
  const card = JSON.parse(fs.readFileSync(cardFile, 'utf8'));
  const { outcome, reasons } = combineRuns(runFiles.map((f) => fs.readFileSync(f, 'utf8')), card);
  console.log(`${card.role} at ${card.gate} on ${card.artifact}: ${outcome}`);
  for (const r of reasons) console.log(`  - ${r}`);
  return outcome === 'NOT REVIEWED' || outcome === 'VERIFY VETO' ? 1 : 0;
}

module.exports = { parseVerdict, combineRuns };

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(`Could not read the review: ${err.message}`);
    process.exitCode = 2;
  }
}
