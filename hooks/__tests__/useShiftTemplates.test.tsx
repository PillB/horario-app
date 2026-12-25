import { act } from 'react-test-renderer';

import { useShiftTemplates } from '../useShiftTemplates';
import { callsOf, flush, installFakeProxy, renderHook, type ProxyReply } from '../testUtils/fakeProxy';

const T1 = '33333333-3333-4333-8333-333333333333';
const dbTemplate = { id: T1, accountId: 'acc-1', name: 'Morning', role: 'Support', startTime: '09:00', endTime: '17:00', coverage: 2 };

const proxy = (overrides: Record<string, ProxyReply> = {}) =>
  installFakeProxy((body) => {
    if (overrides[body.action]) return overrides[body.action];
    if (body.action === 'listShiftTemplates') return { body: { templates: [dbTemplate], hasMore: false } };
    if (body.action === 'upsertShiftTemplate') return { body: { success: true, template: { accountId: 'acc-1', ...(body.template as object) } } };
    return { body: { success: true } };
  });

describe('useShiftTemplates', () => {
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warnSpy.mockRestore());

  it('loads templates and maps startTime/endTime → start/end', async () => {
    proxy();
    const hook = await renderHook(useShiftTemplates, 'acc-1');
    expect(hook.result.loaded).toBe(true);
    expect(hook.result.shiftTemplates).toEqual([{ id: T1, name: 'Morning', role: 'Support', start: '09:00', end: '17:00', coverage: 2 }]);
  });

  it('reports a proxy error instead of an empty list', async () => {
    proxy({ listShiftTemplates: { status: 500, body: { error: 'Database request failed' } } });
    const hook = await renderHook(useShiftTemplates, 'acc-1');
    expect(hook.result.error).toBe('Database request failed');
    expect(hook.result.loaded).toBe(false);
    expect(hook.result.loading).toBe(false);
  });

  it('reports a network failure', async () => {
    (global as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockRejectedValue(new Error('Network down'));
    const hook = await renderHook(useShiftTemplates, 'acc-1');
    expect(hook.result.error).toBe('Network error. Please check your connection.');
  });

  it('adds an overnight template and keeps the stored row', async () => {
    const fetchMock = proxy();
    const hook = await renderHook(useShiftTemplates, 'acc-1');
    let result!: Awaited<ReturnType<typeof hook.result.addShiftTemplate>>;
    await act(async () => {
      result = await hook.result.addShiftTemplate('Night', 'Support', '22:00', '06:00', 1);
    });
    expect(result.success).toBe(true);
    const sent = callsOf(fetchMock, 'upsertShiftTemplate')[0].template as Record<string, unknown>;
    expect(sent).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: 'Night', role: 'Support', startTime: '22:00', endTime: '06:00', coverage: 1 });
    expect(hook.result.shiftTemplates.map((t) => t.name)).toEqual(['Morning', 'Night']);
  });

  it('sends a planned break and reads it back from the stored row (CHG-128)', async () => {
    const fetchMock = proxy();
    const hook = await renderHook(useShiftTemplates, 'acc-1');
    await act(async () => {
      await hook.result.addShiftTemplate('Night', 'Support', '22:00', '06:00', 1, { breakMinutes: 30, breakStart: '02:00', breakPaid: false });
    });
    const sent = callsOf(fetchMock, 'upsertShiftTemplate')[0].template as Record<string, unknown>;
    expect(sent).toMatchObject({ breakMinutes: 30, breakStart: '02:00', breakPaid: false });
    expect(hook.result.shiftTemplates.find((t) => t.name === 'Night')).toMatchObject({ breakMinutes: 30, breakStart: '02:00', breakPaid: false });
  });

  it('an edit without break fields leaves the break out of the request; 0 minutes sends the removal (CHG-128)', async () => {
    const stored = { ...dbTemplate, breakMinutes: 45, breakStart: '13:00', breakPaid: true };
    const fetchMock = proxy({ listShiftTemplates: { body: { templates: [stored], hasMore: false } } });
    const hook = await renderHook(useShiftTemplates, 'acc-1');
    expect(hook.result.shiftTemplates[0]).toMatchObject({ breakMinutes: 45, breakStart: '13:00', breakPaid: true });
    const fields = { name: 'Morning shift', role: 'Support', startTime: '09:00', endTime: '17:00', coverage: 2 };
    await act(async () => {
      await hook.result.updateShiftTemplate(T1, fields);
    });
    // The server keeps the stored break when the request names none (an older client's edit).
    const kept = callsOf(fetchMock, 'upsertShiftTemplate')[0].template as Record<string, unknown>;
    expect(Object.keys(kept).filter((k) => k.startsWith('break'))).toEqual([]);
    await act(async () => {
      await hook.result.updateShiftTemplate(T1, { ...fields, breakMinutes: 0, breakStart: null });
    });
    const cleared = callsOf(fetchMock, 'upsertShiftTemplate')[1].template as Record<string, unknown>;
    expect(cleared).toMatchObject({ breakMinutes: 0, breakStart: null, breakPaid: false });
    expect(hook.result.shiftTemplates[0].breakMinutes).toBeUndefined();
  });

  it('rolls back a template the server refuses', async () => {
    proxy({ upsertShiftTemplate: { status: 409, body: { error: 'Conflicting record' } } });
    const hook = await renderHook(useShiftTemplates, 'acc-1');
    let result!: Awaited<ReturnType<typeof hook.result.addShiftTemplate>>;
    await act(async () => {
      result = await hook.result.addShiftTemplate('Night', 'Support', '22:00', '06:00', 1);
    });
    expect(result).toEqual({ success: false, error: 'Conflicting record' , status: 409 });
    expect(hook.result.shiftTemplates.map((t) => t.name)).toEqual(['Morning']);
  });

  it('refuses a zero-length template before sending it', async () => {
    const fetchMock = proxy();
    const hook = await renderHook(useShiftTemplates, 'acc-1');
    let result!: Awaited<ReturnType<typeof hook.result.addShiftTemplate>>;
    await act(async () => {
      result = await hook.result.addShiftTemplate('Zero', 'Support', '08:00', '08:00', 1);
    });
    expect(result).toEqual({ success: false, error: 'startTime and endTime must differ' });
    expect(callsOf(fetchMock, 'upsertShiftTemplate')).toHaveLength(0);
  });

  it('restores a template whose update is refused', async () => {
    proxy({ upsertShiftTemplate: { status: 500, body: { error: 'Database request failed' } } });
    const hook = await renderHook(useShiftTemplates, 'acc-1');
    await act(async () => {
      await hook.result.updateShiftTemplate(T1, { name: 'Early', role: 'Support', startTime: '06:00', endTime: '14:00', coverage: 3 });
    });
    expect(hook.result.shiftTemplates[0]).toMatchObject({ name: 'Morning', start: '09:00', coverage: 2 });
  });

  it('sends the stored updatedAt with an edit and none with an add (CHG-098)', async () => {
    const stamp = '2026-11-13T09:00:00.654321+00:00';
    const fetchMock = proxy({ listShiftTemplates: { body: { templates: [{ ...dbTemplate, updatedAt: stamp }], hasMore: false } } });
    const hook = await renderHook(useShiftTemplates, 'acc-1');
    await act(async () => {
      await hook.result.updateShiftTemplate(T1, { name: 'Early', role: 'Support', startTime: '06:00', endTime: '14:00', coverage: 3 });
    });
    await act(async () => {
      await hook.result.addShiftTemplate('Late', 'Support', '14:00', '22:00', 1);
    });
    const sent = callsOf(fetchMock, 'upsertShiftTemplate');
    expect(sent[0].ifUpdatedAt).toBe(stamp);
    expect(sent[1]).not.toHaveProperty('ifUpdatedAt');
  });

  it('puts a template back when the delete is refused because shifts use it', async () => {
    proxy({ deleteShiftTemplate: { status: 409, body: { error: 'Record is still referenced' } } });
    const hook = await renderHook(useShiftTemplates, 'acc-1');
    let result!: Awaited<ReturnType<typeof hook.result.removeShiftTemplate>>;
    await act(async () => {
      result = await hook.result.removeShiftTemplate(T1);
    });
    await flush();
    expect(result).toEqual({ success: false, error: 'Record is still referenced' , status: 409 });
    expect(hook.result.shiftTemplates.map((t) => t.id)).toEqual([T1]);
  });

  describe('addShiftTemplates (CHG-110: a playbook is one request, all or none)', () => {
    const playbook = [
      { name: 'Morning Prep', role: 'Kitchen', startTime: '06:00', endTime: '09:00', coverage: 2 },
      { name: 'Floor Open', role: 'Server', startTime: '09:00', endTime: '14:00', coverage: 3 },
    ];
    const stored = (t: Record<string, unknown>) => ({ accountId: 'acc-1', ...t });

    it('sends every template with its client id in one request and shows the stored rows after a reload', async () => {
      let listed = [dbTemplate];
      const fetchMock = proxy({
        addShiftTemplates: { body: { success: true, results: [] } },
      });
      fetchMock.mockImplementation(async (_url: string, options: RequestInit) => {
        const body = JSON.parse(options.body as string) as { action: string; templates?: Record<string, unknown>[] };
        if (body.action === 'listShiftTemplates') return { ok: true, status: 200, json: async () => ({ templates: listed, hasMore: false }) };
        listed = [dbTemplate, ...(body.templates ?? []).map(stored) as typeof listed];
        const results = (body.templates ?? []).map((t) => ({ id: t.id, outcome: 'added', template: stored(t) }));
        return { ok: true, status: 200, json: async () => ({ success: true, results }) };
      });
      const hook = await renderHook(useShiftTemplates, 'acc-1');
      let result!: Awaited<ReturnType<typeof hook.result.addShiftTemplates>>;
      await act(async () => { result = await hook.result.addShiftTemplates(playbook); });
      expect(result.success).toBe(true);
      const sent = callsOf(fetchMock, 'addShiftTemplates');
      expect(sent).toHaveLength(1);
      expect(sent[0].templates).toEqual(playbook.map((t) => ({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), ...t })));
      expect(callsOf(fetchMock, 'upsertShiftTemplate')).toEqual([]);
      expect(hook.result.shiftTemplates.map((t) => t.name)).toEqual(['Morning', 'Morning Prep', 'Floor Open']);
    });

    it('sends the same ids again after a failed save, so a retry is the same rows; new ids once it succeeded', async () => {
      let fail = true;
      const fetchMock = proxy();
      fetchMock.mockImplementation(async (_url: string, options: RequestInit) => {
        const body = JSON.parse(options.body as string) as { action: string; templates?: Record<string, unknown>[] };
        if (body.action === 'listShiftTemplates') return { ok: true, status: 200, json: async () => ({ templates: [dbTemplate], hasMore: false }) };
        if (fail) return { ok: false, status: 503, json: async () => ({ error: 'Service unavailable' }) };
        const results = (body.templates ?? []).map((t) => ({ id: t.id, outcome: 'added', template: stored(t) }));
        return { ok: true, status: 200, json: async () => ({ success: true, results }) };
      });
      const hook = await renderHook(useShiftTemplates, 'acc-1');
      let first!: Awaited<ReturnType<typeof hook.result.addShiftTemplates>>;
      await act(async () => { first = await hook.result.addShiftTemplates(playbook); });
      expect(first).toEqual({ success: false, error: 'Service unavailable' });
      fail = false;
      await act(async () => { await hook.result.addShiftTemplates(playbook); });
      await act(async () => { await hook.result.addShiftTemplates(playbook); });
      const ids = callsOf(fetchMock, 'addShiftTemplates').map((b) => (b.templates as { id: string }[]).map((t) => t.id));
      expect(ids[1]).toEqual(ids[0]);
      expect(ids[2][0]).not.toBe(ids[0][0]);
    });

    it('refuses an invalid template before any request', async () => {
      const fetchMock = proxy();
      const hook = await renderHook(useShiftTemplates, 'acc-1');
      let result!: Awaited<ReturnType<typeof hook.result.addShiftTemplates>>;
      await act(async () => { result = await hook.result.addShiftTemplates([{ ...playbook[0], endTime: '06:00' }]); });
      expect(result).toEqual({ success: false, error: 'startTime and endTime must differ' });
      expect(callsOf(fetchMock, 'addShiftTemplates')).toEqual([]);
    });
  });
});
