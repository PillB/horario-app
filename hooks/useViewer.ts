/**
 * Who the signed-in user is in this account (`whoAmI`), loaded once per
 * account (CHG-111 red-team fix). Used to show manager-only cards, such as the
 * Hours report and its exports, to managers only. Null until loaded and on an
 * error, so a card gated on `canManage` stays hidden when the answer is not
 * known; the server refuses a member's write either way.
 */
import { useEffect, useRef, useState } from 'react';

import { fetchViewer } from '@/services/staffRequestService';
import type { Viewer } from '@/utils/staffRequests';

export const useViewer = (accountId: string): Viewer | null => {
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const requestRef = useRef(0);
  useEffect(() => {
    const request = ++requestRef.current;
    setViewer(null);
    void fetchViewer().then((result) => {
      if (request === requestRef.current) setViewer(result.ok ? result.data : null);
    });
  }, [accountId]);
  return viewer;
};

/** True once the server said this user manages the account; false while unknown or for a member. */
export const useCanManage = (accountId: string): boolean => useViewer(accountId)?.canManage === true;
