import { getSessionToken } from '@/services/authToken';
import { fetchOrNetworkError } from '@/services/serverErrorLocale';

const SECURE_PROXY_URL =
  process.env.EXPO_PUBLIC_SECURE_PROXY_URL ?? '/api/secure-proxy';

type UsageLimitResult =
  | { success: true; count: number; canAutoAssign: boolean }
  | { success: false; error: string };

const proxyPost = async <T>(body: unknown): Promise<T | null> => {
  try {
    const token = await getSessionToken();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    const res = await fetchOrNetworkError(SECURE_PROXY_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
};

export const getUsageLimit = async (
  userId: string,
  accountId: string
): Promise<UsageLimitResult> => {
  const data = await proxyPost<{ count: number; canAutoAssign: boolean }>({
    action: 'getUsageLimit',
    userId,
    accountId,
  });
  if (!data) return { success: true, count: 0, canAutoAssign: true }; // fail open
  return { success: true, count: data.count, canAutoAssign: data.canAutoAssign };
};
