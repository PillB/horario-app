/**
 * The scheduled-check issue (scripts/ci/checkIssue.js, CHG-132), run against an in-memory GitHub
 * that keeps issues, labels and comments, through the real fetch-based client.
 */
// eslint-disable-next-line @typescript-eslint/no-require-imports
const ci = require('../ci/checkIssue.js') as {
  plan: (input: { status: string; open: { number: number } | null }) => string;
  cleanReport: (text: string) => string;
  run: (input: { api: unknown; check: string; title: string; status: string; report: string; runUrl?: string; date: string }) => Promise<string>;
  makeApi: (input: { token: string; repo: string; fetchImpl: unknown }) => unknown;
  LABEL: string;
};

type Issue = { number: number; title: string; body: string; state: string; labels: string[]; comments: string[]; pull_request?: object };

/** A small fake of the GitHub REST routes the script uses, recording every call. */
function fakeGitHub(initial: Issue[] = []) {
  const issues = [...initial];
  const labels = new Set<string>();
  const calls: string[] = [];
  const fetchImpl = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const route = url.replace('https://api.github.com/repos/owner/repo', '');
    calls.push(`${init.method} ${route.split('?')[0]}`);
    if (init.headers.authorization !== 'Bearer t0ken') return new Response('{"message":"Bad credentials"}', { status: 401 });
    const body = init.body ? JSON.parse(init.body) : undefined;
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (init.method === 'GET' && route.startsWith('/issues?')) {
      const label = new URL(url).searchParams.get('labels');
      return json(issues.filter((i) => i.state === 'open' && (!label || i.labels.includes(label))));
    }
    if (init.method === 'POST' && route === '/labels') {
      if (labels.has(body.name)) return json({ message: 'already_exists' }, 422);
      labels.add(body.name);
      return json(body, 201);
    }
    if (init.method === 'POST' && route === '/issues') {
      const issue = { number: issues.length + 1, title: body.title, body: body.body, state: 'open', labels: body.labels, comments: [] };
      issues.push(issue);
      return json(issue, 201);
    }
    const match = /^\/issues\/(\d+)(\/comments)?$/.exec(route);
    const issue = match ? issues.find((i) => i.number === Number(match[1])) : undefined;
    if (!issue) return json({ message: 'Not Found' }, 404);
    if (match?.[2]) {
      issue.comments.push(body.body);
      return json({}, 201);
    }
    Object.assign(issue, body);
    return json(issue);
  };
  return { issues, labels, calls, fetchImpl, api: ci.makeApi({ token: 't0ken', repo: 'owner/repo', fetchImpl }) };
}

const REPORT = '\u001b[31m✗ Phases taking effect soon: 1\u001b[0m\n    BR › weeklyRestDays.days: 2 from 2026-12-16';
const base = { check: 'labor-drift', title: 'Weekly labor-law check failed', runUrl: 'https://github.com/owner/repo/actions/runs/1' };

describe('one issue per check, kept in step with the last run', () => {
  it('opens one issue on the first failure, with the label, the report and the run link', async () => {
    const gh = fakeGitHub();
    expect(await ci.run({ ...base, api: gh.api, status: 'failure', report: REPORT, date: '2026-12-14' })).toBe('opened issue #1');
    expect(gh.issues).toHaveLength(1);
    const [issue] = gh.issues;
    expect(issue.labels).toEqual([ci.LABEL]);
    expect(gh.labels.has(ci.LABEL)).toBe(true);
    expect(issue.body).toContain('**Weekly labor-law check failed** on 2026-12-14.');
    expect(issue.body).toContain('Run: https://github.com/owner/repo/actions/runs/1');
    expect(issue.body).toContain('```text\n✗ Phases taking effect soon: 1\n    BR › weeklyRestDays.days: 2 from 2026-12-16\n```');
  });

  it('updates the same issue on the next failure instead of opening a second one, and comments so someone is told', async () => {
    const gh = fakeGitHub();
    await ci.run({ ...base, api: gh.api, status: 'failure', report: REPORT, date: '2026-12-14' });
    expect(await ci.run({ ...base, api: gh.api, status: 'failure', report: 'new report', runUrl: 'https://x/2', date: '2026-12-21' })).toBe('updated issue #1');
    expect(gh.issues).toHaveLength(1);
    expect(gh.issues[0].body).toContain('new report');
    expect(gh.issues[0].body).not.toContain('BR ›');
    expect(gh.issues[0].comments).toEqual(['Still failing on 2026-12-21. https://x/2']);
  });

  it('closes the open issue on the first pass, and does nothing when none is open', async () => {
    const gh = fakeGitHub();
    await ci.run({ ...base, api: gh.api, status: 'failure', report: REPORT, date: '2026-12-14' });
    expect(await ci.run({ ...base, api: gh.api, status: 'success', report: '', date: '2026-12-21' })).toBe('closed issue #1');
    expect(gh.issues[0].state).toBe('closed');
    expect(gh.issues[0].comments).toEqual(['Passed on 2026-12-21, so this is closed. https://github.com/owner/repo/actions/runs/1']);
    const writes = gh.calls.length;
    expect(await ci.run({ ...base, api: gh.api, status: 'success', report: '', date: '2026-12-28' })).toBe('passed, no open issue');
    expect(gh.calls.slice(writes)).toEqual(['GET /issues']);
  });

  it('leaves the issue alone when the run was cancelled', async () => {
    const gh = fakeGitHub();
    await ci.run({ ...base, api: gh.api, status: 'failure', report: REPORT, date: '2026-12-14' });
    expect(await ci.run({ ...base, api: gh.api, status: 'cancelled', report: '', date: '2026-12-21' })).toBe('run cancelled, issue left as it is');
    expect(gh.issues[0]).toMatchObject({ state: 'open', comments: [] });
  });

  it('finds its issue by the marker even after a person renamed it, and never touches another check\'s issue or a PR', async () => {
    const gh = fakeGitHub([
      { number: 1, title: 'Mutation core failed', body: '<!-- scheduled-check:mutation-core -->', state: 'open', labels: [ci.LABEL], comments: [] },
      { number: 2, title: 'a PR', body: '<!-- scheduled-check:labor-drift -->', state: 'open', labels: [ci.LABEL], comments: [], pull_request: {} },
      { number: 3, title: 'Renamed by hand', body: '<!-- scheduled-check:labor-drift -->\nold', state: 'open', labels: [ci.LABEL], comments: [] },
    ]);
    expect(await ci.run({ ...base, api: gh.api, status: 'failure', report: REPORT, date: '2026-12-14' })).toBe('updated issue #3');
    expect(gh.issues.map((i) => i.body.includes('BR ›'))).toEqual([false, false, true]);
    expect(gh.issues[2].title).toBe('Renamed by hand');
  });

  it('folds two issues from simultaneous runs back into one, and a pass closes every one', async () => {
    const gh = fakeGitHub();
    // Two runs read "no open issue" before either writes, as two overlapping workflow runs would.
    const results = await Promise.all([
      ci.run({ ...base, api: gh.api, status: 'failure', report: REPORT, date: '2026-12-14' }),
      ci.run({ ...base, api: gh.api, status: 'failure', report: REPORT, date: '2026-12-14' }),
    ]);
    expect(results).toEqual(['opened issue #1', 'opened issue #2']);
    expect(await ci.run({ ...base, api: gh.api, status: 'failure', report: 'week 2', runUrl: 'https://x/2', date: '2026-12-21' }))
      .toBe('updated issue #1, closed duplicates #2');
    expect(gh.issues.map((i) => i.state)).toEqual(['open', 'closed']);
    expect(gh.issues[1].comments).toEqual(['Duplicate of #1, which tracks this check.']);

    const raced = fakeGitHub();
    await Promise.all([1, 2].map(() => ci.run({ ...base, api: raced.api, status: 'failure', report: REPORT, date: '2026-12-14' })));
    expect(await ci.run({ ...base, api: raced.api, status: 'success', report: '', date: '2026-12-21' })).toBe('closed issue #1, #2');
    expect(raced.issues.map((i) => i.state)).toEqual(['closed', 'closed']);
  });

  it('reports the GitHub answer when a call is refused', async () => {
    const gh = fakeGitHub();
    const api = ci.makeApi({ token: 'wrong', repo: 'owner/repo', fetchImpl: gh.fetchImpl });
    await expect(ci.run({ ...base, api, status: 'failure', report: REPORT, date: '2026-12-14' })).rejects.toThrow('GitHub GET /issues?state=open&labels=scheduled-check&per_page=100 answered 401: {"message":"Bad credentials"}');
    expect(gh.issues).toEqual([]);
  });
});

describe('the report as issue text', () => {
  it('cannot break out of its code block, drops colour codes and keeps the end of a long report', () => {
    expect(ci.cleanReport('a ``` b')).toBe("a ''' b");
    const long = ci.cleanReport(`${'x'.repeat(40_000)}END`);
    expect(long.endsWith('END')).toBe(true);
    expect(long.startsWith('(first 10003 characters cut)')).toBe(true);
    expect(ci.cleanReport('  ')).toContain('printed nothing');
    // Stryker redraws its progress line with carriage returns and cursor codes.
    expect(ci.cleanReport('Mutation testing 10%\rMutation testing 99%\u001b[K\rDone\nFinal mutation score 71.2')).toBe('Done\nFinal mutation score 71.2');
  });
});

describe('plan', () => {
  it.each([
    ['failure', null, 'create'], ['failure', { number: 1 }, 'update'],
    ['success', { number: 1 }, 'close'], ['success', null, 'none'],
    ['cancelled', { number: 1 }, 'none'], ['skipped', null, 'create'],
  ])('%s with open issue %j: %s', (status, open, action) => {
    expect(ci.plan({ status, open })).toBe(action);
  });
});

describe.each([
  // The mutation run is split into shards; its `score` job scores them together and owns the issue.
  ['labor-drift', 'labor-drift', 'npm run labor:drift', 'drift-report.txt'],
  ['mutation-core', 'score', 'node scripts/ci/mutationShards.js score reports/mutation-core', 'mutation-core-report.txt'],
])('the weekly %s workflow', (check, jobId, command, report) => {
  // A piped command without pipefail passes whatever the check says, and a step without always()
  // never runs after a failure: either would bring back the silent red run this file exists for.
  const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
  const path = jest.requireActual<typeof import('node:path')>('node:path');
  const yaml = jest.requireActual<{ load: (text: string) => unknown }>('js-yaml');
  type Step = { name?: string; run?: string; shell?: string; if?: string; env?: Record<string, string> };
  type Workflow = { concurrency: unknown; jobs: Record<string, { permissions: Record<string, string>; steps: Step[] }> };
  const workflow = yaml.load(fs.readFileSync(path.join(__dirname, '..', '..', '.github', 'workflows', `${check}.yml`), 'utf8')) as Workflow;
  const job = workflow.jobs[jobId];

  it('runs one at a time, queued and never cancelled, so two runs cannot both open an issue', () => {
    expect(workflow.concurrency).toEqual({ group: check, 'cancel-in-progress': false });
  });

  it('keeps the check failing when it fails, with its output saved for the issue', () => {
    const step = job.steps.find((s) => s.run?.includes(command));
    expect(step).toMatchObject({ shell: 'bash', run: `${command} 2>&1 | tee ${report}` });
  });

  it('runs the issue step after a failure, with this check, the job status, the report and write access to issues only', () => {
    const issueStep = job.steps.find((s) => s.run?.includes('scripts/ci/checkIssue.js'));
    expect(issueStep?.if).toBe('always()');
    expect(issueStep?.run).toContain(`--check ${check}`);
    expect(issueStep?.run).toContain('--status "${{ job.status }}"');
    expect(issueStep?.run).toContain(`--report ${report}`);
    expect(issueStep?.env?.GITHUB_TOKEN).toBe('${{ github.token }}');
    expect(job.permissions).toEqual({ contents: 'read', issues: 'write' });
  });
});
