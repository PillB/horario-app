/* eslint-disable import/first */
/**
 * "Messages to send" and the shift row's "Send on WhatsApp" on the roster step
 * (CHG-111), with the proxy calls mocked: the wa.me link that opens, the
 * "Did you send it?" question, what is recorded on "Yes", "Not yet", "Told in
 * person", "Add a phone", a refused save, and the old "told" button kept when
 * the server has no outbox yet.
 */
jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/contexts/LocaleContext', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { en } = require('@/locales/en');
  const resolve = (obj: unknown, path: string): unknown =>
    path.split('.').reduce<unknown>((a, k) => (a as Record<string, unknown> | undefined)?.[k], obj);
  const t = (key: string, params?: Record<string, string>) => {
    const out = resolve(en, key);
    let text = typeof out === 'string' ? out : key;
    if (params) Object.entries(params).forEach(([k, v]) => { text = text.replace(`{${k}}`, v); });
    return text;
  };
  return { useT: () => ({ t, langCode: 'en', locale: en, setLanguage: () => {}, isLoading: false }) };
});
const mockFetchPending = jest.fn();
const mockConfirm = jest.fn();
const mockDismiss = jest.fn();
jest.mock('@/services/rosterService', () => ({
  fetchPendingMessages: (...args: unknown[]) => mockFetchPending(...args),
  confirmMessageSent: (...args: unknown[]) => mockConfirm(...args),
  dismissMessage: (...args: unknown[]) => mockDismiss(...args),
}));

import { weekStartOf } from '@/utils/planningWeek';
import React from 'react';
import { Linking } from 'react-native';
import renderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import { RosterSection } from '@/components/scheduler/RosterSection';
import type { DbOutboxMessage } from '@/services/rosterService';
import type { Worker } from '@/types/scheduler';
import { addDaysToKey, isoWeekDates, todayKey } from '@/utils/dateKeys';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';

// The roster opens on the current Monday-to-Sunday week; its Monday holds the shifts.
const today = todayKey();
const MONDAY = isoWeekDates(today)[0];
const LAST_MONTH = addDaysToKey(MONDAY, -28);

const ana: Worker = { id: 'w-ana', displayId: 'W-1', name: 'Ana Torres', role: 'Cook', skills: [], availability: [], phone: '+51987654321' };
const ben: Worker = { id: 'w-ben', displayId: 'W-2', name: 'Ben', role: 'Cook', skills: [], availability: [], phone: null };
const am: ShiftTemplate = { id: 't-am', name: 'AM', role: 'Cook', start: '08:00', end: '16:00', coverage: 1 };
type RosterShift = Shift & { template?: ShiftTemplate; worker?: Worker };
const shift = (id: string, worker: Worker, date = MONDAY): RosterShift => ({
  id, date, workerId: worker.id, templateId: am.id, location: '', status: 'Published', notified: false, template: am, worker,
});

const message = (id: string, worker: Worker, rosterId: string, date = MONDAY, kind: DbOutboxMessage['kind'] = 'shift_published'): DbOutboxMessage => ({
  id, kind, workerId: worker.id, rosterId, rosterIds: [rosterId], weekStart: MONDAY, channel: 'whatsapp_link',
  payload: { shifts: [{ id: rosterId, date, templateName: 'AM', start: '08:00', end: '16:00', locationName: '' }] },
  body: null, status: 'queued', attempts: 0, lastError: null, sentVia: null, sentAt: null, createdAt: '2026-01-01T00:00:00Z',
});

const pressables = (tree: ReactTestRenderer, id: string): ReactTestInstance[] =>
  tree.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function');
const press = async (tree: ReactTestRenderer, id: string) => {
  const [node] = pressables(tree, id);
  if (!node) throw new Error(`no pressable with testID ${id}; have: ${tree.root.findAll((n) => typeof n.props.testID === 'string').map((n) => n.props.testID).join(', ')}`);
  await act(async () => { await node.props.onPress(); });
};
const textOf = (tree: ReactTestRenderer, id: string): string => {
  const node = tree.root.findAll((n) => n.props.testID === id)[0];
  if (!node) return '';
  const collect = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(collect).join(''));
  return collect(node);
};

const render = async (shifts: RosterShift[], props: Partial<React.ComponentProps<typeof RosterSection>> = {}) => {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = renderer.create(
      <RosterSection
        publishCelebration={{ badgeVisible: false, confettiBurst: false }}
        rosterByDate={shifts.reduce<Record<string, RosterShift[]>>((acc, s) => ({ ...acc, [s.date]: [...(acc[s.date] ?? []), s] }), {})}
        handlePublishShift={jest.fn()}
        handleUnpublishShift={jest.fn()}
        handleNotifyShift={jest.fn()}
        weekStart={shifts.length > 0 ? weekStartOf(shifts[0].date) : undefined}
        staffingGaps={[]}
        workers={[ana, ben]}
        {...props}
      />,
    );
  });
  return tree;
};

describe('Messages to send (CHG-111)', () => {
  let openURL: jest.SpyInstance;
  beforeEach(() => {
    mockFetchPending.mockReset();
    mockConfirm.mockReset();
    mockDismiss.mockReset();
    openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  });
  afterEach(() => openURL.mockRestore());

  const both = () => {
    mockFetchPending.mockResolvedValue({
      ok: true, available: true, truncated: false,
      messages: [message('m-ana', ana, 's-ana'), message('m-ben', ben, 's-ben'), message('m-old', ana, 's-old', LAST_MONTH)],
    });
    return [shift('s-ana', ana), shift('s-ben', ben)];
  };

  it('lists this week\'s messages, says the language, and counts the other weeks apart', async () => {
    const tree = await render(both());
    expect(mockFetchPending).toHaveBeenCalledWith(addDaysToKey(MONDAY, -7));
    const card = textOf(tree, 'messages-to-send');
    expect(card).toContain('Messages to send (2)');
    expect(card).toContain('Messages are written in the app language (English).');
    expect(card).toContain('1 more to send in other weeks.');
    expect(card).toContain('Ben has no phone number yet.');
  });

  it('opens WhatsApp with the person\'s number and the text, then asks; "Yes, sent" records the text that was sent', async () => {
    const onMessagesSent = jest.fn();
    mockConfirm.mockResolvedValue({ success: true, message: { ...message('m-ana', ana, 's-ana'), status: 'sent' } });
    const tree = await render(both(), { onMessagesSent });
    await press(tree, 'outbox-send-m-ana');
    const url = String(openURL.mock.calls[0][0]);
    expect(url.startsWith('https://wa.me/51987654321?text=')).toBe(true);
    const sentText = decodeURIComponent(url.split('?text=')[1]);
    expect(sentText.split('\n')[0]).toBe('Hi Ana, you have a new shift:');
    expect(sentText).toContain('08:00–16:00 · AM');
    expect(textOf(tree, 'outbox-confirm-m-ana')).toContain('Did you send the message to Ana Torres in WhatsApp?');

    await press(tree, 'outbox-confirm-m-ana-yes');
    expect(mockConfirm).toHaveBeenCalledWith('m-ana', 'whatsapp_link', sentText);
    expect(onMessagesSent).toHaveBeenCalledTimes(1);
    expect(textOf(tree, 'messages-to-send')).toContain('Messages to send (1)');
  });

  it('"Not yet" keeps the message and records nothing', async () => {
    const tree = await render(both());
    await press(tree, 'outbox-send-m-ana');
    await press(tree, 'outbox-confirm-m-ana-no');
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(pressables(tree, 'outbox-send-m-ana').length).toBeGreaterThan(0);
  });

  it('the shift row has its own "Send on WhatsApp" and asks on the row', async () => {
    const tree = await render(both());
    expect(pressables(tree, 'notify-shift-s-ana')).toEqual([]);
    await press(tree, 'outbox-send-m-ana-row');
    expect(openURL).toHaveBeenCalledTimes(1);
    expect(pressables(tree, 'outbox-confirm-m-ana-row-yes').length).toBeGreaterThan(0);
  });

  it('"Add a phone" opens the team step for that person', async () => {
    const onAddPhone = jest.fn();
    const tree = await render(both(), { onAddPhone });
    await press(tree, 'outbox-add-phone-m-ben');
    expect(onAddPhone).toHaveBeenCalledWith('w-ben');
    expect(openURL).not.toHaveBeenCalled();
  });

  it('"Told in person" records it without a text', async () => {
    mockConfirm.mockResolvedValue({ success: true, message: message('m-ben', ben, 's-ben') });
    const tree = await render(both());
    await press(tree, 'outbox-told-m-ben');
    expect(mockConfirm).toHaveBeenCalledWith('m-ben', 'in_person', undefined);
    expect(textOf(tree, 'messages-to-send')).toContain('Messages to send (1)');
  });

  it('a refused save puts the message back, says why and reloads', async () => {
    mockConfirm.mockResolvedValue({ success: false, error: 'This message was replaced because the shift changed.' });
    const tree = await render(both());
    await press(tree, 'outbox-send-m-ana');
    await press(tree, 'outbox-confirm-m-ana-yes');
    expect(textOf(tree, 'messages-to-send')).toContain('Messages to send (2)');
    expect(textOf(tree, 'outbox-notice-m-ana')).toBe('Not saved: This message was replaced because the shift changed.');
    expect(mockFetchPending).toHaveBeenCalledTimes(2);
  });

  it('a WhatsApp link that cannot open says so', async () => {
    openURL.mockRejectedValue(new Error('no handler'));
    const tree = await render(both());
    await press(tree, 'outbox-send-m-ana');
    expect(textOf(tree, 'messages-to-send')).toContain('WhatsApp could not be opened. Copy the message below and send it yourself.');
    expect(pressables(tree, 'outbox-confirm-m-ana-yes')).toEqual([]);
  });

  it('only a note can be dismissed', async () => {
    mockFetchPending.mockResolvedValue({ ok: true, available: true, truncated: false, messages: [message('m-note', ana, 's-ana', MONDAY, 'note'), message('m-ana', ana, 's-ana')] });
    mockDismiss.mockResolvedValue({ success: true });
    const tree = await render([shift('s-ana', ana)]);
    expect(pressables(tree, 'outbox-dismiss-m-ana')).toEqual([]);
    await press(tree, 'outbox-dismiss-m-note');
    expect(mockDismiss).toHaveBeenCalledWith('m-note');
  });

  it('without an outbox on the server the list is hidden and the row keeps the "told" button', async () => {
    mockFetchPending.mockResolvedValue({ ok: true, available: false, truncated: false, messages: [] });
    const tree = await render([shift('s-ana', ana)]);
    expect(tree.root.findAll((n) => n.props.testID === 'messages-to-send')).toEqual([]);
    expect(pressables(tree, 'notify-shift-s-ana').length).toBeGreaterThan(0);
  });

  it('a failed load says so and offers a retry', async () => {
    mockFetchPending.mockResolvedValueOnce({ ok: false, error: 'Network error' });
    mockFetchPending.mockResolvedValueOnce({ ok: true, available: true, truncated: false, messages: [] });
    const tree = await render([shift('s-ana', ana)]);
    expect(textOf(tree, 'messages-to-send')).toContain('The messages could not be loaded: Network error');
    await press(tree, 'outbox-retry');
    expect(textOf(tree, 'messages-to-send')).toContain('Nothing to send this week.');
  });
});
