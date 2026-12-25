import { useCallback, useEffect, useRef, useState } from 'react';
import { useOptionalT } from '@/hooks/useOptionalT';

import { getSessionToken } from '@/services/authToken';
import { fetchOrNetworkError, proxyErrorText } from '@/services/serverErrorLocale';
import type { PosSalesRow } from '@/services/forecastEngine';

const SECURE_PROXY_URL =
  process.env.EXPO_PUBLIC_SECURE_PROXY_URL ?? '/api/secure-proxy';

type ProxyResponse = {
  rows: { date: string; revenue: number; covers: number | null }[];
};

type UsePosDataResult = {
  sales: PosSalesRow[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
};

export const usePosData = (
  accountId: string,
  limit = 365,
): UsePosDataResult => {
  const [sales, setSales] = useState<PosSalesRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Read through a ref: a language change must not reload the sales (CHG-110).
  const t = useOptionalT();
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const token = await getSessionToken();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const response = await fetchOrNetworkError(SECURE_PROXY_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'listPosSales', accountId, limit }),
      });

      if (!response.ok) {
        const message =
          proxyErrorText(await response.json().catch(() => null)) ??
          `Proxy responded with ${response.status}`;
        setError(message);
        setSales([]);
        return;
      }

      const data = (await response.json()) as ProxyResponse;
      const rows: PosSalesRow[] = (data.rows ?? []).map((r) => ({
        date: r.date,
        revenue: r.revenue,
        covers: r.covers,
      }));

      setSales(rows);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to load POS data';
      // Do not log the message itself — it may embed PII from response bodies
      setError(tRef.current('forecastMsg.posLoadFailed'));
      setSales([]);
      // Suppress — callers observe the error state
      void message;
    } finally {
      setLoading(false);
    }
  }, [accountId, limit]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { sales, loading, error, refresh };
};