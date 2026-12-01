/**
 * @jest-environment node
 *
 * Lock order between remove_worker and the staff-request functions
 * (20261130000120_chg111_fixes.sql). remove_worker takes the roster lock, then
 * locks the person's row, then changes their swap and claim rows. Before the
 * fix, offer_shift, respond_to_swap and decide_worker_claim locked a swap or
 * claim row first and then the person's row (through the foreign key or FOR
 * UPDATE), so the two could wait on each other (40P01). Now they take the
 * roster lock first: a remove_worker that arrives while one of them is open
 * waits on that advisory lock, never on a row.
 *
 * pgTAP runs in one session; this needs two real connections. Skipped unless
 * SUPABASE_TEST_DB_URL is set.
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';

const DB_URL = process.env.SUPABASE_TEST_DB_URL;
const describeIfDb = DB_URL ? describe : describe.skip;

const run = randomUUID().slice(0, 8);

describeIfDb('remove_worker and the staff-request functions take the same first lock (local database)', () => {
  let held: Client;
  let other: Client;
  let admin: Client;

  const connect = async (asService: boolean) => {
    const client = new Client({ connectionString: DB_URL });
    await client.connect();
    if (asService) await client.query('set role service_role');
    return client;
  };

  beforeAll(async () => {
    [held, other, admin] = await Promise.all([connect(true), connect(true), connect(false)]);
  });
  afterAll(async () => {
    await Promise.all([held, other, admin].map((c) => c?.end()));
  });

  /** An account with Ana (u_ana) and Ben (u_ben), Cooks, and one draft shift of Ana's ten days ahead. */
  async function fixture(tag: string) {
    const account = `acct_lock_${tag}_${run}`;
    const [ana, ben, template, shift] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await admin.query(
      `insert into public.workers (id, account_id, name, role, user_id) values ($1, $3, 'Ana', 'Cook', 'u_ana'), ($2, $3, 'Ben', 'Cook', null)`,
      [ana, ben, account],
    );
    await admin.query(
      `insert into public.shift_templates (id, account_id, name, role, start_time, end_time, coverage) values ($1, $2, 'AM', 'Cook', '08:00', '16:00', 1)`,
      [template, account],
    );
    await admin.query(
      `insert into public.roster (id, account_id, date, worker_id, template_id, status) values ($1, $2, (now() at time zone 'UTC')::date + 10, $3, $4, 'Draft')`,
      [shift, account, ana, template],
    );
    return { account, ana, ben, template, shift };
  }

  /** What the other connection's backend is waiting on: 'advisory', 'transactionid', … or null when it is not waiting. */
  async function waitingOn(pid: number): Promise<string | null> {
    for (let i = 0; i < 20; i += 1) {
      const { rows } = await admin.query<{ locktype: string }>('select locktype from pg_locks where pid = $1 and not granted', [pid]);
      if (rows.length) return rows[0].locktype;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return null;
  }

  /** `first` runs in an open transaction on `held`; remove_worker(worker) then runs on `other`. */
  async function removeWhileOpen(account: string, worker: string, first: { sql: string; params: unknown[] }) {
    const pid = (await other.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0].pid;
    await held.query('begin');
    await held.query(first.sql, first.params);
    const removal = other.query<{ outcome: string }>(`select public.remove_worker($1, $2) ->> 'outcome' as outcome`, [account, worker]);
    const lock = await waitingOn(pid);
    await held.query('commit');
    const outcome = (await removal).rows[0].outcome;
    return { lock, outcome };
  }

  it("respond_to_swap: the taker's removal waits on the roster lock, then reopens the offer", async () => {
    const f = await fixture('respond');
    const swap = randomUUID();
    await admin.query(`update public.workers set user_id = 'u_ben' where id = $1`, [f.ben]);
    await held.query(`select public.offer_shift($1, 'u_ana', $2, $3, null, '')`, [f.account, swap, f.shift]);
    const result = await removeWhileOpen(f.account, f.ben, { sql: `select public.respond_to_swap($1, 'u_ben', $2, true)`, params: [f.account, swap] });
    // Before: remove_worker held the roster lock and waited on Ben's row ('transactionid' / 'tuple').
    expect(result).toEqual({ lock: 'advisory', outcome: 'deleted' });
    const { rows } = await admin.query('select status, taker_worker_id from public.shift_swap_requests where id = $1', [swap]);
    expect(rows).toEqual([{ status: 'offered', taker_worker_id: null }]);
  });

  it("offer_shift: the offerer's removal waits on the roster lock, then the offer goes with the shift", async () => {
    const f = await fixture('offer');
    const swap = randomUUID();
    const result = await removeWhileOpen(f.account, f.ana, {
      sql: `select public.offer_shift($1, 'u_ana', $2, $3, null, '')`,
      params: [f.account, swap, f.shift],
    });
    expect(result).toEqual({ lock: 'advisory', outcome: 'deleted' });
    const { rows } = await admin.query('select count(*)::int as n from public.shift_swap_requests where id = $1', [swap]);
    expect(rows).toEqual([{ n: 0 }]);
  });

  it('decide_worker_claim: removing the claimed person waits on the roster lock, then unlinks nobody twice', async () => {
    const f = await fixture('claim');
    const claim = randomUUID();
    await held.query(`select public.claim_worker($1, 'u_ben', $2, $3)`, [f.account, claim, f.ben]);
    const result = await removeWhileOpen(f.account, f.ben, {
      sql: `select public.decide_worker_claim($1, 'u_boss', $2, true)`,
      params: [f.account, claim],
    });
    expect(result).toEqual({ lock: 'advisory', outcome: 'deleted' });
    const { rows } = await admin.query('select count(*)::int as n from public.workers where id = $1', [f.ben]);
    expect(rows).toEqual([{ n: 0 }]);
  });
});
