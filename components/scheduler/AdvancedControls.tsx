import React, { useCallback, useEffect, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { Colors, brand } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useT } from '@/contexts/LocaleContext';
import type { LocationOverride } from '@/services/labor/overrides';
import {
  checkBusinessLimits,
  limitsFromOverrides,
  parseLimitField,
  type BusinessLimits,
  type LimitField,
  type LimitsCheck,
} from '@/utils/businessLimits';
import type { BusinessLocation } from '@/utils/locationValidation';

/**
 * The business's own limits for auto-assign, saved per location (CHG-110):
 * minimum rest between shifts and maximum weekly hours, stored as the
 * location's stricter-only overrides (utils/businessLimits.ts) and read by
 * every later run, also after a reload. A value the law already meets is
 * explained and not saved. Removed: minimum shift length, the multi-location
 * switch and the location names field, which no engine read (the roster
 * step's location picker chooses the location).
 */

// ─── Internal Types ───────────────────────────────────────────────────────────

type IndustryPresetKey = 'restaurant' | 'retail' | 'cafe' | 'hotel';

type Draft = Record<LimitField, string>;

// ─── Constants ────────────────────────────────────────────────────────────────

/** Suggested business limits to start from (not law; the law's own limits always apply). */
const INDUSTRY_PRESETS: Record<IndustryPresetKey, Record<LimitField, number>> = {
  restaurant: { minRestHours: 10, maxWeeklyHours: 40 },
  retail: { minRestHours: 8, maxWeeklyHours: 40 },
  cafe: { minRestHours: 8, maxWeeklyHours: 35 },
  hotel: { minRestHours: 11, maxWeeklyHours: 48 },
};

// i18n keys for each preset — matched 1-to-1 with IndustryPresetKey
const PRESET_I18N_KEYS: Record<IndustryPresetKey, string> = {
  restaurant: 'advancedControls.presets.restaurant',
  retail: 'advancedControls.presets.retail',
  cafe: 'advancedControls.presets.cafe',
  hotel: 'advancedControls.presets.hotel',
};

const PRESET_KEYS = Object.keys(INDUSTRY_PRESETS) as IndustryPresetKey[];

// ─── Helpers ──────────────────────────────────────────────────────────────────

const draftOf = (limits: BusinessLimits): Draft => ({
  minRestHours: limits.minRestHours === null ? '' : String(limits.minRestHours),
  maxWeeklyHours: limits.maxWeeklyHours === null ? '' : String(limits.maxWeeklyHours),
});

type Translate = (key: string, params?: Record<string, string>) => string;

/** The sentence for a check that refused the limits (what happened and what to do). */
const refusalText = (check: Exclude<LimitsCheck, { ok: true }>, t: Translate): string => {
  if (check.kind === 'invalid') return check.message;
  if (check.kind === 'out_of_range') {
    return t(check.field === 'minRestHours' ? 'advancedControls.limits.restRange' : 'advancedControls.limits.weeklyRange', { max: String(check.max) });
  }
  return t(check.field === 'minRestHours' ? 'advancedControls.limits.restNotStricter' : 'advancedControls.limits.weeklyNotStricter', {
    place: check.place,
    law: String(check.law),
    value: String(check.value),
  });
};

// ─── Sub-component: Collapse Section ─────────────────────────────────────────

type CollapseSectionProps = {
  title: string;
  accessibilityHint?: string;
  children: React.ReactNode;
  initiallyOpen?: boolean;
  accentColor: string;
  borderColor: string;
  textColor: string;
  expandedLabel: string;
  collapsedLabel: string;
};

/**
 * A header that shows or hides its body. The body is rendered only while open
 * (CHG-110): before, a closed body stayed in the page at height 0 with its
 * overflow clipped, so its buttons were still in the tab order and the
 * accessibility tree, and a click aimed at one landed on the card around it
 * (Playwright: "<div ...> intercepts pointer events"). The header says whether
 * it is open (aria-expanded).
 */
function CollapseSection({
  title,
  accessibilityHint,
  children,
  initiallyOpen = false,
  accentColor,
  borderColor,
  textColor,
  expandedLabel,
  collapsedLabel,
}: CollapseSectionProps) {
  const [open, setOpen] = useState(initiallyOpen);
  const toggle = useCallback(() => setOpen((prev) => !prev), []);

  return (
    <View style={[innerStyles.subSection, { borderColor }]}>
      <Pressable
        onPress={toggle}
        accessibilityRole="button"
        accessibilityLabel={`${title} ${open ? expandedLabel : collapsedLabel}`}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        style={innerStyles.subHeader}
      >
        <ThemedText style={[innerStyles.subTitle, { color: textColor }]}>
          {title}
        </ThemedText>
        <ThemedText style={[innerStyles.chevron, { color: accentColor }]}>
          {open ? '▴' : '▾'}
        </ThemedText>
      </Pressable>

      {open ? <View style={innerStyles.subContent}>{children}</View> : null}
    </View>
  );
}

// ─── Sub-component: Number Input Row ─────────────────────────────────────────

type NumberRowProps = {
  label: string;
  value: string;
  unit: string;
  onChangeText: (v: string) => void;
  accessibilityLabel: string;
  inputBg: string;
  borderColor: string;
  textColor: string;
  placeholderColor: string;
};

function NumberRow({
  label,
  value,
  unit,
  onChangeText,
  accessibilityLabel,
  inputBg,
  borderColor,
  textColor,
  placeholderColor,
}: NumberRowProps) {
  return (
    <View style={innerStyles.row}>
      <ThemedText style={[innerStyles.rowLabel, { color: textColor }]}>
        {label}
      </ThemedText>
      <View style={innerStyles.rowRight}>
        <TextInput
          value={value}
          onChangeText={onChangeText}
          keyboardType="number-pad"
          accessibilityLabel={accessibilityLabel}
          style={[
            innerStyles.numberInput,
            {
              backgroundColor: inputBg,
              borderColor,
              color: textColor,
            },
          ]}
          placeholderTextColor={placeholderColor}
        />
        <ThemedText style={[innerStyles.unit, { color: placeholderColor }]}>
          {unit}
        </ThemedText>
      </View>
    </View>
  );
}

/** Reads the two fields and checks them against the location's law: the overrides to save, or the sentence to show. */
const limitsToSave = (
  draft: Draft,
  location: BusinessLocation,
  t: Translate,
): { ok: true; overrides: LocationOverride[] } | { ok: false; text: string } => {
  const minRestHours = parseLimitField(draft.minRestHours);
  const maxWeeklyHours = parseLimitField(draft.maxWeeklyHours);
  if (minRestHours === undefined || maxWeeklyHours === undefined) return { ok: false, text: t('advancedControls.limits.notNumber') };
  const check = checkBusinessLimits(location, { minRestHours, maxWeeklyHours });
  return check.ok ? { ok: true, overrides: check.overrides } : { ok: false, text: refusalText(check, t) };
};

const PANEL_COLORS = {
  light: { cardBg: '#FFFFFF', borderColor: '#CCEDE9', textColor: '#134E4A', subtextColor: '#64748B', inputBg: '#F0FDFA', inputBorder: '#99F6E4', presetInactiveBg: '#F0FDFA' },
  dark: { cardBg: '#1C2630', borderColor: '#2D3F50', textColor: '#E2F7F5', subtextColor: '#8BAAB8', inputBg: '#1A2835', inputBorder: '#2D4A58', presetInactiveBg: '#1A2835' },
} as const;

type Notice = { kind: 'success' | 'error'; text: string } | null;

/** The save button and the sentence that answers it. */
function SaveLimits({ label, savingLabel, hint, saving, onPress, notice, noticeColors }: {
  label: string;
  savingLabel: string;
  hint: string;
  saving: boolean;
  onPress: () => void;
  notice: Notice;
  noticeColors: Record<'error' | 'success', string>;
}) {
  return (
    <>
      <Pressable
        onPress={onPress}
        disabled={saving}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={hint}
        accessibilityState={{ disabled: saving, busy: saving }}
        style={[innerStyles.saveButton, { backgroundColor: brand.primaryDark, opacity: saving ? 0.6 : 1 }]}
        testID="advanced-controls-save"
      >
        <ThemedText style={innerStyles.saveButtonText}>{saving ? savingLabel : label}</ThemedText>
      </Pressable>
      {notice ? (
        <ThemedText
          accessibilityLiveRegion="polite"
          style={[innerStyles.notice, { color: noticeColors[notice.kind] }]}
          testID="advanced-controls-notice"
        >
          {notice.text}
        </ThemedText>
      ) : null}
    </>
  );
}

// ─── Props ────────────────────────────────────────────────────────────────────

type Props = {
  /** The location auto-assign runs for (the roster step's picker); null when none is set up. */
  location: BusinessLocation | null | undefined;
  /** Saves the location's overrides (upsertLocation, which checks them again). */
  onSave: (overrides: LocationOverride[]) => Promise<{ ok: true } | { ok: false; error: string }>;
};

// ─── Main Component ───────────────────────────────────────────────────────────

export function AdvancedControls({ location, onSave }: Props) {
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const { t } = useT();

  const { cardBg, borderColor, textColor, subtextColor, inputBg, inputBorder, presetInactiveBg } = PANEL_COLORS[colorScheme === 'dark' ? 'dark' : 'light'];
  const presetActiveBg = brand.primary;
  // Chevron glyphs are text: use the text-safe teal, not the fill teal.
  const accentText = colors.tintText;
  const presetActiveBorder = brand.primaryDark;
  const presetInactiveBorder = inputBorder;

  // The body is rendered only while open (see CollapseSection).
  const [outerOpen, setOuterOpen] = useState(false);
  const toggleOuter = useCallback(() => setOuterOpen((prev) => !prev), []);

  const [draft, setDraft] = useState<Draft>(() => draftOf(limitsFromOverrides(location?.overrides)));
  const [activePreset, setActivePreset] = useState<IndustryPresetKey | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  // What is stored for the picked location; a new location or a saved change shows its values.
  const storedKey = location ? `${location.id}|${location.updatedAt ?? ''}|${JSON.stringify(location.overrides)}` : '';
  useEffect(() => {
    setDraft(draftOf(limitsFromOverrides(location?.overrides)));
    setActivePreset(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- storedKey names what changed
  }, [storedKey]);
  // Another location's message does not stay on screen.
  const locationId = location?.id ?? null;
  useEffect(() => setNotice(null), [locationId]);

  // Resolved translation strings for section expanded/collapsed state labels
  const sectionExpandedLabel = t('advancedControls.a11y.subsectionExpanded');
  const sectionCollapsedLabel = t('advancedControls.a11y.subsectionCollapsed');

  const handleField = useCallback(
    (field: LimitField) => (value: string) => {
      setDraft((prev) => ({ ...prev, [field]: value }));
      setActivePreset(null);
      setNotice(null);
    },
    [],
  );

  const handlePreset = useCallback((key: IndustryPresetKey) => {
    setDraft(draftOf(INDUSTRY_PRESETS[key]));
    setActivePreset(key);
    setNotice(null);
  }, []);

  const handleSave = useCallback(async () => {
    if (!location || saving) return;
    const check = limitsToSave(draft, location, t);
    if (!check.ok) {
      setNotice({ kind: 'error', text: check.text });
      return;
    }
    setSaving(true);
    const result = await onSave(check.overrides);
    setSaving(false);
    setNotice(
      result.ok
        ? { kind: 'success', text: t('advancedControls.limits.saved', { name: location.name }) }
        : { kind: 'error', text: t('advancedControls.limits.saveFailed', { error: result.error }) },
    );
  }, [draft, location, onSave, saving, t]);

  const unitHours = t('advancedControls.unit.hours');

  return (
    <ThemedView style={[innerStyles.card, { backgroundColor: cardBg, borderColor }]}>
      {/* ── Outer header ── */}
      <Pressable
        onPress={toggleOuter}
        accessibilityRole="button"
        accessibilityLabel={`${t('advancedControls.title')} ${outerOpen ? sectionExpandedLabel : sectionCollapsedLabel}`}
        accessibilityHint={t('advancedControls.a11y.outerHint')}
        accessibilityState={{ expanded: outerOpen }}
        aria-expanded={outerOpen}
        style={innerStyles.outerHeader}
      >
        <View style={innerStyles.outerHeaderLeft}>
          <ThemedText style={[innerStyles.outerTitle, { color: textColor }]}>
            {t('advancedControls.title')}
          </ThemedText>
        </View>
        <ThemedText style={[innerStyles.chevron, { color: accentText }]}>
          {outerOpen ? '▴' : '▾'}
        </ThemedText>
      </Pressable>

      {outerOpen && !location ? (
        <View style={innerStyles.outerBody}>
          <ThemedText style={[innerStyles.intro, { color: subtextColor }]} testID="advanced-controls-no-location">
            {t('advancedControls.limits.needsLocation')}
          </ThemedText>
        </View>
      ) : null}

      {outerOpen && location ? (
        <View style={innerStyles.outerBody}>
          <ThemedText style={[innerStyles.intro, { color: subtextColor }]}>
            {t('advancedControls.limits.intro', { name: location.name })}
          </ThemedText>
          <CollapseSection
            title={t('advancedControls.constraints.title')}
            accessibilityHint={t('advancedControls.a11y.constraintsHint')}
            initiallyOpen
            accentColor={accentText}
            borderColor={borderColor}
            textColor={textColor}
            expandedLabel={sectionExpandedLabel}
            collapsedLabel={sectionCollapsedLabel}
          >
            <NumberRow
              label={t('advancedControls.constraints.minRest')}
              value={draft.minRestHours}
              unit={unitHours}
              onChangeText={handleField('minRestHours')}
              accessibilityLabel={t('advancedControls.a11y.minRestA11y')}
              inputBg={inputBg}
              borderColor={inputBorder}
              textColor={textColor}
              placeholderColor={subtextColor}
            />
            <NumberRow
              label={t('advancedControls.constraints.maxWeekly')}
              value={draft.maxWeeklyHours}
              unit={unitHours}
              onChangeText={handleField('maxWeeklyHours')}
              accessibilityLabel={t('advancedControls.a11y.maxWeeklyA11y')}
              inputBg={inputBg}
              borderColor={inputBorder}
              textColor={textColor}
              placeholderColor={subtextColor}
            />
            <ThemedText style={[innerStyles.intro, { color: subtextColor }]}>
              {t('advancedControls.limits.emptyMeansLaw')}
            </ThemedText>
          </CollapseSection>

          <CollapseSection
            title={t('advancedControls.presets.title')}
            accessibilityHint={t('advancedControls.a11y.presetsHint')}
            accentColor={accentText}
            borderColor={borderColor}
            textColor={textColor}
            expandedLabel={sectionExpandedLabel}
            collapsedLabel={sectionCollapsedLabel}
          >
            <View style={innerStyles.presetRow}>
              {PRESET_KEYS.map((key) => {
                const isActive = activePreset === key;
                return (
                  <Pressable
                    key={key}
                    onPress={() => handlePreset(key)}
                    accessibilityRole="button"
                    accessibilityLabel={t(PRESET_I18N_KEYS[key])}
                    accessibilityHint={t('advancedControls.a11y.presetHint')}
                    aria-pressed={isActive}
                    style={[
                      innerStyles.presetChip,
                      {
                        backgroundColor: isActive ? presetActiveBg : presetInactiveBg,
                        borderColor: isActive ? presetActiveBorder : presetInactiveBorder,
                      },
                    ]}
                  >
                    <ThemedText
                      style={[
                        innerStyles.presetChipText,
                        { color: isActive ? '#FFFFFF' : textColor },
                      ]}
                    >
                      {t(PRESET_I18N_KEYS[key])}
                    </ThemedText>
                  </Pressable>
                );
              })}
            </View>
          </CollapseSection>

          <SaveLimits
            label={t('advancedControls.limits.save', { name: location.name })}
            savingLabel={t('advancedControls.limits.saving')}
            hint={t('advancedControls.a11y.saveHint')}
            saving={saving}
            onPress={() => { void handleSave(); }}
            notice={notice}
            noticeColors={{ error: colors.error, success: colors.tintText }}
          />
        </View>
      ) : null}
    </ThemedView>
  );
}

// ─── Styles ────────────────────────────────────────────────────────────────────

const innerStyles = StyleSheet.create({
  card: {
    borderRadius: 14,
    borderWidth: 1.5,
    overflow: 'hidden',
    marginBottom: 8,
  },
  outerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  outerHeaderLeft: {
    flex: 1,
  },
  outerTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  outerBody: {
    paddingHorizontal: 12,
    paddingBottom: 12,
    gap: 8,
  },
  chevron: {
    fontSize: 18,
    fontWeight: '700',
  },

  // ── CollapseSection ────────────────────────────────────────────────────────
  subSection: {
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  subHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  subTitle: {
    fontSize: 13,
    fontWeight: '600',
    flex: 1,
  },
  subContent: {
    paddingHorizontal: 14,
    paddingBottom: 12,
    gap: 10,
  },

  // ── NumberRow ─────────────────────────────────────────────────────────────
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    minHeight: 44,
  },
  rowLabel: {
    flex: 1,
    fontSize: 13,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  numberInput: {
    width: 64,
    height: 36,
    borderRadius: 8,
    borderWidth: 1.5,
    textAlign: 'center',
    fontSize: 15,
    fontWeight: '600',
  },
  unit: {
    fontSize: 12,
    width: 36,
  },

  // ── Presets ───────────────────────────────────────────────────────────────
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetChip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1.5,
  },
  presetChipText: {
    fontSize: 13,
    fontWeight: '600',
  },

  // ── Save ──────────────────────────────────────────────────────────────────
  intro: {
    fontSize: 12,
    lineHeight: 17,
  },
  saveButton: {
    minHeight: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  saveButtonText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '700',
  },
  notice: {
    fontSize: 13,
    lineHeight: 18,
  },
});