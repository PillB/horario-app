/**
 * Coded server refusals (CHG-110), shared by the proxy and the app.
 *
 * The proxy answers a refusal the manager can act on with
 * `{ error, code, params }`. `error` is the English sentence built from
 * `en.serverErrors[code]` (so logs, tests and older clients keep the same
 * text); the app shows `serverErrors[code]` of the user's language with the
 * same params, and falls back to `error` for a code or language it does not
 * know. Before, every refusal reached a Spanish screen in English.
 */
import { en, type Translations } from '@/locales/en';

export type ServerErrorCode = keyof typeof en.serverErrors;
export type ServerErrorParams = Record<string, string>;
export type CodedError = { error: string; code: ServerErrorCode; params?: ServerErrorParams };

/** Replaces each {name} with params[name]; an unknown name stays as it is. */
export const formatMessage = (template: string, params?: ServerErrorParams): string =>
  params ? template.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(params, name) ? params[name] : whole)) : template;

/** The body of a coded refusal: the English sentence, the code and its params. */
export function codedError(code: ServerErrorCode, params?: ServerErrorParams): CodedError {
  return { error: formatMessage(en.serverErrors[code], params), code, ...(params ? { params } : {}) };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Params as sent: string values only (anything else is dropped, never shown as "[object Object]"). */
const stringParams = (raw: unknown): ServerErrorParams | undefined => {
  if (!isRecord(raw)) return undefined;
  return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
};

/** A weekday code the database sends ("Mon") in the locale's own abbreviation. */
const localDay = (day: string, locale: Translations): string => {
  const days = locale.weekday as Record<string, string | undefined>;
  return days[day.toLowerCase()] ?? day;
};

/**
 * The text to show for a proxy error body in the given locale: the locale's
 * sentence for a known code, else the server's `error`, else null.
 */
export function serverErrorText(body: unknown, locale: Translations): string | null {
  if (!isRecord(body)) return null;
  const fallback = typeof body.error === 'string' && body.error ? body.error : null;
  const code = body.code;
  if (typeof code !== 'string') return fallback;
  const template = (locale.serverErrors as Record<string, unknown> | undefined)?.[code];
  if (typeof template !== 'string') return fallback;
  const params = stringParams(body.params) ?? {};
  // A param the server did not send would show as "{name}": the server's sentence is better.
  const names = [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1] as string);
  if (!names.every((name) => Object.hasOwn(params, name))) return fallback;
  if (params.day) params.day = localDay(params.day, locale);
  return formatMessage(template, params);
}
