/**
 * Team import (CHG-100): one request for the whole file, nothing saved when a
 * row is bad, and the same text imported again carries the same ids.
 */
import { act } from 'react-test-renderer';

import { IMPORT_WORKERS_MAX } from '@/utils/schedulingValidation';

import { readTeamCsv, readTeamRow, useTeamSetup } from '../useTeamSetup';
import { callsOf, installFakeProxy, renderHook, type ProxyBody } from '../testUtils/fakeProxy';

type Hook = ReturnType<typeof useTeamSetup>;
const useProps = ({ accountId }: { accountId: string }): Hook => useTeamSetup(accountId);
const CSV = 'name,role,skills\nAna,Cook,grill|prep\nBea,Server,';

describe('useTeamSetup.bulkImportWorkers', () => {
  let warnSpy: jest.SpyInstance;
  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warnSpy.mockRestore());

  const server = (reply: (body: ProxyBody) => { status?: number; body: unknown }) =>
    installFakeProxy(async (body: ProxyBody) => {
      if (body.action === 'importWorkers') return reply(body);
      if (body.action === 'listWorkers') return { body: { workers: [], hasMore: false } };
      if (body.action === 'listWorkerAvailability') return { body: { availabilities: [], hasMore: false } };
      return { body: { success: true } };
    });

  it('sends the whole file as one request', async () => {
    const fetchMock = server((body) => ({ body: { success: true, added: (body.workers as unknown[]).length, workers: [] } }));
    const hook = await renderHook(useProps, { accountId: 'acc-1' });
    let result: Awaited<ReturnType<Hook['bulkImportWorkers']>> | undefined;
    await act(async () => {
      result = await hook.result.bulkImportWorkers(CSV);
    });
    expect(result).toEqual({ imported: 2, errors: [] });
    const calls = callsOf(fetchMock, 'importWorkers');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.workers).toEqual([
      { id: expect.any(String), name: 'Ana', role: 'Cook', skills: ['grill', 'prep'] },
      { id: expect.any(String), name: 'Bea', role: 'Server', skills: [] },
    ]);
    expect(callsOf(fetchMock, 'upsertWorker')).toHaveLength(0);
  });

  it('saves nothing when a row is bad', async () => {
    const fetchMock = server(() => ({ body: { success: true, added: 0, workers: [] } }));
    const hook = await renderHook(useProps, { accountId: 'acc-1' });
    let result: Awaited<ReturnType<Hook['bulkImportWorkers']>> | undefined;
    await act(async () => {
      result = await hook.result.bulkImportWorkers('Ana,Cook\n,Cook\nBea,');
    });
    expect(result?.imported).toBe(0);
    expect(result?.errors).toHaveLength(2);
    expect(callsOf(fetchMock, 'importWorkers')).toHaveLength(0);
  });

  it('refuses a file over the import cap before sending it, in the screen language', async () => {
    // QA round 2026-12-28: 201 people reached the proxy, which answered in English
    // ("workers must be a list of 1 to 200 people") on a Spanish screen too.
    const fetchMock = server(() => ({ status: 400, body: { error: 'workers must be a list of 1 to 200 people' } }));
    const hook = await renderHook(useProps, { accountId: 'acc-1' });
    const rows = Array.from({ length: IMPORT_WORKERS_MAX + 1 }, (_, i) => `Person ${i},Cook,`);
    let result: Awaited<ReturnType<Hook['bulkImportWorkers']>> | undefined;
    await act(async () => {
      result = await hook.result.bulkImportWorkers(`name,role,skills\n${rows.join('\n')}`);
    });
    expect(result).toEqual({ imported: 0, errors: ['Too many rows. Maximum is 200 per upload.'] });
    expect(callsOf(fetchMock, 'importWorkers')).toHaveLength(0);
  });

  it('sends a file of exactly the import cap', async () => {
    const fetchMock = server((body) => ({ body: { success: true, added: (body.workers as unknown[]).length, workers: [] } }));
    const hook = await renderHook(useProps, { accountId: 'acc-1' });
    const rows = Array.from({ length: IMPORT_WORKERS_MAX }, (_, i) => `Person ${i},Cook,`);
    let result: Awaited<ReturnType<Hook['bulkImportWorkers']>> | undefined;
    await act(async () => {
      result = await hook.result.bulkImportWorkers(rows.join('\n'));
    });
    expect(result).toEqual({ imported: IMPORT_WORKERS_MAX, errors: [] });
    expect(callsOf(fetchMock, 'importWorkers')).toHaveLength(1);
  });

  it('uses the same ids when the same text is imported again after a failure', async () => {
    let attempt = 0;
    const fetchMock = server(() => {
      attempt += 1;
      return attempt === 1 ? { status: 500, body: { error: 'Request failed' } } : { body: { success: true, added: 2, workers: [] } };
    });
    const hook = await renderHook(useProps, { accountId: 'acc-1' });
    let first: Awaited<ReturnType<Hook['bulkImportWorkers']>> | undefined;
    await act(async () => {
      first = await hook.result.bulkImportWorkers(CSV);
    });
    expect(first).toEqual({ imported: 0, errors: ['Request failed'] });
    await act(async () => {
      await hook.result.bulkImportWorkers(CSV);
    });
    const [a, b] = callsOf(fetchMock, 'importWorkers').map((c) => (c.workers as { id: string }[]).map((w) => w.id));
    expect(b).toEqual(a);
  });
});

describe('team file contact columns (CHG-111)', () => {
  const t = (key: string, params?: Record<string, string>) => `${key}${params ? JSON.stringify(params) : ''}`;

  it('reads phone and email (trimmed, case kept), a local Peruvian number gets +51', () => {
    expect(readTeamRow(['Ana', 'Cook', 'grill', '987 654 321', ' Ana@Example.com '], 2, t)).toEqual({
      row: { name: 'Ana', role: 'Cook', skills: ['grill'], phone: '+51987654321', email: 'Ana@Example.com' },
    });
  });

  it('leaves out empty contact columns, so an old three-column file still imports', () => {
    expect(readTeamRow(['Bea', 'Server', ''], 3, t)).toEqual({ row: { name: 'Bea', role: 'Server', skills: [] } });
  });

  it('names the row and the reason for a bad phone or email', () => {
    expect(readTeamRow(['Ana', 'Cook', '', 'abc'], 4, t)).toEqual({
      error: 'csvErrors.rowError{"row":"4","error":"workerContact.errors.PHONE_INVALID"}',
    });
    expect(readTeamRow(['Ana', 'Cook', '', '', 'ana@'], 5, t)).toEqual({
      error: 'csvErrors.rowError{"row":"5","error":"workerContact.errors.EMAIL_INVALID"}',
    });
  });

  // QA round 2026-12-30: a name or role the validator refused reached the screen as the
  // validator's English sentence inside the Spanish row error.
  it('names the column and the problem in the screen language, never the validator\'s English', () => {
    expect(readTeamRow(['\u200B', 'Cook'], 2, t)).toEqual({
      error: 'csvErrors.textInvisible{"row":"2","field":"csvErrors.columns.name"}',
    });
    expect(readTeamRow(['Ana', 'Co\u202Eok'], 3, t)).toEqual({
      error: 'csvErrors.textControl{"row":"3","field":"csvErrors.columns.role"}',
    });
    expect(readTeamRow(['x'.repeat(101), 'Cook'], 4, t)).toEqual({
      error: 'csvErrors.textTooLong{"row":"4","field":"csvErrors.columns.name","max":"100"}',
    });
    expect(readTeamRow(['Ana', 'Cook', 'grill|\u2060'], 5, t)).toEqual({
      error: 'csvErrors.textInvisible{"row":"5","field":"csvErrors.columns.skills"}',
    });
  });

  it('sends phone and email with the import, and exports them as columns', async () => {
    const fetchMock = installFakeProxy(async (body: ProxyBody) => {
      if (body.action === 'listWorkers') {
        return { body: { workers: [{ id: 'w1', displayId: 'W-1', name: 'Ana, A.', role: 'Cook', skills: ['grill'], phone: '+51987654321', email: 'ana@example.com' }], hasMore: false } };
      }
      if (body.action === 'listWorkerAvailability') return { body: { availabilities: [], hasMore: false } };
      return { body: { success: true, added: 1, workers: [] } };
    });
    const hook = await renderHook(useProps, { accountId: 'acc-1' });
    await act(async () => {
      await hook.result.bulkImportWorkers('name,role,skills,phone,email\nBea,Server,,+52 55 1234 5678,bea@example.com');
    });
    expect(callsOf(fetchMock, 'importWorkers')[0]?.workers).toEqual([
      { id: expect.any(String), name: 'Bea', role: 'Server', skills: [], phone: '+525512345678', email: 'bea@example.com' },
    ]);
    expect(hook.result.exportWorkersCSV().split('\n')).toEqual(['name,role,skills,phone,email', '"Ana, A.",Cook,grill,\'+51987654321,ana@example.com']);
  });

  it('exports a cell a spreadsheet would run as a formula with a leading apostrophe, and imports it back as saved', async () => {
    const evil = '=HYPERLINK("http://example.test","pay")';
    installFakeProxy(async (body: ProxyBody) => {
      if (body.action === 'listWorkers') {
        return { body: { workers: [{ id: 'w1', displayId: 'W-1', name: evil, role: '@Cook', skills: ['-grill'], phone: '+51987654321', email: null }], hasMore: false } };
      }
      if (body.action === 'listWorkerAvailability') return { body: { availabilities: [], hasMore: false } };
      return { body: { success: true } };
    });
    const hook = await renderHook(useProps, { accountId: 'acc-1' });
    const line = hook.result.exportWorkersCSV().split('\n')[1];
    expect(line).toBe(`"'=HYPERLINK(""http://example.test"",""pay"")",'@Cook,'-grill,'+51987654321,`);
    // Round trip: the cells read back are the stored values, not the guarded text.
    const cells = [`'${evil}`, "'@Cook", "'-grill", "'+51987654321", ''];
    expect(readTeamRow(cells, 2, (k) => k)).toEqual({ row: { name: evil, role: '@Cook', skills: ['-grill'], phone: '+51987654321' } });
    expect(readTeamRow(["'Tis", 'Cook'], 3, (k) => k)).toEqual({ row: { name: "'Tis", role: 'Cook', skills: [] } });
  });
});

describe('readTeamCsv', () => {
  const t = (key: string, params?: Record<string, string>) => `${key}${params ? JSON.stringify(params) : ''}`;

  it('skips the header and blank rows and keeps the row numbers of the file', () => {
    const read = readTeamCsv('name,role\n\nAna,Cook\n,Cook', t);
    expect(read.rows).toEqual([]);
    expect(read.errors).toEqual(['csvErrors.nameRequired{"row":"4"}']);
    expect(readTeamCsv('Name,Role\nAna,Cook\n\nBea,Server', t).rows.map((r) => r.name)).toEqual(['Ana', 'Bea']);
  });

  it('refuses one person over the cap and takes exactly the cap', () => {
    const file = (n: number) => Array.from({ length: n }, (_, i) => `P${i},Cook`).join('\n');
    expect(readTeamCsv(file(IMPORT_WORKERS_MAX + 1), t)).toEqual({
      rows: [],
      errors: [`csvErrors.tooManyRows{"max":"${IMPORT_WORKERS_MAX}"}`],
    });
    expect(readTeamCsv(file(IMPORT_WORKERS_MAX), t).rows).toHaveLength(IMPORT_WORKERS_MAX);
  });

  it('reports bad rows before the cap, so the file is fixed first', () => {
    const rows = Array.from({ length: IMPORT_WORKERS_MAX + 1 }, (_, i) => (i === 3 ? ',Cook' : `P${i},Cook`));
    expect(readTeamCsv(rows.join('\n'), t).errors).toEqual(['csvErrors.nameRequired{"row":"4"}']);
  });
});
