/**
 * t() for shared components and hooks that may render outside <LocaleProvider>
 * (a test, or the error boundary above it): the provider's t when there is
 * one, else English (useT throws there). CHG-110.
 */
import { useT } from '@/contexts/LocaleContext';
import type { TFunction } from '@/hooks/useLocale';
import { englishText } from '@/utils/englishText';

export function useOptionalT(): TFunction {
  try {
    return useT().t;
  } catch {
    return englishText;
  }
}
