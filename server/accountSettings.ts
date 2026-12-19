/**
 * Account-wide settings (CHG-147): the value of one open position, used by Analytics and the
 * Demand step for a money figure next to the uncovered-position count.
 *
 *   getAccountSettings          any signed-in user of the account (a read)
 *   setUncoveredPositionValue   managers; not plan-gated (it changes no schedule)
 *
 * The currency is not the client's to choose: it must be the one currency of the account's
 * locations (utils/uncoveredValue.ts). The check reads the locations and then writes; a location
 * changed in between leaves a value in a currency the account no longer uses, which the client
 * then does not show (`uncoveredMoney` compares the currencies on every render).
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import type { AuthContext } from '@/server/proxyAuth';
import { accountCurrency, validateUncoveredValue, type UncoveredValueSetting } from '@/utils/uncoveredValue';

type Result = { status: number; body: unknown };
type DbError = { message?: string; code?: string } | null;
export type DbFailure = (context: string, error: DbError) => Result;

const ok = (body: unknown): Result => ({ status: 200, body });
const badRequest = (error: string): Result => ({ status: 400, body: { error } });

type SettingsRow = { uncovered_position_value: number | string | null; uncovered_position_currency: string | null };

const toSetting = (row: SettingsRow | null): UncoveredValueSetting => ({
  // numeric comes back from PostgREST as a number or, for large values, a string.
  value: row?.uncovered_position_value == null ? null : Number(row.uncovered_position_value),
  currency: row?.uncovered_position_currency ?? null,
});

export async function getAccountSettings(client: SupabaseClient, ctx: AuthContext, dbFailure: DbFailure): Promise<Result> {
  const { data, error } = await client
    .from('account_settings')
    .select('uncovered_position_value, uncovered_position_currency')
    .eq('account_id', ctx.accountId)
    .maybeSingle();
  if (error) return dbFailure('read account settings', error);
  return ok({ uncoveredPosition: toSetting(data as SettingsRow | null) });
}

export async function setUncoveredPositionValue(
  client: SupabaseClient,
  ctx: AuthContext,
  p: Record<string, unknown>,
  dbFailure: DbFailure,
): Promise<Result> {
  const checked = validateUncoveredValue(p.value);
  if (!checked.ok) return badRequest(checked.message);
  let currency: string | null = null;
  if (checked.value !== null) {
    const { data, error } = await client.from('locations').select('jurisdiction_code').eq('account_id', ctx.accountId).limit(500);
    if (error) return dbFailure('read locations', error);
    currency = accountCurrency((data as { jurisdiction_code: string }[]).map((r) => ({ jurisdictionCode: r.jurisdiction_code })));
    if (currency === null) return badRequest('Add a location first; with locations in more than one currency no single value can be set');
    if (p.currency !== currency) return badRequest(`currency must be ${currency}, the currency of this business's locations`);
  }
  const { data, error } = await client
    .from('account_settings')
    .upsert(
      {
        account_id: ctx.accountId,
        uncovered_position_value: checked.value,
        uncovered_position_currency: currency,
        updated_by: ctx.userId,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'account_id' },
    )
    .select('uncovered_position_value, uncovered_position_currency')
    .single();
  if (error) return dbFailure('save account settings', error);
  return ok({ uncoveredPosition: toSetting(data as SettingsRow) });
}
