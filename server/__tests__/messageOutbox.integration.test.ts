/**
 * @jest-environment node
 *
 * Two dispatchers claiming the message outbox at the same time
 * (20261130000119_message_outbox.sql, CHG-111). pgTAP runs in one session, so
 * it cannot hold one claim open while another runs; this test uses two real
 * connections. Connection 1 claims inside an open transaction; connection 2
 * claims meanwhile. With FOR UPDATE SKIP LOCKED connection 2 must neither wait
 * nor take connection 1's rows, so no message is sent twice by two workers.
 *
 * Skipped unless SUPABASE_TEST_DB_URL is set (CI: `supabase status -o env` DB_URL).
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';

const DB_URL = process.env.SUPABASE_TEST_DB_URL;
const describeIfDb = DB_URL ? describe : describe.skip;

const account = `acct_outbox_race_${randomUUID().slice(0, 8)}`;
const workerId = randomUUID();
const rowIds = Array.from({ length: 6 }, () => randomUUID());

/** Claims and keeps only this run's rows (other accounts' rows may be due in a shared database). */
const CLAIM = `select id::text, attempts from public.claim_outbox(array['email'], 3, 60) where account_id = $1`;

describeIfDb('two dispatchers claiming at the same time (local database)', () => {
  let held: Client;
  let other: Client;
  let admin: Client;

  const connect = async (role: string | null) => {
    const client = new Client({ connectionString: DB_URL });
    await client.connect();
    if (role) await client.query(`set role ${role}`);
    return client;
  };

  beforeAll(async () => {
    [held, other, admin] = await Promise.all([connect('service_role'), connect('service_role'), connect(null)]);
    await admin.query(`insert into public.workers (id, account_id, name, role) values ($1, $2, 'Ana', 'Cook')`, [workerId, account]);
    // Due long ago, so these rows come first in claim order whatever else is queued.
    for (const [i, id] of rowIds.entries()) {
      await admin.query(
        `insert into public.message_outbox (id, account_id, kind, worker_id, week_start, channel, payload, dedupe_key, next_attempt_at)
         values ($1, $2, 'note', $3, '2099-03-02', 'email', '{"text":"x"}', $4, '1999-01-01'::timestamptz + make_interval(secs => $5))`,
        [id, account, workerId, `race:${id}`, i],
      );
    }
  });

  afterAll(async () => {
    // The worker's rows cascade.
    await admin?.query('delete from public.workers where id = $1', [workerId]).catch(() => undefined);
    await Promise.all([held, other, admin].map((c) => c?.end()));
  });

  /** Whether a promise settles within ms (false = still waiting on a lock). */
  const settlesWithin = (p: Promise<unknown>, ms: number) =>
    Promise.race([p.then(() => true, () => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))]);

  it('the second claim skips the rows the first one holds, without waiting', async () => {
    await held.query('begin');
    const first = (await held.query<{ id: string; attempts: number }>(CLAIM, [account])).rows;
    expect(first.map((r) => r.id).sort()).toEqual(rowIds.slice(0, 3).sort());

    const secondQuery = other.query<{ id: string; attempts: number }>(CLAIM, [account]);
    expect(await settlesWithin(secondQuery, 2000)).toBe(true);
    const second = (await secondQuery).rows;
    await held.query('commit');

    expect(second.map((r) => r.id).sort()).toEqual(rowIds.slice(3).sort());
    expect([...first, ...second].every((r) => r.attempts === 1)).toBe(true);

    const states = await admin.query<{ status: string; n: string }>(
      `select status, count(*)::text as n from public.message_outbox where account_id = $1 group by status`,
      [account],
    );
    expect(states.rows).toEqual([{ status: 'sending', n: '6' }]);
  });

  it('a leased row is not claimed again until its lease ends', async () => {
    expect((await other.query(CLAIM, [account])).rows).toEqual([]);
  });
});
