/**
 * A worker's contact: phone (stored in E.164, "+51987654321") and email, both
 * optional (CHG-111). Shared by the worker form, the CSV import and the secure
 * proxy, like utils/workerLaborValidation.ts; the table checks the same shape
 * (workers_phone_e164, workers_email_shape in 20261130000119_message_outbox.sql).
 *
 * Why not libphonenumber-js: its smallest metadata build adds about 80 kB to
 * the web bundle and a dependency to keep current, and the only use today is a
 * wa.me link that the manager opens and sees the recipient of before sending.
 * This module checks the E.164 shape (ITU-T E.164: country code + national
 * number, at most 15 digits) and the national number length for the countries
 * Horario has labor packs for most (from the national numbering plans, from
 * memory, not re-checked; table below). A number in another country only gets
 * the E.164 shape check. When an automatic provider sends without a person
 * looking (server/messaging/), a wrong number reaches a stranger: switching
 * that provider on should add libphonenumber-js on the server (written in
 * docs/architecture/features/message-outbox.md).
 */

export const DEFAULT_PHONE_COUNTRY = 'PE';
export const EMAIL_MAX = 254;

type CountryPlan = { callingCode: string; lengths: readonly number[]; mobile?: RegExp };

/**
 * National significant number lengths. Peru: mobiles are 9 digits starting
 * with 9, landlines 8 (Lima 1 + 7, provinces 2-digit area + 6).
 */
export const PHONE_PLANS: Readonly<Record<string, CountryPlan>> = {
  PE: { callingCode: '51', lengths: [8, 9], mobile: /^9\d{8}$/ },
  MX: { callingCode: '52', lengths: [10] },
  CO: { callingCode: '57', lengths: [10] },
  CL: { callingCode: '56', lengths: [9] },
  AR: { callingCode: '54', lengths: [10, 11] },
  BR: { callingCode: '55', lengths: [10, 11] },
  ES: { callingCode: '34', lengths: [9] },
  US: { callingCode: '1', lengths: [10], mobile: /^[2-9]\d{2}[2-9]\d{6}$/ },
};

export type ContactErrorCode = 'PHONE_INVALID' | 'PHONE_LENGTH' | 'EMAIL_INVALID';

export const CONTACT_ERROR_MESSAGES: Record<ContactErrorCode, string> = {
  PHONE_INVALID: 'phone must be a number with its country code, such as +51 987 654 321',
  PHONE_LENGTH: 'phone has the wrong number of digits for its country',
  EMAIL_INVALID: 'email must look like name@example.com',
};

export type PhoneResult = { ok: true; value: string | null } | { ok: false; code: ContactErrorCode };

const E164 = /^\+[1-9]\d{6,14}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** The plan whose calling code starts these digits (longest code first, so +1 does not hide others). */
const planFor = (digits: string): CountryPlan | undefined =>
  Object.values(PHONE_PLANS)
    .filter((p) => digits.startsWith(p.callingCode))
    .sort((a, b) => b.callingCode.length - a.callingCode.length)[0];

const fitsPlan = (plan: CountryPlan, national: string): boolean => {
  if (!plan.lengths.includes(national.length)) return false;
  // A number of a mobile's length must look like a mobile (Peru 9xx xxx xxx; NANP area and exchange 2–9).
  if (plan.mobile && national.length === Math.max(...plan.lengths)) return plan.mobile.test(national);
  return true;
};

/** Digits with a country code → E.164, or the error. */
const fromInternational = (digits: string): PhoneResult => {
  const e164 = `+${digits}`;
  if (!E164.test(e164)) return { ok: false, code: digits.length > 15 ? 'PHONE_LENGTH' : 'PHONE_INVALID' };
  const plan = planFor(digits);
  if (plan && !fitsPlan(plan, digits.slice(plan.callingCode.length))) return { ok: false, code: 'PHONE_LENGTH' };
  return { ok: true, value: e164 };
};

/**
 * Reads what a person typed or a spreadsheet held: spaces, dashes, dots and
 * brackets are ignored; "00" is the international prefix; a number without a
 * country code is in `defaultCountry` (a leading trunk 0 dropped). A number
 * that already starts with the default country's code and is too long to be
 * national (a spreadsheet dropped the "+") is read as international.
 * '' → null (no phone).
 */
export const normalizePhone = (input: string, defaultCountry: string = DEFAULT_PHONE_COUNTRY): PhoneResult => {
  const raw = input.trim();
  if (raw === '') return { ok: true, value: null };
  if (!/^\+?[\d\s().-]+$/.test(raw)) return { ok: false, code: 'PHONE_INVALID' };
  const digits = raw.replace(/\D/g, '');
  if (raw.startsWith('+')) return fromInternational(digits);
  if (digits.startsWith('00')) return fromInternational(digits.slice(2));
  const plan = PHONE_PLANS[defaultCountry];
  if (!plan) return { ok: false, code: 'PHONE_INVALID' };
  const national = digits.replace(/^0/, '');
  if (fitsPlan(plan, national)) return { ok: true, value: `+${plan.callingCode}${national}` };
  if (digits.startsWith(plan.callingCode) && digits.length > Math.max(...plan.lengths)) return fromInternational(digits);
  return { ok: false, code: 'PHONE_LENGTH' };
};

/** '' → null; else trimmed, at most EMAIL_MAX characters, one @ and a dot in the domain. */
export const normalizeEmail = (input: string): { ok: true; value: string | null } | { ok: false; code: ContactErrorCode } => {
  const value = input.trim();
  if (value === '') return { ok: true, value: null };
  return value.length <= EMAIL_MAX && EMAIL.test(value) ? { ok: true, value } : { ok: false, code: 'EMAIL_INVALID' };
};

export type WorkerContact = { phone: string | null; email: string | null };

/**
 * Reads `phone` and `email` from a worker payload. Absent fields are left out
 * (an update keeps what is stored); null or '' clears.
 */
export const validateWorkerContact = (
  worker: Record<string, unknown>,
): { ok: true; values: Partial<WorkerContact> } | { ok: false; code: ContactErrorCode; error: string } => {
  const values: Partial<WorkerContact> = {};
  const failWith = (code: ContactErrorCode) => ({ ok: false as const, code, error: CONTACT_ERROR_MESSAGES[code] });
  if (worker.phone !== undefined) {
    if (worker.phone !== null && typeof worker.phone !== 'string') return failWith('PHONE_INVALID');
    const phone = normalizePhone(worker.phone ?? '');
    if (!phone.ok) return failWith(phone.code);
    values.phone = phone.value;
  }
  if (worker.email !== undefined) {
    if (worker.email !== null && typeof worker.email !== 'string') return failWith('EMAIL_INVALID');
    const email = normalizeEmail(worker.email ?? '');
    if (!email.ok) return failWith(email.code);
    values.email = email.value;
  }
  return { ok: true, values };
};

/** The wa.me click-to-chat link for an E.164 number, with the text filled in. */
export const whatsAppChatLink = (phoneE164: string, text: string): string =>
  `https://wa.me/${phoneE164.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
