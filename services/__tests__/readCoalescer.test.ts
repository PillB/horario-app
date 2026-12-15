import { coalesceRead, resetCoalescedReads } from '@/services/readCoalescer';

const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => resetCoalescedReads());

describe('coalesceRead (CHG-142)', () => {
  it('runs one load for the same key asked twice in one turn', async () => {
    const load = jest.fn(async () => ({ rows: [1, 2] }));
    const [a, b] = await Promise.all([coalesceRead('k', load), coalesceRead('k', load)]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(a).toEqual({ rows: [1, 2] });
    expect(b).toEqual({ rows: [1, 2] });
  });

  it('runs a fresh load for a read that starts on a later turn, so a save in between is seen', async () => {
    let stored = 'before save';
    let release: () => void = () => {};
    const slow = () => new Promise<string>((resolve) => { const value = stored; release = () => resolve(value); });
    const first = coalesceRead('k', slow);
    await nextTurn();
    stored = 'after save';
    const second = coalesceRead('k', async () => stored);
    release();
    // The first read was still in flight; the second must not join it.
    expect(await first).toBe('before save');
    expect(await second).toBe('after save');
  });

  it('keeps different keys apart', async () => {
    const load = jest.fn(async (value: string) => value);
    const [a, b] = await Promise.all([coalesceRead('a', () => load('a')), coalesceRead('b', () => load('b'))]);
    expect([a, b]).toEqual(['a', 'b']);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('gives each caller its own lists, so sorting one in place leaves the other alone', async () => {
    const load = async () => ({ ok: true, data: [3, 1, 2] });
    const [a, b] = await Promise.all([coalesceRead('k', load), coalesceRead('k', load)]);
    a.data.sort();
    expect(a.data).toEqual([1, 2, 3]);
    expect(b.data).toEqual([3, 1, 2]);
  });

  it('passes a failure to every caller that joined', async () => {
    const load = jest.fn(async () => { throw new Error('offline'); });
    const results = await Promise.allSettled([coalesceRead('k', load), coalesceRead('k', load)]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(results.map((r) => (r.status === 'rejected' ? (r.reason as Error).message : 'ok'))).toEqual(['offline', 'offline']);
  });
});
