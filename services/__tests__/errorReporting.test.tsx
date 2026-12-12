/**
 * Client crash reports (CHG-137): what leaves the device, how often, and that the server's own
 * check (server/appEvents.ts) takes the event that is sent.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Platform, Text } from 'react-native';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { checkEvents } from '@/server/appEvents';
import { trackEvent } from '@/services/analytics';
import { sendableProps } from '@/utils/appEventRules';
import { newUuid } from '@/utils/schedulingValidation';

import {
  MAX_PER_SESSION,
  errorProps,
  firstFrame,
  installGlobalErrorReporting,
  maskMessage,
  reportClientError,
  resetErrorReportingForTests,
} from '../errorReporting';

jest.mock('@/services/analytics', () => ({ trackEvent: jest.fn().mockResolvedValue(undefined) }));

const mockTrack = trackEvent as jest.Mock;
const reported = () => mockTrack.mock.calls.filter((c) => c[0] === 'client_error').map((c) => c[1]);

beforeEach(() => {
  jest.clearAllMocks();
  resetErrorReportingForTests();
});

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

  test('on phones the global handler reports, then still calls the previous handler, and unhooking restores it', () => {
    const original = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });
    const previous = jest.fn();
    let current: (e: unknown, fatal?: boolean) => void = previous;
    (globalThis as { ErrorUtils?: unknown }).ErrorUtils = {
      getGlobalHandler: () => current,
      setGlobalHandler: (h: typeof current) => {
        current = h;
      },
    };
    try {
      const uninstall = installGlobalErrorReporting();
      const err = new Error('fatal on phone');
      current(err, true);
      expect(reported()).toEqual([expect.objectContaining({ source: 'uncaught', message: 'fatal on phone' })]);
      expect(previous).toHaveBeenCalledWith(err, true);
      uninstall();
      expect(current).toBe(previous);
    } finally {
      delete (globalThis as { ErrorUtils?: unknown }).ErrorUtils;
      Object.defineProperty(Platform, 'OS', { value: original, configurable: true });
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
