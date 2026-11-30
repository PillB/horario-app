/**
 * A worker's phone and email (CHG-111). The expected values are written by
 * hand from the numbering plans (Peru: mobiles 9 digits starting with 9, Lima
 * landlines 1 + 7 digits with trunk prefix 0; NANP: area code and exchange
 * start with 2–9; E.164: at most 15 digits), not computed with the code under
 * test. The table's CHECK is read from the migration, so the client and the
 * database cannot drift apart unnoticed.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import { validateWorkerInput } from '@/utils/schedulingValidation';
import { normalizeEmail, normalizePhone, validateWorkerContact, whatsAppChatLink } from '@/utils/workerContactValidation';

describe('normalizePhone', () => {
  it.each([
    ['a Peru mobile typed with spaces', '987 654 321', '+51987654321'],
    ['a Peru mobile with dashes', '987-654-321', '+51987654321'],
    ['a Lima landline with the trunk 0 and brackets', '(01) 234-5678', '+5112345678'],
    ['a number with +51', '+51 987 654 321', '+51987654321'],
    ['the 00 international prefix', '0051 987654321', '+51987654321'],
    ['a spreadsheet that dropped the +', '51987654321', '+51987654321'],
    ['a Mexico City number', '+52 55 1234 5678', '+525512345678'],
    ['a NANP number', '+1 (415) 555-2671', '+14155552671'],
    ['a Spain mobile', '+34 612 34 56 78', '+34612345678'],
    ['a UK number (no plan here: E.164 shape only)', '+44 20 7946 0958', '+442079460958'],
  ])('reads %s', (_label, input, expected) => {
    expect(normalizePhone(input)).toEqual({ ok: true, value: expected });
  });

  it('reads an empty field as no phone', () => {
    expect(normalizePhone('   ')).toEqual({ ok: true, value: null });
  });

  it.each([
    ['letters', 'ana', 'PHONE_INVALID'],
    ['a plus in the middle', '98+7654321', 'PHONE_INVALID'],
    ['a Peru 9-digit number that is not a mobile', '887654321', 'PHONE_LENGTH'],
    ['a Peru number of 7 digits', '9876543', 'PHONE_LENGTH'],
    ['a Peru number one digit long', '+51 9876543210', 'PHONE_LENGTH'],
    ['a NANP area code starting with 0', '+1 015 555 2671', 'PHONE_LENGTH'],
    ['16 digits, over E.164', '+1234567890123456', 'PHONE_LENGTH'],
    ['too short for any country', '+12345', 'PHONE_INVALID'],
    ['a country code starting with 0', '+0 123 456 789', 'PHONE_INVALID'],
  ])('refuses %s', (_label, input, code) => {
    expect(normalizePhone(input)).toEqual({ ok: false, code });
  });

  it('only produces numbers the workers table accepts', () => {
    const migration = readFileSync(join(__dirname, '../../supabase/migrations/20261130000119_message_outbox.sql'), 'utf8');
    const check = /phone ~ '([^']+)'/.exec(migration)?.[1];
    expect(check).toBe('^\\+[1-9][0-9]{6,14}$');
    const tableAccepts = new RegExp(check as string);
    const inputs = ['987654321', '(01) 234-5678', '+442079460958', '+14155552671', '0051987654321', '+9991234'];
    const stored = inputs.map((i) => normalizePhone(i)).flatMap((r) => (r.ok && r.value ? [r.value] : []));
    expect(stored.filter((v) => !tableAccepts.test(v))).toEqual([]);
    expect(stored).toHaveLength(inputs.length);
  });
});

describe('normalizeEmail', () => {
  it('trims and keeps a plain address', () => {
    expect(normalizeEmail('  ana@example.com ')).toEqual({ ok: true, value: 'ana@example.com' });
    expect(normalizeEmail('')).toEqual({ ok: true, value: null });
  });

  it.each([['no domain', 'ana@'], ['no dot in the domain', 'ana@example'], ['a space', 'ana torres@example.com'], ['two @', 'a@b@c.com']])(
    'refuses %s',
    (_label, input) => {
      expect(normalizeEmail(input)).toEqual({ ok: false, code: 'EMAIL_INVALID' });
    },
  );

  it('accepts 254 characters and refuses 255 (RFC 5321 path limit)', () => {
    const at = (n: number) => `${'a'.repeat(n - '@example.com'.length)}@example.com`;
    expect(normalizeEmail(at(254)).ok).toBe(true);
    expect(normalizeEmail(at(255))).toEqual({ ok: false, code: 'EMAIL_INVALID' });
  });
});

describe('validateWorkerContact and validateWorkerInput', () => {
  it('leaves absent fields out, so an edit keeps what is stored', () => {
    expect(validateWorkerContact({})).toEqual({ ok: true, values: {} });
  });

  it('clears with null or an empty string', () => {
    expect(validateWorkerContact({ phone: null, email: '' })).toEqual({ ok: true, values: { phone: null, email: null } });
  });

  it('refuses a phone that is not text, with the sentence the proxy returns', () => {
    expect(validateWorkerContact({ phone: 987654321 })).toEqual({
      ok: false,
      code: 'PHONE_INVALID',
      error: 'phone must be a number with its country code, such as +51 987 654 321',
    });
  });

  it('stores the normalized phone with the worker', () => {
    const checked = validateWorkerInput({ name: 'Ana', role: 'Cook', phone: '987 654 321', email: 'ana@example.com' });
    expect(checked).toEqual({ ok: true, value: { name: 'Ana', role: 'Cook', skills: [], phone: '+51987654321', email: 'ana@example.com' } });
  });

  it('refuses the whole worker when the email is wrong', () => {
    expect(validateWorkerInput({ name: 'Ana', role: 'Cook', email: 'ana@' })).toEqual({ ok: false, error: 'email must look like name@example.com' });
  });
});

describe('whatsAppChatLink', () => {
  it('builds wa.me with the digits only and the text encoded (new lines included)', () => {
    expect(whatsAppChatLink('+51987654321', 'Hola, Ana.\nLunes 08:00–16:00 & más')).toBe(
      'https://wa.me/51987654321?text=Hola%2C%20Ana.%0ALunes%2008%3A00%E2%80%9316%3A00%20%26%20m%C3%A1s',
    );
  });
});
