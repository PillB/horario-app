/**
 * The language proxy refusals are shown in (CHG-110). The services read the
 * proxy's error body outside React, so LocaleProvider sets the active locale
 * here and every service turns a coded refusal into that language's sentence
 * (utils/serverErrors.ts). English until a language has loaded.
 */
import { en, type Translations } from '@/locales/en';
import { serverErrorText } from '@/utils/serverErrors';

let active: Translations = en;

export function setServerErrorLocale(locale: Translations): void {
  active = locale;
}

/** The sentence to show for a proxy error body, in the active language; null when the body has none. */
export function proxyErrorText(body: unknown): string | null {
  return serverErrorText(body, active);
}
