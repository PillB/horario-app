/**
 * Client crash reports (CHG-137): what leaves the device, how often, and that the server's own
 * check (server/appEvents.ts) takes the event that is sent.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Platform, Text } from 'react-native';

import AsyncStorage from '@react-native-async-storage/async-storage';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { checkEvents } from '@/server/appEvents';
import { trackEvent } from '@/services/analytics';
import { enqueue, flushNow } from '@/services/analyticsTransport';
import { sendableProps } from '@/utils/appEventRules';
import { newUuid } from '@/utils/schedulingValidation';

import {
  FATAL_WAIT_MS,
  MAX_PENDING,
  MAX_PER_SESSION,
  MAX_REPLAY_LAUNCHES,
  PENDING_CRASH_KEY,
  errorProps,
  firstFrame,
  installGlobalErrorReporting,
  maskMessage,
  reportClientError,
  resetErrorReportingForTests,
} from '../errorReporting';

jest.mock('@/services/analytics', () => ({
  trackEvent: jest.fn().mockResolvedValue(undefined),
  // The real one, so the stored event is exactly what the transport would send.
  prepareEvent: jest.requireActual('@/services/analytics').prepareEvent,
}));
jest.mock('@/services/analyticsTransport', () => ({ enqueue: jest.fn(), flushNow: jest.fn().mockResolvedValue(undefined) }));

const mockTrack = trackEvent as jest.Mock;
const mockEnqueue = enqueue as jest.Mock;
const mockFlush = flushNow as jest.Mock;
const reported = () => mockTrack.mock.calls.filter((c) => c[0] === 'client_error').map((c) => c[1]);
const stored = async () => JSON.parse((await AsyncStorage.getItem(PENDING_CRASH_KEY)) ?? 'null');

beforeEach(async () => {
  jest.clearAllMocks();
  mockFlush.mockResolvedValue(undefined);
  resetErrorReportingForTests();
  await AsyncStorage.clear();
});

/** Installs a fake React Native ErrorUtils on a phone; returns the handler slot and a cleanup. */
function onPhone(previous: jest.Mock) {
  const original = Platform.OS;
  Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
  const slot: { current: (e: unknown, fatal?: boolean) => void } = { current: previous };
  (globalThis as { ErrorUtils?: unknown }).ErrorUtils = {
    getGlobalHandler: () => slot.current,
    setGlobalHandler: (h: typeof slot.current) => {
      slot.current = h;
    },
  };
  const cleanup = () => {
    delete (globalThis as { ErrorUtils?: unknown }).ErrorUtils;
    Object.defineProperty(Platform, 'OS', { value: original, configurable: true });
  };
  return { slot, cleanup };
}

/** Lets pending promise callbacks (AsyncStorage mock, handler chain) run. */
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

describe('what leaves the device', () => {
  test('e-mail addresses and long digit runs are masked, and the message is cut to 120 characters', () => {
    expect(maskMessage('No worker ana.perez@example.pe with DNI 45781236 in shift 42')).toBe(
      'No worker <email> with DNI <number> in shift 42',
    );
    expect(maskMessage('x'.repeat(300))).toHaveLength(120);
  });

  test('the first frame is file:line, without host or query, from web and Hermes stacks', () => {
    const chrome = [
      'TypeError: Cannot read properties of undefined',
      '    at RosterRow (https://example.vercel.app/_expo/static/js/web/entry-3f9a.js?platform=web:1:20481)',
      '    at renderWithHooks (https://example.vercel.app/_expo/static/js/web/entry-3f9a.js:1:9)',
    ].join('\n');
    expect(firstFrame(chrome)).toBe('entry-3f9a.js:1');
    const hermes = ['Error: boom', '    at handleAutoAssign (address at index.android.bundle:1:552210)', '    at anonymous (native)'].join('\n');
    expect(firstFrame(hermes)).toBe('index.android.bundle:1');
    const dev = ['Error: boom', '    at useSchedulerHandlers (/app/hooks/useSchedulerHandlers.ts:412:9)'].join('\n');
    expect(firstFrame(dev)).toBe('useSchedulerHandlers.ts:412');
    expect(firstFrame(undefined)).toBe('');
  });

  test('a thrown non-Error is reported by its type and text', () => {
    expect(errorProps('plain string thrown', 'promise')).toEqual({ source: 'promise', name: 'string', message: 'plain string thrown', frame: '' });
  });

  test('the event sent passes the server check as it is, with nothing dropped', () => {
    const err = new RangeError('Invalid time value for 2026-12-12');
    reportClientError(err, 'render');
    const [props] = reported();
    expect(sendableProps(props).dropped).toEqual([]);
    const result = checkEvents([{ id: newUuid(), event: 'client_error', props: { ...props, platform: 'web' }, ts: Date.now() }], 'acc', 'user', Date.now());
    expect(result).toEqual(expect.objectContaining({ ok: true }));
  });
});

describe('how often', () => {
  test('the same error is reported once per session', () => {
    const err = new Error('same');
    expect(reportClientError(err, 'render')).toBe(true);
    expect(reportClientError(err, 'render')).toBe(false);
    expect(reported()).toHaveLength(1);
  });

  test(`no more than ${MAX_PER_SESSION} distinct errors per session`, () => {
    for (let i = 0; i < MAX_PER_SESSION + 10; i += 1) reportClientError(new Error(`error ${i}`), 'uncaught');
    expect(reported()).toHaveLength(MAX_PER_SESSION);
  });

  test('a failing report never throws into the app', () => {
    mockTrack.mockImplementationOnce(() => {
      throw new Error('queue broken');
    });
    expect(() => reportClientError(new Error('first'), 'render')).not.toThrow();
  });
});

describe('where reports come from', () => {
  test('ErrorBoundary reports the render error it catches', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const Boom = () => {
      throw new TypeError('roster row has no template');
    };
    act(() => {
      renderer.create(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>,
      );
    });
    spy.mockRestore();
    expect(reported()).toEqual([expect.objectContaining({ source: 'render', name: 'TypeError', message: 'roster row has no template' })]);
  });

  test('on phones a non-fatal error is reported, then the previous handler runs at once, and unhooking restores it', () => {
    const previous = jest.fn();
    const { slot, cleanup } = onPhone(previous);
    try {
      const uninstall = installGlobalErrorReporting();
      const err = new Error('warning on phone');
      slot.current(err, false);
      expect(reported()).toEqual([expect.objectContaining({ source: 'uncaught', message: 'warning on phone' })]);
      expect(previous).toHaveBeenCalledWith(err, false);
      uninstall();
      expect(slot.current).toBe(previous);
    } finally {
      cleanup();
    }
  });

  test('on web, window errors and unhandled rejections are reported until unhooked', () => {
    const original = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    const fakeWindow = {
      addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = [...(listeners[type] ?? []), fn]),
      removeEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = (listeners[type] ?? []).filter((f) => f !== fn)),
    };
    const savedWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = fakeWindow;
    try {
      const uninstall = installGlobalErrorReporting();
      listeners.error.forEach((fn) => fn({ error: new Error('window error'), message: 'window error' }));
      listeners.unhandledrejection.forEach((fn) => fn({ reason: new Error('rejected fetch') }));
      expect(reported().map((p) => [p.source, p.message])).toEqual([
        ['uncaught', 'window error'],
        ['promise', 'rejected fetch'],
      ]);
      uninstall();
      expect(listeners.error).toHaveLength(0);
      expect(listeners.unhandledrejection).toHaveLength(0);
    } finally {
      (globalThis as { window?: unknown }).window = savedWindow;
      Object.defineProperty(Platform, 'OS', { value: original, configurable: true });
    }
  });
});

describe('a fatal crash on a phone survives the app ending', () => {
  test('the report is stored for the next launch and sent now, before the previous handler ends the app', async () => {
    const previous = jest.fn();
    const { slot, cleanup } = onPhone(previous);
    try {
      installGlobalErrorReporting();
      await settle();
      const err = new TypeError('roster row has no template');
      slot.current(err, true);
      expect(previous).not.toHaveBeenCalled(); // it waits for the store
      await settle();
      expect(previous).toHaveBeenCalledWith(err, true);
      const [pending] = await stored();
      expect(pending.launches).toBe(0);
      expect(pending.event).toEqual(expect.objectContaining({ event: 'client_error', props: expect.objectContaining({ source: 'uncaught', message: 'roster row has no template' }) }));
      expect(mockEnqueue).toHaveBeenCalledWith(pending.event);
      expect(mockFlush).toHaveBeenCalled();
      // The stored event is what the server takes, under the id it will deduplicate on.
      expect(checkEvents([pending.event], 'acc', 'user', Date.now())).toEqual(expect.objectContaining({ ok: true }));
    } finally {
      cleanup();
    }
  });

  test(`a send that never answers delays the crash by at most ${FATAL_WAIT_MS} ms`, async () => {
    jest.useFakeTimers();
    mockFlush.mockReturnValue(new Promise(() => undefined));
    const previous = jest.fn();
    const { slot, cleanup } = onPhone(previous);
    try {
      installGlobalErrorReporting();
      slot.current(new Error('network down'), true);
      await settle();
      expect(previous).not.toHaveBeenCalled();
      jest.advanceTimersByTime(FATAL_WAIT_MS);
      await settle();
      expect(previous).toHaveBeenCalledTimes(1);
    } finally {
      cleanup();
      jest.useRealTimers();
    }
  });

  test(`the next launches send the stored report again under the same id, and drop it after ${MAX_REPLAY_LAUNCHES}`, async () => {
    const event = { id: newUuid(), event: 'client_error', props: { source: 'uncaught', name: 'Error', message: 'x', frame: '' }, ts: 1 };
    await AsyncStorage.setItem(PENDING_CRASH_KEY, JSON.stringify([{ event, launches: 0 }]));
    const { cleanup } = onPhone(jest.fn());
    try {
      for (let launch = 1; launch <= MAX_REPLAY_LAUNCHES; launch += 1) {
        installGlobalErrorReporting();
        await settle();
        expect(mockEnqueue).toHaveBeenLastCalledWith(event);
      }
      expect(mockEnqueue).toHaveBeenCalledTimes(MAX_REPLAY_LAUNCHES);
      expect(await stored()).toBeNull();
      installGlobalErrorReporting();
      await settle();
      expect(mockEnqueue).toHaveBeenCalledTimes(MAX_REPLAY_LAUNCHES);
    } finally {
      cleanup();
    }
  });

  test(`at most ${MAX_PENDING} reports are kept, the newest, and a damaged store never throws`, async () => {
    const previous = jest.fn();
    const { slot, cleanup } = onPhone(previous);
    try {
      installGlobalErrorReporting();
      for (let i = 0; i < MAX_PENDING + 2; i += 1) {
        slot.current(new Error(`crash ${i}`), true);
        await settle();
      }
      const kept = await stored();
      expect(kept.map((p: { event: { props: { message: string } } }) => p.event.props.message)).toEqual(
        Array.from({ length: MAX_PENDING }, (_, i) => `crash ${i + 2}`),
      );
      await AsyncStorage.setItem(PENDING_CRASH_KEY, '{not json');
      mockEnqueue.mockClear();
      expect(() => installGlobalErrorReporting()).not.toThrow();
      await settle();
      expect(mockEnqueue).not.toHaveBeenCalled();
    } finally {
      cleanup();
    }
  });
});

test('a rendered tree without errors reports nothing', () => {
  act(() => {
    renderer.create(
      <ErrorBoundary>
        <Text>fine</Text>
      </ErrorBoundary>,
    );
  });
  expect(reported()).toEqual([]);
});
