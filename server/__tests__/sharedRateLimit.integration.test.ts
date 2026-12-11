/**
 * @jest-environment node
 *
 * public.consume_rate_limit (20261211000123_shared_rate_limit.sql, CHG-126) on
 * a real database, with real separate connections, because the property that
 * matters is what several server instances see at once:
 *   - a refusal writes nothing (the row's xmin, the id of the transaction that
 *     last wrote it, stays the same);
 *   - many requests racing at the limit let through exactly the limit;
 *   - a new window starts once the old one has passed, on the database clock;
 *   - idle counters are purged;
 *   - nonsense arguments are refused, and only service_role may call it.
 *
 * Skipped unless SUPABASE_TEST_DB_URL is set (CI: `supabase status -o env` DB_URL).
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';

const DB_URL = process.env.SUPABASE_TEST_DB_URL;
const describeIfDb = DB_URL ? describe : describe.skip;

const CONSUME = 'select allowed, retry_after_seconds from public.consume_rate_limit($1, $2, $3)';

describeIfDb('consume_rate_limit (local database)', () => {
  const opened: Client[] = [];
  const prefix = `it_${randomUUID().slice(0, 8)}`;
  let admin: Client;

  const connect = async (role: string | null) => {
    const client = new Client({ connectionString: DB_URL });
    await client.connect();
    if (role) await client.query(`set role ${role}`);
    opened.push(client);
    return client;
  };

  const consume = async (client: Client, bucket: string, limit: number, windowSeconds: number) =>
    (await client.query<{ allowed: boolean; retry_after_seconds: number }>(CONSUME, [bucket, limit, windowSeconds])).rows[0];

  const stored = async (bucket: string) =>
    (await admin.query<{ hits: number; xmin: string; xmax: string }>('select hits, xmin::text, xmax::text from public.api_rate_limits where bucket = $1', [bucket])).rows[0];

  beforeAll(async () => {
    admin = await connect(null);
  });

  afterAll(async () => {
    await admin.query('delete from public.api_rate_limits where bucket like $1', [`${prefix}%`]);
    await Promise.all(opened.map((c) => c.end()));
  });

  it('allows up to the limit, then refuses without writing the row', async () => {
    const service = await connect('service_role');
    const bucket = `${prefix}:shifts`;
    const answers = [];
    for (let i = 0; i < 3; i++) answers.push((await consume(service, bucket, 3, 60)).allowed);
    expect(answers).toEqual([true, true, true]);
    const before = await stored(bucket);
    expect(before.hits).toBe(3);

    const refused = await consume(service, bucket, 3, 60);
    expect(refused.allowed).toBe(false);
    expect(refused.retry_after_seconds).toBeGreaterThanOrEqual(1);
    expect(refused.retry_after_seconds).toBeLessThanOrEqual(60);
    // Same xmin and xmax: the refused request neither wrote nor locked the row.
    expect(await stored(bucket)).toEqual(before);
  });

  it('lets through exactly the limit when ten connections race', async () => {
    const bucket = `${prefix}:race`;
    const clients = await Promise.all(Array.from({ length: 10 }, () => connect('service_role')));
    const answers = await Promise.all(clients.map((c) => consume(c, bucket, 5, 60)));
    expect(answers.filter((a) => a.allowed)).toHaveLength(5);
    expect((await stored(bucket)).hits).toBe(5);
  });

  it('starts a new window once the old one has passed', async () => {
    const service = await connect('service_role');
    const bucket = `${prefix}:window`;
    expect((await consume(service, bucket, 1, 1)).allowed).toBe(true);
    expect((await consume(service, bucket, 1, 1)).allowed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect((await consume(service, bucket, 1, 1)).allowed).toBe(true);
    expect((await stored(bucket)).hits).toBe(1);
  });

  it('keeps buckets apart', async () => {
    const service = await connect('service_role');
    expect((await consume(service, `${prefix}:a`, 1, 60)).allowed).toBe(true);
    expect((await consume(service, `${prefix}:a`, 1, 60)).allowed).toBe(false);
    expect((await consume(service, `${prefix}:b`, 1, 60)).allowed).toBe(true);
  });

  it.each([
    ['a limit of 0', 'x:zero', 0, 60],
    ['a window of 0', 'x:zero', 5, 0],
    ['a bucket of 2 characters', 'ab', 5, 60],
    ['a bucket of 301 characters', 'x'.repeat(301), 5, 60],
  ])('refuses %s with 22023 and writes nothing', async (_label, bucket, limit, windowSeconds) => {
    const service = await connect('service_role');
    await expect(consume(service, `${bucket}`, limit, windowSeconds)).rejects.toMatchObject({ code: '22023' });
    expect(await stored(bucket)).toBeUndefined();
  });

  it('purges counters idle longer than asked, keeps the rest, and refuses to keep less than an hour', async () => {
    const service = await connect('service_role');
    await admin.query(
      `insert into public.api_rate_limits (bucket, window_start, hits) values ($1, now() - interval '2 days', 1), ($2, now(), 1)`,
      [`${prefix}:old`, `${prefix}:fresh`],
    );
    const removed = (await service.query<{ n: number }>('select public.purge_rate_limits() as n')).rows[0].n;
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(await stored(`${prefix}:old`)).toBeUndefined();
    expect(await stored(`${prefix}:fresh`)).toBeDefined();
    await expect(service.query(`select public.purge_rate_limits(interval '59 minutes')`)).rejects.toMatchObject({ code: '22023' });
  });

  it.each(['anon', 'authenticated'])('is closed to %s, as is the table', async (role) => {
    const client = await connect(role);
    await expect(consume(client, `${prefix}:${role}`, 5, 60)).rejects.toMatchObject({ code: '42501' });
    await expect(client.query('select * from public.api_rate_limits')).rejects.toMatchObject({ code: '42501' });
    await expect(client.query('select public.purge_rate_limits()')).rejects.toMatchObject({ code: '42501' });
  });
});
