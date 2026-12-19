/**
 * The value of one open position and the account's currency (CHG-147), for the money figure
 * next to the uncovered-position count in Analytics and the Demand step.
 *
 * `currency` is the one currency of the account's locations, or null (no location, or several
 * currencies), in which case no value can be set and no money is shown. `reloadSignal` reloads
 * on each focus of the tab, like the other Analytics hooks.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { getUncoveredValue, listLocations, setUncoveredValue } from '@/services/locationService';
import { accountCurrency, type UncoveredValueSetting } from '@/utils/uncoveredValue';

export type UseUncoveredValue = {
  setting: UncoveredValueSetting | null;
  currency: string | null;
  loaded: boolean;
  error: string | null;
  saving: boolean;
  /** Saves a value (null clears it); resolves to an error text or null. */
  save: (value: number | null) => Promise<string | null>;
};

export function useUncoveredValue(accountId: string, reloadSignal = 0): UseUncoveredValue {
  const [setting, setSetting] = useState<UncoveredValueSetting | null>(null);
  const [currency, setCurrency] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestIdRef = useRef(0);

  useEffect(() => {
    const requestId = ++requestIdRef.current;
    void Promise.all([listLocations(), getUncoveredValue()]).then(([locations, value]) => {
      if (requestId !== requestIdRef.current) return;
      if (!locations.ok || !value.ok) {
        setError(!locations.ok ? locations.error : (value as { error: string }).error);
        return;
      }
      setError(null);
      setCurrency(accountCurrency(locations.data));
      setSetting(value.data);
      setLoaded(true);
    });
  }, [accountId, reloadSignal]);

  const save = useCallback(async (value: number | null): Promise<string | null> => {
    setSaving(true);
    const result = await setUncoveredValue(value, value === null ? null : currency);
    setSaving(false);
    if (!result.ok) return result.error;
    // A save made after a newer load started still wins: it is the user's latest action.
    requestIdRef.current += 1;
    setSetting(result.data);
    return null;
  }, [currency]);

  return { setting, currency, loaded, error, saving, save };
}
