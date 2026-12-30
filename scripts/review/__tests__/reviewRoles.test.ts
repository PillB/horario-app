/**
 * docs/process/REVIEW_ROLES.md stays usable (CHG-166): one decider per gate,
 * vetoes with a written scope, complete roles, trigger paths that exist and a
 * decision red team whose items are all resolved. Each rule is first shown to
 * catch a broken fixture, then applied to the document.
 *
 * @jest-environment node
 */
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..', '..', '..');
const DOC_DIR = path.join(ROOT, 'docs', 'process');
const DOC = fs.readFileSync(path.join(DOC_DIR, 'REVIEW_ROLES.md'), 'utf8');
const FIELDS = ['Mandate', 'Activates on', 'Input level', 'Veto scope', 'Escalation'];
const LEVELS = ['D', 'V', 'A', 'S', 'C', 'P', '-'];
const AUTHOR = 'DEV';

function section(md: string, heading: string): string {
  const start = md.search(new RegExp(`^## \\d+\\. ${heading}`, 'm'));
  if (start < 0) return '';
  const rest = md.slice(start + 1);
  const end = rest.search(/\n## /);
  return end < 0 ? rest : rest.slice(0, end);
}
const rows = (text: string): string[][] =>
  text.split('\n').filter((l) => l.startsWith('|') && !/^\|[-| :]+\|$/.test(l)).map((l) => l.slice(1, -1).split('|').map((c) => c.trim()));

function parseRoles(md: string): Record<string, Record<string, string>> {
  return Object.fromEntries(
    section(md, 'Roles').split('\n### ').slice(1).map((block) => [
      block.split(/\s/)[0],
      Object.fromEntries([...block.matchAll(/^- \*\*([^:*]+):\*\* (.+)$/gm)].map((m) => [m[1], m[2]])),
    ]),
  );
}
function parseMatrix(md: string): { cols: string[]; gates: { gate: string; cells: string[] }[] } {
  const [header, ...body] = rows(section(md, 'Gates'));
  return { cols: header?.slice(1) ?? [], gates: body.map(([gate, ...cells]) => ({ gate, cells })) };
}

function gateProblems(gate: string, cells: string[], cols: string[], roles: ReturnType<typeof parseRoles>): string[] {
  const deciders = cells.filter((c) => c === 'D').length;
  const unscoped = (i: number) => /^none\b/i.test(roles[cols[i]]?.['Veto scope'] ?? 'none');
  return [
    ...(cells.length === cols.length ? [] : [`${gate}: ${cells.length} cells for ${cols.length} roles`]),
    ...cells.filter((c) => !LEVELS.includes(c)).map((c) => `${gate}: bad level "${c}"`),
    ...(deciders === 1 ? [] : [`${gate}: ${deciders} deciders, need exactly 1`]),
    ...cells.flatMap((c, i) => (c === 'V' && unscoped(i) ? [`${gate}: ${cols[i]} vetoes with no scope`] : [])),
    ...cells.flatMap((c, i) => (cols[i] === AUTHOR && ['D', 'V', 'A'].includes(c) ? [`${gate}: the author holds ${c}`] : [])),
  ];
}
function matrixProblems(md: string): string[] {
  const roles = parseRoles(md);
  const { cols, gates } = parseMatrix(md);
  return [
    ...cols.filter((c) => !roles[c]).map((c) => `column ${c} has no role block`),
    ...Object.keys(roles).filter((r) => !cols.includes(r)).map((r) => `role ${r} has no column`),
    ...gates.flatMap(({ gate, cells }) => gateProblems(gate, cells, cols, roles)),
  ];
}
const roleProblems = (md: string): string[] =>
  Object.entries(parseRoles(md)).flatMap(([id, f]) => FIELDS.filter((k) => !f[k]).map((k) => `${id}: missing ${k}`));

const triggerRows = (md: string) => rows(section(md, 'Triggers')).slice(1);
const triggerPaths = (md: string): string[] => triggerRows(md).flatMap(([t]) => /^`([^`]+)`$/.exec(t)?.[1] ?? []);
/** A row that calls a role nobody defined would send a change to no one. */
const unknownTriggerRoles = (md: string): string[] => {
  const roles = parseRoles(md);
  return triggerRows(md).flatMap(([t, list]) => (list.match(/\b[A-Z]{3}\b/g) ?? []).filter((r) => !roles[r]).map((r) => `${t}: no role ${r}`));
};
const matches = (pattern: string): number => fs.globSync(pattern, { cwd: ROOT }).length;

const LABEL = /(?:^|[.:;?!)] )(?:Fixed: |Does not apply(?: [^:.]*)?: |Trade-off T\d+\b|Gap: )/;
/** Every "### D<n>" of a "Decision red team" section needs items 1 to 5, each resolved with a label. */
function redTeamProblems(md: string): string[] {
  const text = section(md, 'Decision red team');
  if (!text) return ['no "Decision red team" section'];
  const decisions = text.split('\n### ').slice(1);
  if (decisions.length === 0) return ['the red team lists no decision'];
  return decisions.flatMap((block) => {
    const id = block.split('\n')[0];
    const items = block.split('\n').filter((l) => /^\d+\. /.test(l));
    return [
      ...(items.length >= 5 ? [] : [`${id}: ${items.length} items, need 5`]),
      ...items.filter((l) => !LABEL.test(l)).map((l) => `${id}: not resolved: ${l}`),
    ];
  });
}

const GOOD = `## 3. Roles
### AAA — One
- **Mandate:** m
- **Activates on:** a
- **Input level:** D
- **Veto scope:** none.
- **Escalation:** e
### BBB — Two
- **Mandate:** m
- **Activates on:** a
- **Input level:** V
- **Veto scope:** any claim without held-out data.
- **Escalation:** e
## 4. Gates and the decision matrix
| Gate | AAA | BBB |
|---|---|---|
| G1 x | D | V |
## 5. Triggers
| Trigger | Roles |
|---|---|
| \`no/such/file.zzz\` | BBB |
## 10. Decision red team
### D1 A choice
1. It may break. Fixed: a.test.ts covers it.
2. It may be slow. Trade-off T1: accepted.
3. It may leak. Does not apply: no data is stored.
4. Nobody measured it. Gap: no data yet.
5. It may rot. Fixed: b.test.ts.
`;
const GATE = '| G1 x | D | V |';
const swap = (row: string) => GOOD.replace(GATE, row);

describe('the rules catch what they are for', () => {
  it('finds nothing wrong with a well-formed document', () => {
    expect([...matrixProblems(GOOD), ...roleProblems(GOOD), ...unknownTriggerRoles(GOOD), ...redTeamProblems(GOOD)]).toEqual([]);
  });

  it.each([
    ['two deciders', swap('| G1 x | D | D |'), 'G1 x: 2 deciders, need exactly 1'],
    ['no decider', swap('| G1 x | C | V |'), 'G1 x: 0 deciders, need exactly 1'],
    ['a veto without a scope', swap('| G1 x | V | D |'), 'G1 x: AAA vetoes with no scope'],
    ['a letter that is no level', swap('| G1 x | D | X |'), 'G1 x: bad level "X"'],
    ['a row that lost a cell', swap('| G1 x | D |'), 'G1 x: 1 cells for 2 roles'],
    ['the author deciding', GOOD.replace(/BBB/g, 'DEV').replace(GATE, '| G1 x | C | D |'), 'G1 x: the author holds D'],
    ['a column without a role', GOOD.replace('| Gate | AAA | BBB |', '| Gate | AAA | ZZZ |'), 'column ZZZ has no role block'],
  ])('%s', (_name, md, problem) => {
    expect(matrixProblems(md)).toContain(problem);
  });

  it('a role without an escalation, a trigger for nobody and a path that is gone', () => {
    expect(roleProblems(GOOD.replace('- **Escalation:** e\n## 4', '\n## 4'))).toEqual(['BBB: missing Escalation']);
    expect(unknownTriggerRoles(GOOD.replace('zzz` | BBB', 'zzz` | QQQ'))).toEqual(['`no/such/file.zzz`: no role QQQ']);
    expect(triggerPaths(GOOD)).toEqual(['no/such/file.zzz']);
    expect(matches('no/such/file.zzz')).toBe(0);
  });

  it.each([
    ['four items', GOOD.replace('5. It may rot. Fixed: b.test.ts.\n', ''), /D1 A choice: 4 items, need 5/],
    ['an item with no resolution', GOOD.replace('Gap: no data yet.', 'We should test it.'), /not resolved: 4\. Nobody measured it/],
    ['a trade-off without its number', GOOD.replace('Trade-off T1: accepted', 'Trade-off: accepted'), /not resolved: 2\./],
    ['a missing section', GOOD.replace('Decision red team', 'Other'), /no "Decision red team" section/],
  ])('a red team with %s', (_name, md, problem) => {
    expect(redTeamProblems(md).join('\n')).toMatch(problem);
  });
});

describe('docs/process/REVIEW_ROLES.md', () => {
  it('has one decider per gate, scoped vetoes and complete roles', () => {
    expect(parseMatrix(DOC).gates.length).toBeGreaterThanOrEqual(10); // the matrix parsed
    expect([...matrixProblems(DOC), ...roleProblems(DOC)]).toEqual([]);
  });

  it('sends changes only to roles that exist and names only paths that match a file', () => {
    const paths = triggerPaths(DOC);
    expect(paths.length).toBeGreaterThan(10);
    expect(paths.filter((p) => matches(p) === 0).map((p) => `${p}: matches no file`)).toEqual([]);
    expect(unknownTriggerRoles(DOC)).toEqual([]);
  });

  it('keeps at most eight active specialists', () => {
    const specialists = Object.entries(parseRoles(DOC)).filter(([id, f]) => !['OWN', 'ARC', AUTHOR].includes(id) && !f['Activates on'].startsWith('Dormant'));
    expect(specialists.map(([id]) => id).slice(8)).toEqual([]);
  });

  it('numbers every trade-off it cites in docs/TRADEOFFS.md', () => {
    const ledger = fs.readFileSync(path.join(ROOT, 'docs', 'TRADEOFFS.md'), 'utf8');
    const cited = [...new Set([...DOC.matchAll(/[Tt]rade-off (T\d+)/g)].map((m) => m[1]))];
    expect(cited.length).toBeGreaterThan(0);
    expect(cited.filter((id) => !new RegExp(`^\\| ${id} \\|`, 'm').test(ledger))).toEqual([]);
  });
});

it('every decision red team in docs/process is resolved item by item', () => {
  const docs = fs.readdirSync(DOC_DIR).filter((f) => f.endsWith('.md')).filter((f) => /^#+ .*Decision red team/m.test(fs.readFileSync(path.join(DOC_DIR, f), 'utf8')));
  expect(docs).toContain('REVIEW_ROLES.md');
  expect(docs.flatMap((f) => redTeamProblems(fs.readFileSync(path.join(DOC_DIR, f), 'utf8')).map((p) => `${f}: ${p}`))).toEqual([]);
});
