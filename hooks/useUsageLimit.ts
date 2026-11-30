import { useCallback, useEffect, useRef, useState } from 'react';

import { TIER_LIMITS } from '@/constants/pricing';
import { getUsageLimit } from '@/services/usageService';

/** Auto-schedules a month on Gratis. Paid plans have no limit: the server says so in `canAutoAssign`. */
export const FREE_AUTO_ASSIGN_LIMIT = TIER_LIMITS.gratis.maxAutoSchedulesPerMonth;

type UsageLimitState = {
  count: number;
  canAutoAssign: boolean;
  loading: boolean;
};

export const useUsageLimit = (userId: string, accountId: string) => {
  const [state, setState] = useState<UsageLimitState>({
    count: 0,
    canAutoAssign: true, // optimistic default — fail open
    loading: true,
  });

  // Prevent stale async updates if userId/accountId changes
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++requestRef.current;
    const result = await getUsageLimit(userId, accountId);
    if (requestId !== requestRef.current) return;
    setState({
      count: result.success ? result.count : 0,
      canAutoAssign: result.success ? result.canAutoAssign : true,
      loading: false,
    });
  }, [userId, accountId]);

  useEffect(() => {
    load();
  }, [load]);

  // Runs are counted by the server in the same transaction that saves the shifts
  // (addRosterShifts with countAutoAssign, apply_auto_assign). The separate
  // "count first" call was removed in CHG-110: nothing called it, and a count in
  // its own request could be spent without the week being saved.
  return { ...state, refresh: load };
};
