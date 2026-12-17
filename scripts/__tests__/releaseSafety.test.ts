/**
 * Release-process guards from the CHG-146 red team. Each rule names the attack it blocks; the
 * source for each is GitHub's "Security hardening for GitHub Actions" guide (read 2026-12-17).
 */
import fs from 'node:fs';
import path from 'node:path';

type Step = { uses?: string; run?: string; name?: string; env?: Record<string, string> };
type Job = { environment?: string | { name: string }; env?: Record<string, string>; steps?: Step[]; permissions?: Record<string, string> };
type Workflow = { on: Record<string, unknown> | string[]; jobs: Record<string, Job> };

const yaml = jest.requireActual<{ load: (text: string) => unknown }>('js-yaml');
const WORKFLOW_DIR = path.join(__dirname, '..', '..', '.github', 'workflows');
const files = fs.readdirSync(WORKFLOW_DIR).filter((f) => f.endsWith('.yml')).sort();
const raw = Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(WORKFLOW_DIR, f), 'utf8')]));
const parsed = Object.fromEntries(files.map((f) => [f, yaml.load(raw[f]) as Workflow]));
const jobs = files.flatMap((file) => Object.entries(parsed[file].jobs).map(([id, job]) => ({ file, id, job, label: `${file} › ${id}` })));
const envName = (job: Job) => (typeof job.environment === 'string' ? job.environment : job.environment?.name);

it('finds the workflows, including the two that hold production secrets', () => {
  expect(jobs.filter((j) => envName(j.job) === 'production').map((j) => j.label).sort()).toEqual(['deploy.yml › deploy', 'migrate.yml › prod']);
});

it('pins every action to a full commit SHA with its version beside it', () => {
  // A tag or branch can be moved to new code by whoever controls the action's repository
  // (tj-actions/changed-files, March 2025); a commit SHA cannot. supabase/setup-cli@v1 was a branch.
  const actionFile = fs.readFileSync(path.join(WORKFLOW_DIR, '..', 'actions', 'node-deps', 'action.yml'), 'utf8');
  const uses = [...Object.entries(raw), ['node-deps/action.yml', actionFile]].flatMap(([file, text]) =>
    [...text.matchAll(/^\s*-?\s*uses:\s*(\S+)(.*)$/gm)].map((m) => ({ file, ref: m[1], rest: m[2] })));
  expect(uses.length).toBeGreaterThan(20);
  const unpinned = uses
    .filter(({ ref }) => !ref.startsWith('./'))
    .filter(({ ref, rest }) => !/@[0-9a-f]{40}$/.test(ref) || !/#\s*v\d+\.\d+\.\d+/.test(rest))
    .map(({ file, ref }) => `${file}: ${ref}`);
  expect(unpinned).toEqual([]);
  // Dependabot proposes updates to the pins.
  expect(fs.readFileSync(path.join(WORKFLOW_DIR, '..', 'dependabot.yml'), 'utf8')).toMatch(/package-ecosystem: github-actions/);
});

it('never runs pull_request_target, which runs a fork\'s code with this repository\'s secrets', () => {
  const offenders = files.filter((f) => /\bpull_request_target\b/.test(raw[f]));
  expect(offenders).toEqual([]);
});

it('never puts attacker-written event text (titles, bodies, branch names, comments) into a shell script', () => {
  // Script injection: ${{ github.event.pull_request.title }} inside `run:` executes what the title says.
  const UNTRUSTED = /\$\{\{\s*github\.(head_ref|event\.(pull_request\.(title|body|head\.ref|head\.label)|issue\.(title|body)|comment\.body|review\.body|head_commit\.message|commits|workflow_run\.(head_branch|display_title|head_commit)))/;
  const offenders = jobs.flatMap(({ label, job }) =>
    (job.steps ?? []).filter((s) => UNTRUSTED.test(s.run ?? '')).map((s) => `${label}: ${s.name ?? s.run?.slice(0, 60)}`));
  expect(offenders).toEqual([]);
});

describe.each(jobs.filter((j) => envName(j.job) !== undefined))('$label', ({ job }) => {
  it('gives secrets only to the steps that use them, never to the whole job (so a third-party action never sees them)', () => {
    expect(Object.entries(job.env ?? {}).filter(([, v]) => /secrets\./.test(v))).toEqual([]);
    const actionSteps = (job.steps ?? []).filter((s) => s.uses && Object.values(s.env ?? {}).some((v) => /secrets\./.test(v)));
    expect(actionSteps.map((s) => s.uses)).toEqual([]);
  });
});

it('migrates production by hand only after CI passed on that commit, as the deploy does', () => {
  const prod = parsed['migrate.yml'].jobs.prod;
  const steps = prod.steps ?? [];
  const gate = steps.findIndex((s) => /actions\/workflows\/ci\.yml\/runs\?head_sha=\$GITHUB_SHA.*status=success/.test(s.run ?? ''));
  const push = steps.findIndex((s) => /supabase db push/.test(s.run ?? ''));
  expect(gate).toBeGreaterThanOrEqual(0);
  expect(gate).toBeLessThan(push);
  expect(steps[gate].run).toMatch(/exit 1/);
  expect(prod.permissions).toEqual({ contents: 'read', actions: 'read' });
});

it('deploys only a CI-green push to main from this repository', () => {
  const gate = (parsed['deploy.yml'].jobs.gate as unknown as { if: string }).if;
  for (const part of ["conclusion == 'success'", "event == 'push'", "head_branch == 'main'", 'head_repository.full_name == github.repository']) {
    expect(gate).toContain(part);
  }
});
