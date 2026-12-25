/**
 * Who the signed-in user is in this account (`whoAmI`), loaded once per
 * account (CHG-111 red-team fix). Used to show manager-only cards, such as the
 * Hours report and its exports, to managers only. Null until loaded and on an
 * error, so a card gated on `canManage` stays hidden when the answer is not
 * known; the server refuses a member's write either way.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { fetchViewer } from '@/services/staffRequestService';
import type { Viewer } from '@/utils/staffRequests';

/**
 * The viewer with a reload, for a screen that stays mounted while the answer can
 * change elsewhere (a person picks their name on Profile, a manager confirms it;
 * CHG-164). A reload that fails keeps the last answer: a dropped connection must
 * not turn a staff screen into the manager's.
 */
export const useViewerState = (accountId: string): { viewer: Viewer | null; reload: () => Promise<void> } => {
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const requestRef = useRef(0);
  const reload = useCallback(async () => {
    const request = ++requestRef.current;
    const result = await fetchViewer();
    if (request === requestRef.current && result.ok) setViewer(result.data);
  }, []);
  useEffect(() => {
    setViewer(null);
    void reload();
  }, [accountId, reload]);
  return { viewer, reload };
};

export const useViewer = (accountId: string): Viewer | null => useViewerState(accountId).viewer;
