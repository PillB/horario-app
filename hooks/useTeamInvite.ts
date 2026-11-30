import { useCallback, useState } from 'react';

/**
 * Open / closed state of the team code modal on Home. Joining a team with the
 * code is not built (see TeamInviteModal), so there is no "joined" state and
 * no worker mode: the code is only shown, shared or replaced.
 */
export type UseTeamInviteReturn = {
  inviteModalVisible: boolean;
  openInvite: () => void;
  closeInvite: () => void;
};

export function useTeamInvite(): UseTeamInviteReturn {
  const [inviteModalVisible, setInviteModalVisible] = useState<boolean>(false);
  const openInvite = useCallback((): void => setInviteModalVisible(true), []);
  const closeInvite = useCallback((): void => setInviteModalVisible(false), []);
  return { inviteModalVisible, openInvite, closeInvite };
}
