/**
 * RequestsSummaryCard (CHG-111) — on Home, for a manager: how many staff
 * requests wait for an answer, with a link to the scheduler's team step where
 * they are answered. Nothing when none wait, or for a member.
 */
import React from 'react';
import { StyleSheet } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { TextActionButton } from '@/components/scheduler/TextActionButton';
import { useT } from '@/contexts/LocaleContext';
import type { Viewer } from '@/utils/staffRequests';

type Props = { pendingCount: number; viewer: Viewer | null; onOpen: () => void };

export function RequestsSummaryCard({ pendingCount, viewer, onOpen }: Props) {
  const { t } = useT();
  if (!viewer?.canManage || pendingCount === 0) return null;
  return (
    <ThemedView style={styles.card} testID="requests-summary">
      <ThemedText type="subtitle">{t('requests.homeCard.title')}</ThemedText>
      <ThemedText>{t('requests.homeCard.body', { n: String(pendingCount) })}</ThemedText>
      <TextActionButton
        label={t('requests.homeCard.open')}
        onPress={onOpen}
        accessibilityLabel={t('requests.homeCard.openA11y')}
        accessibilityHint={t('requests.homeCard.openHint')}
        testID="requests-summary-open"
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, padding: 16, gap: 8, marginBottom: 16 },
});
