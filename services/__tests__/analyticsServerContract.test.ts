/**
 * The events trackEvent hands to the transport against the proxy's real check
 * (server/appEvents.ts checkEvents). The server refuses a whole batch when one event breaks a
 * rule and the transport then drops the batch, so a client event the server would refuse
 * silently loses its neighbours too. Before CHG-137 two things did that: ids from
 * Math.random wherever crypto.randomUUID is missing (Hermes on phones), and the
 * `isFirst` prop of worker_added / template_added.
 */
import fs from 'node:fs';
import path from 'node:path';

import AsyncStorage from '@react-native-async-storage/async-storage';

import { checkEvents } from '@/server/appEvents';
import { enqueue } from '@/services/analyticsTransport';
import { PROP_NAME } from '@/utils/appEventRules';

import { trackEvent } from '../analytics';

jest.mock('@/services/analyticsTransport', () => ({ enqueue: jest.fn() }));

const mockEnqueue = enqueue as jest.Mock;
const sentEvents = () => mockEnqueue.mock.calls.map((c) => c[0]);
const serverTakes = (events: unknown[]) => checkEvents(events, 'acc-1', 'user-1', Date.now());

let warn: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
  (AsyncStorage.setItem as jest.Mock).mockResolvedValue(undefined);
});
afterEach(() => warn.mockRestore());

test('without crypto.randomUUID (phones) the event id is still one the server takes', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true });
  try {
    for (let i = 0; i < 50; i += 1) await trackEvent('signin_submitted');
  } finally {
    if (saved) Object.defineProperty(globalThis, 'crypto', saved);
  }
  const events = sentEvents();
  expect(events).toHaveLength(50);
  const result = serverTakes(events);
  expect(result).toEqual(expect.objectContaining({ ok: true }));
  expect(new Set(events.map((e) => e.id)).size).toBe(50);
});

test('a prop name the server refuses is left out, with a warning, and the event still arrives', async () => {
  await trackEvent('signin_submitted', { badName: true, also_ok: 'x' } as never);
  const [event] = sentEvents();
  expect(event.props).not.toHaveProperty('badName');
  expect(event.props).toHaveProperty('also_ok', 'x');
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('badName'));
  expect(serverTakes([event])).toEqual(expect.objectContaining({ ok: true }));
});

test('a NUL character in a prop value is dropped, so the proxy does not refuse the whole batch (QA round 2026-12-30)', async () => {
  await trackEvent('client_error', { source: 'render', name: 'TypeError', message: 'pasted\u0000text', frame: '' });
  const [event] = sentEvents();
  expect(event.props.message).toBe('pastedtext');
  expect(JSON.stringify(event)).not.toContain('\\u0000');
  expect(serverTakes([event])).toEqual(expect.objectContaining({ ok: true }));
});

test('an event name the server refuses is not sent at all', async () => {
  await trackEvent('Not-A-Name' as never);
  expect(mockEnqueue).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('Not-A-Name'));
});

test('every literal prop name passed to trackEvent in the app is one the server takes', () => {
  const root = path.resolve(__dirname, '..', '..');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(full);
      } else if (/\.tsx?$/.test(entry.name)) files.push(full);
    }
  };
  ['app', 'components', 'contexts', 'hooks', 'services', 'utils'].forEach((d) => walk(path.join(root, d)));
  const bad: string[] = [];
  let calls = 0;
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    // Direct calls, aliased imports (`trackEvent as track`) and casts
    // (`(trackEvent as (e: string, …) => …)(`), which the first scan missed (CHG-140).
    for (const m of text.matchAll(/\b(?:trackEvent|track)\b(?:[^;\n]{0,100}?\))?\(\s*'[a-z0-9_]+'\s*,\s*\{([^}]*)\}/g)) {
      calls += 1;
      for (const key of m[1].matchAll(/(?:^|,)\s*([A-Za-z_$][\w$]*)\s*(?::|,|$)/g)) {
        if (!PROP_NAME.test(key[1])) bad.push(`${path.relative(root, file)}: ${key[1]}`);
      }
    }
  }
  expect(calls).toBeGreaterThan(5);
  expect(bad).toEqual([]);
});
