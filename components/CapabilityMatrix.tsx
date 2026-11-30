// components/CapabilityMatrix.tsx
/**
 * CapabilityMatrix — what each plan includes (Gratis, Esencial, Pro), on Profile.
 *
 * Every cell comes from `constants/pricing.ts`, the definition the proxy
 * enforces: the limits from TIER_LIMITS and the features from FEATURE_GATES.
 * Only features that exist in the app are listed (CAPABILITY_FEATURES); gates
 * for planned features (swaps, PIN clock, hours export…) are not shown as
 * included. Before (red team H4) it was a hand-written Free / Pro table that
 * put unlimited people and auto-schedule on Pro only although Esencial has 40
 * people and unlimited auto-schedule, and listed messaging, advanced analytics
 * and priority support, which do not exist.
 */
import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { brand, Colors, type ThemeColors } from '@/constants/Colors';
import {
  PAID_TIERS,
  TIER_LIMITS,
  TIER_META,
  TIERS,
  tierCanAccessFeature,
  type SubscriptionTier,
  type TierLimits,
} from '@/constants/pricing';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';

// ─── Rows (pure, from pricing.ts) ─────────────────────────────────────────────

/** A cell: included or not, a number, unlimited, or one per paid location. */
export type CapabilityCell =
  | { kind: 'included' }
  | { kind: 'notIncluded' }
  | { kind: 'count'; n: number }
  | { kind: 'unlimited' }
  | { kind: 'perPaidLocation' };

export type CapabilityRow = { key: string; cells: Record<SubscriptionTier, CapabilityCell> };

/** Features that exist in the app today, in display order, by their FEATURE_GATES name. */
export const CAPABILITY_FEATURES = [
  'scheduling.manual_assign',
  'availability',
  'labor_law.warnings',
  'uncovered_loss_metric',
  'demand_forecast',
  'integrations.pos',
] as const;

const limitCell = (value: number): CapabilityCell =>
  Number.isFinite(value) ? { kind: 'count', n: value } : { kind: 'unlimited' };

const limitRow = (key: string, pick: (limits: TierLimits) => number): CapabilityRow => ({
  key,
  cells: Object.fromEntries(TIERS.map((tier) => [tier, limitCell(pick(TIER_LIMITS[tier]))])) as Record<SubscriptionTier, CapabilityCell>,
});

/**
 * The table's rows. A paid plan is bought per location (server/plans.ts: the
 * subscription's quantity is the location quota), so its location cell says so
 * instead of a fixed number.
 */
export function buildCapabilityRows(): CapabilityRow[] {
  const locations: CapabilityRow = {
    key: 'locations',
    cells: Object.fromEntries(
      TIERS.map((tier) => [
        tier,
        (PAID_TIERS as SubscriptionTier[]).includes(tier) ? { kind: 'perPaidLocation' } : limitCell(TIER_LIMITS[tier].maxLocations),
      ]),
    ) as Record<SubscriptionTier, CapabilityCell>,
  };
  const features = CAPABILITY_FEATURES.map((feature) => ({
    key: feature,
    cells: Object.fromEntries(
      TIERS.map((tier) => [tier, tierCanAccessFeature(tier, feature) ? { kind: 'included' } : { kind: 'notIncluded' }]),
    ) as Record<SubscriptionTier, CapabilityCell>,
  }));
  return [
    limitRow('people', (limits) => limits.maxWorkers),
    locations,
    limitRow('autoSchedule', (limits) => limits.maxAutoSchedulesPerMonth),
    ...features,
  ];
}

const ROWS = buildCapabilityRows();

// ─── Component ────────────────────────────────────────────────────────────────

export type CapabilityMatrixProps = {
  /** Shows a "See plans" button under the table. */
  onUpgradePress?: () => void;
};

type T = ReturnType<typeof useT>['t'];

/** The row's label: the feature name with dots replaced, e.g. capability.row.labor_law_warnings. */
const rowLabel = (key: string, t: T): string => t(`capability.row.${key.replace(/\./g, '_')}`);

function cellText(row: CapabilityRow, cell: CapabilityCell, t: T): string {
  switch (cell.kind) {
    case 'included':
      return '✓';
    case 'notIncluded':
      return '–';
    case 'unlimited':
      return t('capability.unlimited');
    case 'perPaidLocation':
      return t('capability.perPaidLocation');
    case 'count':
      return row.key === 'autoSchedule' ? t('capability.weeksPerMonth', { n: String(cell.n) }) : String(cell.n);
  }
}

function cellA11y(row: CapabilityRow, cell: CapabilityCell, t: T): string {
  if (cell.kind === 'included') return t('capability.icon.included');
  if (cell.kind === 'notIncluded') return t('capability.icon.notIncluded');
  return cellText(row, cell, t);
}

export function CapabilityMatrix({ onUpgradePress }: CapabilityMatrixProps) {
  const colors = Colors[useColorScheme() ?? 'light'];
  const styles = makeStyles(colors);
  const { t } = useT();

  return (
    <ThemedView style={styles.container} testID="capability-matrix">
      <View style={styles.headerRow} accessibilityRole="header">
        <View style={[styles.cell, styles.featureCell]}>
          <ThemedText style={styles.headerText}>{t('capability.header.feature')}</ThemedText>
        </View>
        {TIERS.map((tier) => (
          <View key={tier} style={[styles.cell, styles.tierCell, styles.centeredCell]}>
            <ThemedText style={[styles.headerText, { color: TIER_META[tier].color }]}>{TIER_META[tier].label}</ThemedText>
          </View>
        ))}
      </View>

      <View style={styles.divider} accessibilityElementsHidden />

      {ROWS.map((row, index) => {
        const label = rowLabel(row.key, t);
        const a11y = `${label}: ${TIERS.map((tier) => `${TIER_META[tier].label} ${cellA11y(row, row.cells[tier], t)}`).join(', ')}`;
        return (
          <View
            key={row.key}
            style={[styles.row, index % 2 === 0 ? styles.rowEven : styles.rowOdd]}
            accessible
            accessibilityLabel={a11y}
            testID={`capability-row-${row.key}`}
          >
            <View style={[styles.cell, styles.featureCell]}>
              <ThemedText style={styles.featureText}>{label}</ThemedText>
            </View>
            {TIERS.map((tier) => {
              const cell = row.cells[tier];
              return (
                <View key={tier} style={[styles.cell, styles.tierCell, styles.centeredCell]} accessibilityElementsHidden>
                  <ThemedText
                    style={[styles.cellText, cell.kind === 'included' && styles.included, cell.kind === 'notIncluded' && styles.notIncluded]}
                    testID={`capability-${row.key}-${tier}`}
                  >
                    {cellText(row, cell, t)}
                  </ThemedText>
                </View>
              );
            })}
          </View>
        );
      })}

      <View style={styles.divider} accessibilityElementsHidden />
      <View style={styles.footer}>
        <ThemedText style={styles.note}>{t('capability.note')}</ThemedText>
        {onUpgradePress ? (
          <Pressable
            onPress={onUpgradePress}
            style={({ pressed }) => [styles.ctaButton, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityLabel={t('capability.seePlans')}
            accessibilityHint={t('capability.seePlansHint')}
          >
            <ThemedText style={styles.ctaButtonText}>{t('capability.seePlans')}</ThemedText>
          </Pressable>
        ) : null}
      </View>
    </ThemedView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: {
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border ?? '#E2E8F0',
      overflow: 'hidden',
      marginVertical: 8,
    },
    headerRow: { flexDirection: 'row', backgroundColor: colors.surfaceSecondary, paddingVertical: 4 },
    headerText: { fontSize: 12, fontWeight: '700', letterSpacing: 0.4, color: colors.textSecondary },
    cell: { paddingVertical: 10, paddingHorizontal: 6 },
    featureCell: { flex: 1, paddingLeft: 10 },
    tierCell: { width: 76 },
    centeredCell: { alignItems: 'center', justifyContent: 'center' },
    row: { flexDirection: 'row', alignItems: 'center' },
    rowEven: { backgroundColor: colors.background },
    rowOdd: { backgroundColor: colors.surfaceSecondary },
    featureText: { fontSize: 14, color: colors.text, lineHeight: 20 },
    cellText: { fontSize: 12, color: colors.text, textAlign: 'center', lineHeight: 16 },
    included: { color: colors.tintText, fontSize: 16, fontWeight: '700' },
    notIncluded: { color: colors.textSecondary, fontSize: 16 },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border ?? '#E2E8F0' },
    footer: { padding: 12, gap: 8 },
    note: { fontSize: 12, color: colors.textSecondary, lineHeight: 18 },
    ctaButton: {
      alignSelf: 'flex-start',
      borderWidth: 1.5,
      borderColor: brand.primary,
      borderRadius: 10,
      paddingVertical: 10,
      paddingHorizontal: 16,
      minHeight: 44,
      justifyContent: 'center',
    },
    ctaButtonText: { color: colors.tintText, fontSize: 14, fontWeight: '600' },
    pressed: { opacity: 0.8 },
  });
