/**
 * In a Claude artifact the account comes from `whoAmI` through the connector
 * (CHG-112), because the page has no Clerk session of its own.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { IdentityProvider, useIdentity } from '@/contexts/IdentityContext';
import { fetchViewer } from '@/services/staffRequestService';

jest.mock('@/services/staffRequestService', () => ({ fetchViewer: jest.fn() }));

const mockedFetchViewer = fetchViewer as jest.MockedFunction<typeof fetchViewer>;

type Identity = { accountId: string; userId: string; isLoaded: boolean };

const renderIdentity = async (): Promise<Identity[]> => {
  const seen: Identity[] = [];
  const Probe = () => {
    seen.push(useIdentity());
    return null;
  };
  await act(async () => {
    renderer.create(
      <IdentityProvider>
        <Probe />
      </IdentityProvider>,
    );
  });
  return seen;
};

afterEach(() => {
  delete process.env.EXPO_PUBLIC_RUNTIME;
  mockedFetchViewer.mockReset();
});

it('is not loaded until whoAmI answers, then uses its account and user', async () => {
  process.env.EXPO_PUBLIC_RUNTIME = 'artifact';
  mockedFetchViewer.mockResolvedValue({ ok: true, data: { userId: 'user_7', accountId: 'org_3', canManage: true, worker: null, claim: null } });
  const seen = await renderIdentity();
  expect(seen[0].isLoaded).toBe(false);
  expect(seen[seen.length - 1]).toEqual({ accountId: 'org_3', userId: 'user_7', isLoaded: true });
});

it('resolves to the defaults when the connector is missing, so screens show its message instead of waiting', async () => {
  process.env.EXPO_PUBLIC_RUNTIME = 'artifact';
  mockedFetchViewer.mockResolvedValue({ ok: false, error: 'Horario is not connected' });
  const seen = await renderIdentity();
  expect(seen[seen.length - 1]).toMatchObject({ isLoaded: true });
});

it('does not call whoAmI on the web', async () => {
  const seen = await renderIdentity();
  expect(mockedFetchViewer).not.toHaveBeenCalled();
  expect(seen[0].isLoaded).toBe(true);
});
