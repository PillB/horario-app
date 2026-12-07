import { proxyFetch } from '@/services/proxyTransport';


type UsageLimitResult =
  | { success: true; count: number; canAutoAssign: boolean }
  | { success: false; error: string };

const proxyPost = async <T>(body: unknown): Promise<T | null> => {
  try {
    const res = await proxyFetch(body as Record<string, unknown>);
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
