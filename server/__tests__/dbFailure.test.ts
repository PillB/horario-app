/**
 * The proxy's database refusals (dbFailure), as the manager reads them. Only our own
 * trigger and constraint texts are recognised; any other database text stays a generic
 * 500 so schema names never reach the user (PR #62's error-leak rule). CHG-109 added
 * the CHECK roster_notified_needs_published (20261125000111_state_guards.sql).
 *
 * @jest-environment node
 */
type Failure = (context: string, error: { code?: string; message?: string } | null) => { status: number; body: { error?: string; code?: string; params?: Record<string, string> } };

let dbFailure: Failure;
beforeAll(() => {
  process.env.EXPO_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:1';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  jest.spyOn(console, 'error').mockImplementation(() => {});
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- load after env is set
  ({ dbFailure } = require('../../app/api/secure-proxy+api') as { dbFailure: Failure });
});
afterAll(() => jest.restoreAllMocks());

const answer = (code: string | undefined, message?: string) => {
  const r = dbFailure('test', { code, message });
  return { status: r.status, error: r.body.error };
};

describe('dbFailure', () => {
  it('turns the notified-needs-published CHECK into a sentence the manager can act on', () => {
    // The text Postgres 17 raises for the constraint (seen on the local database).
    expect(answer('23514', 'new row for relation "roster" violates check constraint "roster_notified_needs_published"')).toEqual({
      status: 409,
      error: 'Only a published shift can be marked as told. Publish it first',
    });
  });

  it('keeps any other CHECK violation a generic 500 that names nothing', () => {
    expect(answer('23514', 'new row for relation "roster" violates check constraint "roster_location_check"')).toEqual({
      status: 500,
      error: 'Database request failed',
    });
  });

  it('passes on the former-staff sentence of trigger roster_worker_active (CHG-110)', () => {
    // The text the trigger raises (20261130000115_former_staff.sql).
    expect(answer('23514', 'This person is former staff. Restore them on the team step before giving them shifts')).toEqual({
      status: 409,
      error: 'This person is former staff. Restore them on the team step before giving them shifts',
    });
  });

  it('passes on only our own overlap sentences', () => {
    expect(answer('23P01', 'This person already has a shift on 2026-12-01 from 08:00 to 16:00')).toEqual({
      status: 409,
      error: 'This person already has a shift on 2026-12-01 from 08:00 to 16:00. Reload and try again',
    });
    expect(answer('23P01', 'conflicting key value violates exclusion constraint "x_excl"')).toEqual({ status: 409, error: 'Conflicting record' });
  });

  it('passes on the availability overlap sentence, which names the slot in the way (CHG-110)', () => {
    // The text worker_availability_no_overlap raises (20261130000116).
    expect(answer('23P01', 'This person is already available on Mon from 08:00 to 16:00')).toEqual({
      status: 409,
      error: 'This person is already available on Mon from 08:00 to 16:00. Nothing was saved. Change the hours, or remove that slot first',
    });
  });

  it('maps duplicates and references, and anything unknown to 500', () => {
    expect(answer('23505', 'dup')).toEqual({ status: 409, error: 'Conflicting record' });
    expect(answer('23503', 'fk')).toEqual({ status: 409, error: 'Record is still referenced' });
    expect(answer('08006', 'connection lost')).toEqual({ status: 500, error: 'Database request failed' });
    expect(answer(undefined)).toEqual({ status: 500, error: 'Database request failed' });
    expect(dbFailure('test', null).status).toBe(500);
  });

  it('codes the refusals the app shows in Spanish, with the params read from the trigger sentence (CHG-110)', () => {
    const coded = (code: string, message: string) => {
      const { code: c, params } = dbFailure('test', { code, message }).body;
      return { code: c, params };
    };
    expect(coded('23P01', 'This person already has a shift on 2026-12-01 from 08:00:00 to 16:00:00')).toEqual({
      code: 'SHIFT_OVERLAP', params: { date: '2026-12-01', start: '08:00:00', end: '16:00:00' },
    });
    expect(coded('23P01', 'This person is already available on Mon from 08:00:00 to 16:00:00')).toEqual({
      code: 'AVAILABILITY_OVERLAP', params: { day: 'Mon', from: '08:00:00', to: '16:00:00' },
    });
    // The text template_times_no_overlap raises (20261121000106): a name with spaces is one param.
    expect(coded('23P01', 'With these times Ana María would be on two shifts at once on 2026-12-03. Move or remove that shift first')).toEqual({
      code: 'TEMPLATE_TIMES_OVERLAP', params: { name: 'Ana María', date: '2026-12-03' },
    });
    expect(coded('23514', 'This person is former staff. Restore them on the team step before giving them shifts')).toEqual({ code: 'WORKER_ARCHIVED', params: undefined });
    expect(coded('23505', 'dup')).toEqual({ code: 'CONFLICT', params: undefined });
    // An unknown database text gets no code: the app shows the generic sentence.
    expect(coded('08006', 'connection lost')).toEqual({ code: undefined, params: undefined });
  });

  it('codes the refusals of the CHG-111 red-team fixes (20261130000120)', () => {
    const coded = (code: string, message: string) => {
      const r = dbFailure('test', { code, message });
      return { status: r.status, code: r.body.code };
    };
    // Two offers of one shift at once: the second meets the index (Postgres' text), not a generic conflict.
    expect(coded('23505', 'duplicate key value violates unique constraint "shift_swap_requests_one_open_per_shift"')).toEqual({ status: 409, code: 'SWAP_ACTIVE' });
    expect(coded('23505', 'This clock in was already saved and clocked out')).toEqual({ status: 409, code: 'ATTENDANCE_ID_CLOSED' });
    expect(coded('23514', 'Clock in against a shift of today or yesterday')).toEqual({ status: 409, code: 'ATTENDANCE_SHIFT_NOT_NOW' });
    // A deadlock the database broke: retryable, never a 500.
    expect(coded('40P01', 'deadlock detected')).toEqual({ status: 409, code: 'RETRY_CONFLICT' });
    // Another unique index stays generic and names nothing.
    expect(coded('23505', 'duplicate key value violates unique constraint "workers_pkey"')).toEqual({ status: 409, code: 'CONFLICT' });
  });
});
