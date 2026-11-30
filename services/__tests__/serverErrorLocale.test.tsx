/**
 * Proxy refusals reach the screen in the user's language (CHG-110). Before,
 * the proxy sent only an English sentence and every service passed it to the
 * banner, so a Spanish screen said "The Gratis plan covers up to 10 people".
 * The proxy now adds `code` and `params`; the services turn them into the
 * active locale's sentence and fall back to the server's text.
 */
// Jest cannot run the dynamic import in loadLocale (no --experimental-vm-modules), so the
// Spanish locale is the English base with es.ts laid over it, as loadLocale merges them.
import React from 'react';
import { Text } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { LocaleProvider, useT } from '@/contexts/LocaleContext';
import { loadLocale } from '@/locales/index';
import { en } from '@/locales/en';
import { addAvailabilitySlots, upsertWorker } from '@/services/rosterService';
import { proxyErrorText, setServerErrorLocale } from '@/services/serverErrorLocale';
import { codedError, serverErrorText } from '@/utils/serverErrors';

jest.mock('@/locales/index', () => {
  const actual = jest.requireActual('@/locales/index');
  const { en: base } = jest.requireActual('@/locales/en');
  const { es: spanish } = jest.requireActual('@/locales/es');
  const merge = (a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      Object.keys({ ...a, ...b }).map((k) => {
        const [x, y] = [a[k], b[k]];
        const nested = typeof x === 'object' && x !== null && typeof y === 'object' && y !== null;
        return [k, nested ? merge(x as Record<string, unknown>, y as Record<string, unknown>) : (y ?? x)];
      }),
    );
  return { ...actual, loadLocale: async (code: string) => (code === 'es' ? merge(base, spanish) : base) };
});

const refuse = (status: number, body: unknown) => {
  (global as unknown as { fetch: jest.Mock }).fetch = jest.fn().mockResolvedValue({
    ok: false,
    status,
    json: jest.fn().mockResolvedValue(body),
  });
};

const PEOPLE_LIMIT = { error: 'The Gratis plan covers up to 10 people. Upgrade to add more', code: 'PLAN_PEOPLE_LIMIT', params: { plan: 'Gratis', max: '10' } };

afterEach(() => setServerErrorLocale(en));

describe('codedError (the proxy side)', () => {
  it('keeps the English sentence the proxy sent before codes existed', () => {
    // The sentence below is the one server/plans.ts built by hand before CHG-110.
    expect(codedError('PLAN_PEOPLE_LIMIT', { plan: 'Gratis', max: '10' })).toEqual(PEOPLE_LIMIT);
    expect(codedError('EDIT_CONFLICT')).toEqual({
      error: 'Someone else changed this while you were editing. Reload to see their change, then try again',
      code: 'EDIT_CONFLICT',
    });
  });
});

describe('a refused write in Spanish', () => {
  beforeEach(async () => setServerErrorLocale(await loadLocale('es')));

  it('shows the plan limit in Spanish, with the server params', async () => {
    refuse(402, PEOPLE_LIMIT);
    const result = await upsertWorker({ name: 'Ana', role: 'Cook', skills: [] });
    expect(result).toMatchObject({ success: false, status: 402, error: 'El plan Gratis cubre hasta 10 personas. Mejora tu plan para agregar más' });
  });

  it('names the weekday of an availability clash in Spanish', async () => {
    refuse(409, codedError('AVAILABILITY_OVERLAP', { day: 'Mon', from: '09:00:00', to: '13:00:00' }));
    const result = await addAvailabilitySlots([{ id: 'a-1', workerId: 'w-1', dayOfWeek: 'Mon', fromTime: '10:00', toTime: '12:00' }]);
    expect(result.error).toBe(
      'Esta persona ya está disponible el Lun de 09:00:00 a 13:00:00. No se guardó nada. Cambia el horario o elimina primero esa franja',
    );
  });

  it('keeps the server text for a refusal without a code', async () => {
    refuse(400, { error: 'name must be a non-empty string' });
    expect((await upsertWorker({ name: 'Ana', role: 'Cook', skills: [] })).error).toBe('name must be a non-empty string');
  });

  it('keeps the server text for a code this app does not know (a newer proxy)', () => {
    expect(proxyErrorText({ error: 'Something new', code: 'SOMETHING_NEW' })).toBe('Something new');
  });

  it('keeps the server text when a param the sentence needs is missing, instead of showing "{max}"', () => {
    expect(proxyErrorText({ error: PEOPLE_LIMIT.error, code: 'PLAN_PEOPLE_LIMIT', params: { plan: 'Gratis' } })).toBe(PEOPLE_LIMIT.error);
    // A param that is not a string is dropped, never shown as "[object Object]".
    expect(proxyErrorText({ error: PEOPLE_LIMIT.error, code: 'PLAN_PEOPLE_LIMIT', params: { plan: 'Gratis', max: { n: 10 } } })).toBe(PEOPLE_LIMIT.error);
  });
});

describe('the English locale', () => {
  it('shows exactly the server sentence for every code', () => {
    for (const code of Object.keys(en.serverErrors) as (keyof typeof en.serverErrors)[]) {
      const params = { plan: 'Gratis', max: '3', count: '12', name: 'Centro', n: '2', date: '2026-03-02', start: '09:00:00', end: '17:00:00', day: 'Mon', from: '09:00:00', to: '13:00:00' };
      const body = codedError(code, params);
      expect(serverErrorText(body, en)).toBe(body.error);
    }
  });
});

describe('LocaleProvider', () => {
  it('switches the refusal language with the app language', async () => {
    await AsyncStorage.setItem('@horario:language', 'es');
    let language = '';
    const Probe = () => {
      language = useT().langCode;
      return <Text>{language}</Text>;
    };
    let tree: renderer.ReactTestRenderer | null = null;
    await act(async () => {
      tree = renderer.create(
        <LocaleProvider>
          <Probe />
        </LocaleProvider>,
      );
    });
    for (let i = 0; i < 10 && language !== 'es'; i += 1) await act(async () => new Promise((r) => setTimeout(r, 0)));
    expect(language).toBe('es');
    expect(proxyErrorText(PEOPLE_LIMIT)).toBe('El plan Gratis cubre hasta 10 personas. Mejora tu plan para agregar más');
    await act(async () => (tree as unknown as renderer.ReactTestRenderer).unmount());
    await AsyncStorage.removeItem('@horario:language');
  });
});
