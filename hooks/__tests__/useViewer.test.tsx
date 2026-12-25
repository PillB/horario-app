/** Who the reader is (CHG-111, CHG-164): a failed reload must not turn a staff screen into the manager's. */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { useViewerState } from '../useViewer';

const mockFetch = jest.fn();
jest.mock('@/services/staffRequestService', () => ({ fetchViewer: () => mockFetch() }));

type State = ReturnType<typeof useViewerState>;
let state!: State;
const Probe = ({ account }: { account: string }) => {
  state = useViewerState(account);
  return null;
};
const member = (userId: string) => ({ ok: true, data: { userId, canManage: false, worker: null, claim: null } });

it('keeps the last answer when a reload fails, and takes the new one when it works', async () => {
  mockFetch.mockResolvedValueOnce(member('first'));
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<Probe account="a" />); });
  expect(state.viewer?.userId).toBe('first');
  mockFetch.mockResolvedValueOnce({ ok: false, error: 'offline' });
  await act(async () => { await state.reload(); });
  expect(state.viewer?.canManage).toBe(false);
  mockFetch.mockResolvedValueOnce(member('second'));
  await act(async () => { await state.reload(); });
  expect(state.viewer?.userId).toBe('second');
  act(() => tree.unmount());
});

it('forgets the answer on a tenant switch, and drops the old tenant’s late one', async () => {
  let answerOld!: (value: unknown) => void;
  mockFetch.mockReturnValueOnce(new Promise((resolve) => { answerOld = resolve; }));
  let tree!: renderer.ReactTestRenderer;
  await act(async () => { tree = renderer.create(<Probe account="a" />); });
  mockFetch.mockResolvedValueOnce({ ok: false, error: 'offline' });
  await act(async () => { tree.update(<Probe account="b" />); });
  await act(async () => { answerOld(member('of-account-a')); });
  expect(state.viewer).toBeNull();
  act(() => tree.unmount());
});
