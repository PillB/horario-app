#!/usr/bin/env node
/**
 * Keeps one GitHub issue per scheduled check in step with that check's last run (CHG-132).
 *
 * The weekly labor-law check failed three Mondays in a row before anyone saw it (CHG-130): a red
 * scheduled run only e-mails whoever last edited the workflow's schedule. Now a failed run opens an
 * issue, or updates the one already open for that check (never a second one), and a passing run
 * closes it. The repository is public, so the issue holds only the check's own report (rule packs,
 * dates and public law links from this repository), the run link and the date; no environment
 * values. The report goes in a code block, so nothing in it can mention a person or link a PR.
 *
 *   node scripts/ci/checkIssue.js --check labor-drift --title "…" --status success|failure|cancelled \
 *     [--report path] [--run-url url]
 *
 * Needs GITHUB_TOKEN (issues: write) and GITHUB_REPOSITORY. Prints what it did; exits 1 with the
 * GitHub answer when an API call fails, so the workflow step shows why.
 */
const fs = require('node:fs');

const LABEL = 'scheduled-check';
const MAX_REPORT = 30_000;
const marker = (check) => `<!-- scheduled-check:${check} -->`;

/** The report as safe issue text: no colour codes, no fence breaks, the end kept when too long. */
function cleanReport(text) {
  let clean = text
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '') // colour and cursor codes
    .split('\n').map((line) => line.split('\r').filter(Boolean).pop() ?? '').join('\n') // a progress line redrawn with \r: keep its last state
    .replace(/```/g, "'''").trim();
  if (clean.length > MAX_REPORT) clean = `(first ${clean.length - MAX_REPORT} characters cut)\n${clean.slice(-MAX_REPORT)}`;
  return clean || '(the check printed nothing; open the run for its log)';
}

function issueBody({ check, title, report, runUrl, date }) {
  return [
    marker(check),
    `**${title}** on ${date}.`,
    '',
    runUrl ? `Run: ${runUrl}` : 'Run: (no link given)',
    '',
    'This issue is opened and updated by the scheduled workflow, and closed by the first run that passes. What to do is in the report below.',
    '',
    '```text',
    cleanReport(report),
    '```',
  ].join('\n');
}

/**
 * What to do, from plain data so it is testable.
 * @param {{ status: string, open: { number: number } | null }} input
 * @returns {'create' | 'update' | 'close' | 'none'}
 */
function plan({ status, open }) {
  if (status === 'success') return open ? 'close' : 'none';
  if (status === 'cancelled') return 'none';
  return open ? 'update' : 'create';
}

function makeApi({ token, repo, fetchImpl = fetch }) {
  return async (method, route, body) => {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}${route}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      const error = new Error(`GitHub ${method} ${route} answered ${res.status}: ${text.slice(0, 500)}`);
      error.status = res.status;
      throw error;
    }
    return text ? JSON.parse(text) : null;
  };
}

/**
 * The open issues for this check, oldest first, found by their marker (a title can be edited by
 * hand). There should be at most one; two can exist only if two runs raced past the workflow's
 * concurrency group, and the next run folds them back into one.
 */
async function findOpen(api, check) {
  const issues = await api('GET', `/issues?state=open&labels=${LABEL}&per_page=100`);
  return issues
    .filter((i) => !i.pull_request && typeof i.body === 'string' && i.body.includes(marker(check)))
    .sort((a, b) => a.number - b.number);
}

async function ensureLabel(api) {
  try {
    await api('POST', '/labels', { name: LABEL, color: 'b60205', description: 'Opened by a scheduled workflow that failed' });
  } catch (error) {
    if (error.status !== 422) throw error; // 422: the label exists already
  }
}

async function closeIssue(api, number, comment) {
  await api('POST', `/issues/${number}/comments`, { body: comment });
  await api('PATCH', `/issues/${number}`, { state: 'closed', state_reason: 'completed' });
}

async function run({ api, check, title, status, report, runUrl, date }) {
  const found = await findOpen(api, check);
  const [open = null, ...extra] = found;
  const action = plan({ status, open });
  const body = issueBody({ check, title, report, runUrl, date });
  const link = runUrl ? ` ${runUrl}` : '';
  if (action === 'create') {
    await ensureLabel(api);
    const issue = await api('POST', '/issues', { title, body, labels: [LABEL] });
    return `opened issue #${issue.number}`;
  }
  if (action === 'update') {
    await api('PATCH', `/issues/${open.number}`, { body });
    await api('POST', `/issues/${open.number}/comments`, { body: `Still failing on ${date}.${link}` });
    for (const dup of extra) await closeIssue(api, dup.number, `Duplicate of #${open.number}, which tracks this check.`);
    return `updated issue #${open.number}${extra.length ? `, closed duplicates ${extra.map((i) => `#${i.number}`).join(', ')}` : ''}`;
  }
  if (action === 'close') {
    for (const issue of found) await closeIssue(api, issue.number, `Passed on ${date}, so this is closed.${link}`);
    return `closed issue ${found.map((i) => `#${i.number}`).join(', ')}`;
  }
  return status === 'cancelled' ? 'run cancelled, issue left as it is' : 'passed, no open issue';
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--')) throw new Error(`unexpected argument ${argv[i]}`);
    out[argv[i].slice(2)] = argv[i + 1];
  }
  return out;
}

if (require.main === module) {
  const a = args(process.argv.slice(2));
  const missing = ['check', 'title', 'status'].filter((k) => !a[k]).concat(['GITHUB_TOKEN', 'GITHUB_REPOSITORY'].filter((k) => !process.env[k]));
  if (missing.length > 0) {
    console.error(`checkIssue: missing ${missing.join(', ')}`);
    process.exit(1);
  }
  const report = a.report && fs.existsSync(a.report) ? fs.readFileSync(a.report, 'utf8') : '(no report: the check did not get far enough to write one; open the run for its log)';
  run({
    api: makeApi({ token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPOSITORY }),
    check: a.check,
    title: a.title,
    status: a.status,
    report,
    runUrl: a['run-url'],
    date: new Date().toISOString().slice(0, 10),
  }).then(
    (done) => console.log(`checkIssue (${a.check}): ${done}`),
    (error) => {
      console.error(`checkIssue (${a.check}): ${error.message}`);
      process.exit(1);
    },
  );
}

module.exports = { plan, issueBody, cleanReport, run, makeApi, marker, LABEL };
