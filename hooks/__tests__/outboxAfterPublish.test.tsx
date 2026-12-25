/**
 * "Messages to send" after a publish (CHG-156). On the 2026-12-25 walkthrough a week of 15
 * shifts was published and the list said "Messages to send (0)" until a reload, while the
 * database held 6 queued messages. Cause: the roster changes before its save is sent, the
 * list reloaded on that change, and the read reached the server before the publish had
 * committed (the database writes the messages in the same transaction). Nothing reloaded
 * it after the answer. The fake server below holds the messages back until the publish
 * answers, as the real one does.
 */
import { act } from 'react-test-renderer';

import { useRosterMessages } from '@/components/scheduler/MessagesToSend';
import { useRoster } from '../useRoster';
import { callsOf, deferred, flush, installFakeProxy, renderHook, type ProxyBody } from '../testUtils/fakeProxy';

jest.mock('@/contexts/LocaleContext', () => ({
  useT: () => ({ t: (key: string) => key, langCode: 'en' }),
}));

const W1 = '11111111-1111-4111-8111-111111111111';
const T1 = '33333333-3333-4333-8333-333333333333';
const S1 = '44444444-4444-4444-8444-444444444444';

const shift = (status: 'Draft' | 'Published') => ({
  accountId: 'acc-1', id: S1, date: '2026-12-28', workerId: W1, templateId: T1, location: '', status, notified: false,
});
const message = {
  id: 'm1', kind: 'shift_published', workerId: W1, rosterId: S1, rosterIds: [S1], weekStart: '2026-12-28', channel: 'whatsapp_link',
  payload: {}, body: null, status: 'queued', attempts: 0, lastError: null, sentVia: null,
};

const useBoth = ({ accountId }: { accountId: string }) => {
  const roster = useRoster(accountId);
  const messages = useRosterMessages(roster.roster, [], "2026-12-21", undefined, roster.writesSettled);
  return { roster, messages };
};

it('shows the publish’s message once the publish has answered', async () => {
  let published = false;
  const answer = deferred<void>();
  const fetchMock = installFakeProxy(async (body: ProxyBody) => {
    if (body.action === 'listRoster') return { body: { shifts: [shift(published ? 'Published' : 'Draft')], hasMore: false } };
    if (body.action === 'listOutbox') return { body: { available: true, messages: published ? [message] : [], hasMore: false } };
    if (body.action === 'setShiftsStatus') {
      await answer.promise;
      published = true; // committed together with its message
      return { body: { success: true, shifts: [shift('Published')] } };
    }
    return { body: { success: true } };
  });
  const hook = await renderHook(useBoth, { accountId: 'acc-1' });
  expect(hook.result.messages.outbox.messages).toEqual([]);

  let publishing!: Promise<unknown>;
  act(() => {
    publishing = hook.result.roster.setShiftsStatus([S1], 'Published');
  });
  await flush();
  // The list already shows the shift published; the server has not committed yet.
  expect(hook.result.roster.roster[0].status).toBe('Published');
  expect(hook.result.messages.outbox.messages).toEqual([]);

  await act(async () => {
    answer.resolve();
    await publishing;
  });
  await flush();
  expect(hook.result.messages.outbox.messages.map((m) => m.id)).toEqual(['m1']);
  // One read at mount, one when the list changed, one after the answer.
  expect(callsOf(fetchMock, 'listOutbox').length).toBeGreaterThanOrEqual(3);
});
