/**
 * Renders the Terms of Service or the Privacy Policy from the locale
 * (`legal.<doc>.*`) and the facts in constants/legal.ts.
 *
 * Public: routes app/terms.tsx and app/privacy.tsx sit outside the (tabs)
 * group, so no sign-in redirect applies (as app/welcome.tsx). Nothing here
 * reads the clock or the device locale, so the build-time HTML matches the
 * first client render.
 */
import { Link } from 'expo-router';
import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { LegalLinks } from '@/components/legal/LegalLinks';
import { ThemedText } from '@/components/ThemedText';
import { brand } from '@/constants/Colors';
import {
  DATA_CATEGORIES,
  LEGAL_REVIEWED,
  LEGAL_SECTIONS,
  PADDLE_LINKS,
  PROCESSORS,
  legalFactParams,
  type LegalDoc,
  type LegalSection,
} from '@/constants/legal';
import { TRIAL_DAYS } from '@/constants/pricing';
import { useT } from '@/contexts/LocaleContext';

const INK = '#0F172A';
const BODY = '#334155'; // 10.4:1 on white

type Translate = (key: string, params?: Record<string, string>) => string;

/** `p1` … `pN` of a section. */
const paragraphKeys = (section: LegalSection): string[] =>
  Array.from({ length: section.paragraphs }, (_, i) => `p${i + 1}`);

function DataCategoryList({ t }: { t: Translate }) {
  return (
    <View style={styles.list}>
      {DATA_CATEGORIES.map((id) => (
        <View key={id} style={styles.listItem}>
          <ThemedText style={styles.itemTitle}>{t(`legal.privacy.data.${id}.title`)}</ThemedText>
          <ThemedText style={styles.body}>{t(`legal.privacy.data.${id}.body`)}</ThemedText>
        </View>
      ))}
    </View>
  );
}

function ProcessorList({ t, params }: { t: Translate; params: Record<string, string> }) {
  return (
    <View style={styles.list}>
      {PROCESSORS.map((id) => (
        <ThemedText key={id} style={styles.body}>{`• ${t(`legal.privacy.processors.${id}`, params)}`}</ThemedText>
      ))}
    </View>
  );
}

function PaddleLinkList({ t }: { t: Translate }) {
  return (
    <View style={styles.list}>
      {/* A real <a href> on the web (new tab), the browser on native. */}
      {(Object.keys(PADDLE_LINKS) as (keyof typeof PADDLE_LINKS)[]).map((id) => (
        <Link key={id} href={PADDLE_LINKS[id]} target="_blank" rel="noopener noreferrer" asChild>
          <Pressable
            style={styles.externalLink}
            accessibilityRole="link"
            accessibilityLabel={t(`legal.paddle.${id}`)}
            accessibilityHint={t('legal.externalHint')}>
            <ThemedText style={styles.linkText}>{t(`legal.paddle.${id}`)}</ThemedText>
          </Pressable>
        </Link>
      ))}
    </View>
  );
}

function SectionList({ section, t, params }: { section: LegalSection; t: Translate; params: Record<string, string> }) {
  if (section.list === 'dataCategories') return <DataCategoryList t={t} />;
  if (section.list === 'processors') return <ProcessorList t={t} params={params} />;
  if (section.list === 'paddleLinks') return <PaddleLinkList t={t} />;
  return null;
}

export function LegalDocument({ doc }: { doc: LegalDoc }) {
  const { t } = useT();
  const params = useMemo(() => ({ ...legalFactParams(t), trialDays: String(TRIAL_DAYS) }), [t]);

  return (
    <ScrollView style={styles.root} contentContainerStyle={styles.scroll}>
      <View style={styles.page}>
        <Link href="/welcome" asChild>
          <Pressable
            style={styles.back}
            accessibilityRole="link"
            accessibilityLabel={t('legal.backHome')}
            accessibilityHint={t('legal.backHomeHint')}>
            <ThemedText style={styles.linkText}>{t('legal.backHome')}</ThemedText>
          </Pressable>
        </Link>

        {LEGAL_REVIEWED ? null : (
          <View style={styles.draft} accessibilityRole="alert" testID="legal-draft-banner">
            <ThemedText style={styles.draftText}>{t('legal.draftBanner')}</ThemedText>
          </View>
        )}

        <ThemedText style={styles.title} accessibilityRole="header">{t(`legal.${doc}.title`)}</ThemedText>
        <ThemedText style={styles.muted}>{t('legal.lastUpdated', params)}</ThemedText>
        <ThemedText style={styles.body}>{t(`legal.${doc}.intro`, params)}</ThemedText>

        {LEGAL_SECTIONS[doc].map((section) => (
          <View key={section.id} style={styles.section}>
            <ThemedText style={styles.h2} accessibilityRole="header">
              {t(`legal.${doc}.${section.id}.title`)}
            </ThemedText>
            {paragraphKeys(section).map((p) => (
              <ThemedText key={p} style={styles.body}>{t(`legal.${doc}.${section.id}.${p}`, params)}</ThemedText>
            ))}
            <SectionList section={section} t={t} params={params} />
          </View>
        ))}

        <View style={styles.footer}>
          <LegalLinks />
        </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.primarySurface },
  scroll: { paddingHorizontal: 16, paddingVertical: 24 },
  page: {
    width: '100%',
    maxWidth: 760,
    alignSelf: 'center',
    gap: 12,
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
  },
  back: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  draft: { borderWidth: 2, borderColor: '#B45309', backgroundColor: '#FFFBEB', borderRadius: 12, padding: 14 },
  draftText: { fontSize: 16, fontWeight: '700', color: '#78350F', lineHeight: 24 },
  title: { fontSize: 30, fontWeight: '800', color: INK, lineHeight: 38 },
  h2: { fontSize: 20, fontWeight: '700', color: INK, lineHeight: 28, marginTop: 8 },
  section: { gap: 8, marginTop: 8 },
  body: { fontSize: 16, color: BODY, lineHeight: 24 },
  muted: { fontSize: 15, color: BODY, lineHeight: 22 },
  list: { gap: 10, paddingLeft: 4 },
  listItem: { gap: 2 },
  itemTitle: { fontSize: 16, fontWeight: '700', color: INK, lineHeight: 24 },
  externalLink: { minHeight: 44, justifyContent: 'center' },
  linkText: { fontSize: 16, fontWeight: '600', color: brand.primaryDark, textDecorationLine: 'underline', lineHeight: 24 },
  footer: { marginTop: 16, borderTopWidth: 1, borderTopColor: '#E2E8F0', paddingTop: 12 },
});
