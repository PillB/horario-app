/**
 * @jest-environment node
 *
 * The value per open position (CHG-147): the server, not the client, decides its currency.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import { getAccountSettings, setUncoveredPositionValue } from '@/server/accountSettings';
import type { AuthContext } from '@/server/proxyAuth';

const ctx = { accountId: 'acc-1', userId: 'user-1' } as AuthContext;
const dbFailure = jest.fn((context: string) => ({ status: 500, body: { error: context } }));

/** A client whose `locations` read returns `jurisdictions` and whose upsert echoes the row. */
function fakeClient(jurisdictions: string[], stored: Record<string, unknown> | null = null) {
  const upserts: Record<string, unknown>[] = [];
  const client = {
    from: (table: string) => {
      if (table === 'locations') {
        return { select: () => ({ eq: () => ({ limit: async () => ({ data: jurisdictions.map((j) => ({ jurisdiction_code: j })), error: null }) }) }) };
      }
      return {
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: stored, error: null }) }) }),
        upsert: (row: Record<string, unknown>) => {
          upserts.push(row);
          return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
        },
      };
    },
  } as unknown as SupabaseClient;
  return { client, upserts };
}

describe('setUncoveredPositionValue', () => {
  it('stores the value in the currency of the account\'s locations, with the session\'s account and user', async () => {
    const { client, upserts } = fakeClient(['PE']);
    const result = await setUncoveredPositionValue(client, ctx, { value: 150, currency: 'PEN' }, dbFailure);
    expect(result).toEqual({ status: 200, body: { uncoveredPosition: { value: 150, currency: 'PEN' } } });
    expect(upserts[0]).toMatchObject({ account_id: 'acc-1', updated_by: 'user-1', uncovered_position_value: 150, uncovered_position_currency: 'PEN' });
  });

  it('refuses a currency the locations do not use', async () => {
    const { client, upserts } = fakeClient(['PE']);
    const result = await setUncoveredPositionValue(client, ctx, { value: 150, currency: 'USD' }, dbFailure);
    expect(result.status).toBe(400);
    expect(JSON.stringify(result.body)).toContain('currency must be PEN');
    expect(upserts).toHaveLength(0);
  });

  it('refuses a value with no location, or with locations in two currencies', async () => {
    for (const jurisdictions of [[], ['PE', 'MX']]) {
      const { client, upserts } = fakeClient(jurisdictions);
      const result = await setUncoveredPositionValue(client, ctx, { value: 150, currency: 'PEN' }, dbFailure);
      expect(result.status).toBe(400);
      expect(upserts).toHaveLength(0);
    }
  });

  it('refuses an invalid value before reading anything', async () => {
    const { client, upserts } = fakeClient(['PE']);
    expect((await setUncoveredPositionValue(client, ctx, { value: -1, currency: 'PEN' }, dbFailure)).status).toBe(400);
    expect((await setUncoveredPositionValue(client, ctx, { value: '150', currency: 'PEN' }, dbFailure)).status).toBe(400);
    expect(upserts).toHaveLength(0);
  });

  it('clears the value and its currency together, whatever currency was sent', async () => {
    const { client, upserts } = fakeClient([]);
    const result = await setUncoveredPositionValue(client, ctx, { value: null, currency: 'XYZ' }, dbFailure);
    expect(result.status).toBe(200);
    expect(upserts[0]).toMatchObject({ uncovered_position_value: null, uncovered_position_currency: null });
  });
});

describe('getAccountSettings', () => {
  it('reads numeric values PostgREST sends as strings, and nulls before anything is set', async () => {
    const stored = fakeClient([], { uncovered_position_value: '1250.50', uncovered_position_currency: 'PEN' });
    expect((await getAccountSettings(stored.client, ctx, dbFailure)).body).toEqual({ uncoveredPosition: { value: 1250.5, currency: 'PEN' } });
    const empty = fakeClient([], null);
    expect((await getAccountSettings(empty.client, ctx, dbFailure)).body).toEqual({ uncoveredPosition: { value: null, currency: null } });
  });
});
