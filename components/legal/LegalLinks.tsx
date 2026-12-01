/**
 * The two links every public and account surface carries: Terms of Service
 * and Privacy Policy (/terms, /privacy). Both pages are public, so the links
 * work signed out.
 *
 * Link asChild passes style straight to the DOM on web: one flat object.
 */
import { Link } from 'expo-router';
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { brand } from '@/constants/Colors';
import { LEGAL_ROUTES, type LegalDoc } from '@/constants/legal';
import { useT } from '@/contexts/LocaleContext';

const DOCS: readonly LegalDoc[] = ['terms', 'privacy'];

type Props = {
  /** Text colour; teal 700 by default (5.47:1 on white). Pass the theme's tintText on dark surfaces. */
  color?: string;
  /** Called before navigating, e.g. to close the modal the links sit in. */
  onNavigate?: () => void;
};

export function LegalLinks({ color = brand.primaryDark, onNavigate }: Props) {
  const { t } = useT();
  const textStyle = StyleSheet.flatten([styles.text, { color }]);
  return (
    <View style={styles.row} accessibilityLabel={t('legal.linksLabel')}>
      {DOCS.map((doc) => (
        <Link key={doc} href={LEGAL_ROUTES[doc]} onPress={onNavigate} asChild>
          <Pressable
            style={styles.link}
            accessibilityRole="link"
            accessibilityLabel={t(`legal.${doc}Link`)}
            accessibilityHint={t(`legal.${doc}LinkHint`)}>
            <ThemedText style={textStyle}>{t(`legal.${doc}Link`)}</ThemedText>
          </Pressable>
        </Link>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 16 },
  link: { minHeight: 44, justifyContent: 'center' },
  text: { fontSize: 15, fontWeight: '600', textDecorationLine: 'underline', lineHeight: 22 },
});
