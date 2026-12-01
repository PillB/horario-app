/**
 * /privacy: Privacy Policy. Public: it sits outside the (tabs) group, whose
 * layout sends signed-out visitors to /welcome, so anyone can read it.
 * Text: locales legal.privacy.*; facts, data inventory and providers: constants/legal.ts.
 */
import React from 'react';

import { LegalDocument } from '@/components/legal/LegalDocument';
import { PageTitle } from '@/components/PageTitle';
import { useT } from '@/contexts/LocaleContext';

export default function PrivacyScreen() {
  const { t } = useT();
  return (
    <>
      <PageTitle title={t('legal.privacy.pageTitle')} />
      <LegalDocument doc="privacy" />
    </>
  );
}
