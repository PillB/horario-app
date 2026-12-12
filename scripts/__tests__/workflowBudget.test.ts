/**
 * Guards on how much runner time the workflows can use (CHG-133). Public-repository minutes are free,
 * but every job holds one of the account's few concurrent runners, which every repository shares, so
 * waste here queues other projects' checks. Each rule below names the reason it exists.
 */
import fs from 'node:fs';
import path from 'node:path';

type Step = { uses?: string; run?: string; name?: string; id?: string; if?: string; with?: Record<string, unknown>; env?: Record<string, string> };
type Job = { 'timeout-minutes'?: number; steps?: Step[]; permissions?: Record<string, string>; name?: string };
type Workflow = { on: Record<string, unknown>; concurrency?: { group: string; 'cancel-in-progress': boolean }; jobs: Record<string, Job> };
type Action = { runs: { steps: Step[] } };

const yaml = jest.requireActual<{ load: (text: string) => unknown }>('js-yaml');
const ROOT = path.join(__dirname, '..', '..');
const WORKFLOW_DIR = path.join(ROOT, '.github', 'workflows');
const NODE_DEPS = './.github/actions/node-deps';
/** deploy.yml builds what goes to production, so it keeps a clean `npm ci` and no cached node_modules. */
const CLEAN_INSTALL_ALLOWED = new Set(['deploy.yml']);

const workflows = fs.readdirSync(WORKFLOW_DIR).filter((f) => f.endsWith('.yml')).sort()
  .map((file) => ({ file, workflow: yaml.load(fs.readFileSync(path.join(WORKFLOW_DIR, file), 'utf8')) as Workflow }));
const jobs = workflows.flatMap(({ file, workflow }) => Object.entries(workflow.jobs).map(([id, job]) => ({ file, id, job, label: `${file} › ${id}` })));
const action = yaml.load(fs.readFileSync(path.join(ROOT, '.github', 'actions', 'node-deps', 'action.yml'), 'utf8')) as Action;

it('finds the workflows it guards', () => {
  expect(workflows.map((w) => w.file)).toEqual(expect.arrayContaining(['ci.yml', 'security.yml', 'labor-drift.yml', 'mutation-core.yml', 'migrate.yml', 'deploy.yml']));
});

describe.each(jobs)('$label', ({ file, job }) => {
  it('has a timeout, so a hung step cannot hold a runner for GitHub\'s 6-hour default', () => {
    expect(typeof job['timeout-minutes']).toBe('number');
    expect(job['timeout-minutes']).toBeLessThanOrEqual(90);
  });

  it('installs dependencies through the cached node-deps action, after the checkout it needs', () => {
    const steps = job.steps ?? [];
    const rawInstall = steps.filter((s) => /\bnpm (ci|install)\b/.test(s.run ?? ''));
    if (CLEAN_INSTALL_ALLOWED.has(file)) return;
    expect(rawInstall.map((s) => s.run)).toEqual([]);
    const deps = steps.findIndex((s) => s.uses === NODE_DEPS);
    if (deps === -1) return;
    const checkout = steps.findIndex((s) => (s.uses ?? '').startsWith('actions/checkout@'));
    expect(checkout).toBeGreaterThanOrEqual(0);
    expect(checkout).toBeLessThan(deps);
  });
});

describe.each(workflows)('$file', ({ workflow }) => {
  it('cancels a superseded pull-request run when it runs on pull requests', () => {
    if (!('pull_request' in workflow.on)) return;
    expect(workflow.concurrency?.['cancel-in-progress']).toBe(true);
    expect(workflow.concurrency?.group).toContain('github.ref');
  });

  it('runs on a schedule at most once a week', () => {
    const schedule = (workflow.on.schedule ?? []) as { cron: string }[];
    for (const { cron } of schedule) {
      const [minute, hour, dayOfMonth, month, dayOfWeek] = cron.split(/\s+/);
      expect({ cron, minute, hour, dayOfMonth, month }).toEqual({ cron, minute: expect.stringMatching(/^\d+$/), hour: expect.stringMatching(/^\d+$/), dayOfMonth: '*', month: '*' });
      expect({ cron, dayOfWeek }).toEqual({ cron, dayOfWeek: expect.stringMatching(/^[0-6]$/) });
    }
  });
});

describe('the node-deps action', () => {
  const steps = action.runs.steps;
  const restore = steps.find((s) => s.id === 'modules');

  it('restores node_modules only on an exact key of OS, image, exact Node version and lockfile', () => {
    expect(restore?.uses).toMatch(/^actions\/cache\/restore@/);
    expect(restore?.with?.path).toBe('node_modules');
    const key = String(restore?.with?.key);
    for (const part of ['runner.os', 'runner.arch', 'env.ImageOS', 'steps.node.outputs.node-version', "hashFiles('package-lock.json')"]) expect(key).toContain(part);
    // A partial match would hand a job a node_modules built from another lockfile with npm ci skipped.
    expect(restore?.with).not.toHaveProperty('restore-keys');
  });

  it('runs npm ci and saves the result only when the restore missed', () => {
    const missOnly = "steps.modules.outputs.cache-hit != 'true'";
    const install = steps.find((s) => s.run === 'npm ci');
    const save = steps.find((s) => (s.uses ?? '').startsWith('actions/cache/save@'));
    expect(install?.if).toBe(missOnly);
    expect(save?.if).toBe(missOnly);
    expect(save?.with?.path).toBe('node_modules');
    expect(steps.indexOf(save as Step)).toBe(steps.indexOf(install as Step) + 1);
  });
});

describe('the mutation job in ci.yml', () => {
  const mutation = workflows.find((w) => w.file === 'ci.yml')?.workflow.jobs.mutation as Job;
  const steps = mutation.steps ?? [];
  const scope = steps.find((s) => s.id === 'scope');

  it('decides its scope on pull requests and on pushes, never running Stryker unconditionally', () => {
    expect(scope?.run).toContain('node scripts/ci/mutationScope.js "${{ github.event.pull_request.base.sha }}"');
    expect(scope?.run).toContain('node scripts/ci/mutationScope.js --since-last-green');
    expect(scope?.env?.GITHUB_TOKEN).toBe('${{ github.token }}');
    expect(mutation.permissions).toEqual({ contents: 'read', actions: 'read' });
    const stryker = steps.find((s) => s.run === 'npm run test:mutation');
    expect(stryker?.if).toBe("steps.scope.outputs.run != 'false'");
  });
});
