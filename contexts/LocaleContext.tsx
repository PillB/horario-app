/**
 * LocaleContext — provides the i18n hook values via React context so any
 * component can call useT() without prop-drilling.
 *
 * Wrap the app root with <LocaleProvider> once, then call useT() anywhere.
 */

import React, { createContext, useContext, useEffect } from 'react';
import { useLocale, type TFunction } from '@/hooks/useLocale';
import { expectServerErrorLocale, markServerErrorLocaleReady, setServerErrorLocale } from '@/services/serverErrorLocale';
import type { LangCode, Translations } from '@/locales/en';

type LocaleContextValue = {
  t: TFunction;
  langCode: LangCode;
  locale: Translations;
  setLanguage: (code: LangCode) => Promise<void>;
  isLoading: boolean;
};

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function LocaleProvider({ children }: { children: React.ReactNode }) {
  // Before the first render's effects start any load (CHG-154): failures wait for the language.
  expectServerErrorLocale();
  const value = useLocale();
  // Refusals from the proxy are turned into text in the services, outside React (CHG-110).
  useEffect(() => {
    setServerErrorLocale(value.locale);
    if (!value.isLoading) markServerErrorLocaleReady();
  }, [value.locale, value.isLoading]);
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

/** Call inside any component to access translations */
export function useT(): LocaleContextValue {
  const ctx = useContext(LocaleContext);
  if (!ctx) throw new Error('useT must be used inside <LocaleProvider>');
  return ctx;
}
