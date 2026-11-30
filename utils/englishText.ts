/**
 * English text by locale key, outside React (CHG-110): the default for pure
 * functions that take a t() (so their tests and logs keep the English text)
 * and for components rendered outside <LocaleProvider>. '' for a missing key,
 * as useLocale's t() returns.
 */
import { en } from '@/locales/en';
import { formatMessage } from '@/utils/serverErrors';

export function englishText(key: string, params?: Record<string, string>): string {
  const value = key
    .split('.')
    .reduce<unknown>((node, part) => (node !== null && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined), en);
  return typeof value === 'string' ? formatMessage(value, params) : '';
}
