/**
 * /terms: Terms of Service. Public: it sits outside the (tabs) group, whose
 * layout sends signed-out visitors to /welcome, so anyone can read it.
 * Text: locales legal.terms.*; facts and placeholders: constants/legal.ts.
 */
import React from 'react';

import { LegalDocument } from '@/components/legal/LegalDocument';
import { PageTitle } from '@/components/PageTitle';
import { useT } from '@/contexts/LocaleContext';

export default function TermsScreen() {
  const { t } = useT();
  return (
    <>
      <PageTitle title={t('legal.terms.pageTitle')} />
      <LegalDocument doc="terms" />
    </>
  );
}
