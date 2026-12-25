/**
 * ProfileScreen — account identity, subscription status, settings, and sign-out.
 *
 * When Clerk auth is enabled the screen shows real user data (email, plan) and
 * a functional sign-out button.  When running in dev-bypass mode it shows a
 * clear "Development mode" notice so the absence of real auth is obvious.
 *
 * Follows the same dynamic-require pattern used throughout the app so that
 * Clerk hooks are only called when ClerkProvider is mounted in the tree.
 */

import React, { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';

import { InfoTooltip } from '@/components/InfoTooltip';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { CapabilityMatrix } from '@/components/CapabilityMatrix';
import { PricingModal } from '@/components/PricingModal';
import { LegalLinks } from '@/components/legal/LegalLinks';
import { LocationsManager } from '@/components/locations/LocationsManager';
import { MyRequestsCard } from '@/components/requests/MyRequestsCard';
import { LanguageSelector } from '@/components/LanguageSelector';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { Colors, brand, type ThemeColors } from '@/constants/Colors';
import { TIER_META } from '@/constants/pricing';
import type { PlanUsage } from '@/services/subscriptionService';
import { useIdentity } from '@/contexts/IdentityContext';
import { useT } from '@/contexts/LocaleContext';
import { useWelcomeTour, TOUR_MODES } from '@/contexts/WelcomeTourContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useSubscription } from '@/hooks/useSubscription';
import { useViewer } from '@/hooks/useViewer';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { isDiagnosticsEnabled } from '@/utils/appEnv';
import { PageTitle } from '@/components/PageTitle';
import { labelInName } from '@/utils/labelInName';

/** The locations the server says are beyond the plan (null = not known). */
const lockedLocationIdsOf = (usage: PlanUsage | null): string[] | null => usage?.lockedLocationIds ?? null;

// ─── Constants ─────────────────────────────────────────────────────────────────

const AUTH_ENABLED = (process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY ?? '').startsWith('pk_');
const APP_VERSION = '1.0.0';

// ─── Clerk user info — two-implementation pattern (same as useSubscription) ────

type UserInfo = {
  email: string;
  displayName: string;
  initials: string;
  isLoaded: boolean;
};

function useUserInfoAuth(): UserInfo {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useUser } = require('@clerk/expo') as typeof import('@clerk/expo');
  const { user, isLoaded } = useUser();

  const email = user?.primaryEmailAddress?.emailAddress ?? '';
  const fullName = user?.fullName ?? user?.username ?? '';
  const nameParts = fullName.trim().split(/\s+/);
  const initials =
    nameParts.length >= 2
      ? `${nameParts[0][0]}${nameParts[nameParts.length - 1][0]}`.toUpperCase()
      : (nameParts[0]?.[0] ?? '?').toUpperCase();

  return { email, displayName: fullName, initials, isLoaded };
}

function useUserInfoBypass(): UserInfo {
  return {
    email: process.env.EXPO_PUBLIC_USER_ID ?? 'dev@equipara.app',
    displayName: '',
    initials: 'DV',
    isLoaded: true,
  };
}

const useUserInfo: () => UserInfo = AUTH_ENABLED ? useUserInfoAuth : useUserInfoBypass;

// ─── Sign-out — two-implementation pattern (same as useSubscription) ──────────

function useSignOutAuth(): (() => Promise<void>) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useAuth } = require('@clerk/expo') as typeof import('@clerk/expo');
  const { signOut } = useAuth();
  return signOut;
}

function useSignOutBypass(): null {
  return null;
}

const useSignOut: () => (() => Promise<void>) | null = AUTH_ENABLED
  ? useSignOutAuth
  : useSignOutBypass;

// ─── Sub-components ────────────────────────────────────────────────────────────

function SectionHeader({
  title,
  subtitle,
  tooltip,
  styles,
}: {
  title: string;
  subtitle?: string;
  tooltip?: string;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <View style={styles.sectionHeader}>
      <View style={styles.sectionTitleRow}>
        <ThemedText type="subtitle" style={styles.sectionTitle}>
          {title}
        </ThemedText>
        {tooltip ? <InfoTooltip content={tooltip} label={title} /> : null}
      </View>
      {subtitle ? (
        <ThemedText style={styles.sectionSubtitle}>{subtitle}</ThemedText>
      ) : null}
    </View>
  );
}

function PlanBadge({
  label,
  color,
  bg,
}: {
  label: string;
  color: string;
  bg: string;
}) {
  return (
    <View style={{ backgroundColor: bg, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, alignSelf: 'flex-start' }}>
      <ThemedText style={{ fontSize: 11, fontWeight: '800', letterSpacing: 0.8, color }}>
        {label}
      </ThemedText>
    </View>
  );
}

// ─── Main screen ───────────────────────────────────────────────────────────────

/** Children only for a manager (staff cannot buy a plan; the server refuses billing with 403, CHG-156). */
function ManagerOnly({ show, children }: { show: boolean; children: React.ReactNode }) {
  return show ? <>{children}</> : null;
}

/** The plans table offers an upgrade only to a manager on a plan they have not bought and are not trying. */
const upgradeOffer = (
  isMember: boolean,
  plan: { isSubscribed: boolean; isTrialing: boolean },
  open: () => void,
): (() => void) | undefined => (isMember || plan.isSubscribed || plan.isTrialing ? undefined : open);

export default function ProfileScreen() {
  const { t, langCode, setLanguage, locale } = useT();
  const colorScheme = useColorScheme() ?? 'light';
  const colors = Colors[colorScheme];
  const styles = makeStyles(colors, colorScheme);
  const router = useRouter();

  const { accountId } = useIdentity();
  // Staff cannot buy a plan or change locations (the server refuses both with 403), so they
  // are not offered (CHG-156). Unknown role: the manager view, as before.
  const isMember = useViewer(accountId)?.canManage === false;
  const { email, displayName, initials, isLoaded } = useUserInfo();
  const subscription = useSubscription();
  const signOut = useSignOut();
  const { startTourMode } = useWelcomeTour();

  const [pricingVisible, setPricingVisible] = useState(false);
  // Tabs stay mounted: a plan bought or a trial granted elsewhere, or a
  // location added on Home, shows when the user comes back (CHG-109).
  const [focusReloads, setFocusReloads] = useState(0);
  useRefreshOnFocus(() => {
    subscription.refresh();
    setFocusReloads((n) => n + 1);
  });
  const handleBillingPress = useCallback(() => setPricingVisible(true), []);

  const handleSignOut = useCallback(async () => {
    if (signOut) {
      await signOut();
    }
  }, [signOut]);

  const handleDiagnostics = useCallback(() => {
    router.push('/diagnostics');
  }, [router]);

  // Plan display config
  const planConfig = (() => {
    if (subscription.loading) return null;
    const title = TIER_META[subscription.tier].label;
    if (subscription.isTrialing) {
      return {
        badge: t('profile.subscription.trialBadge'),
        badgeColor: brand.accentText, // text on accentSurface: 4.84:1 (accentDark was 3.07:1, CHG-162)
        badgeBg: brand.accentSurface,
        title,
        desc: t('profile.subscription.trialLeft', { n: String(subscription.trialDaysLeft ?? 1) }),
      };
    }
    if (subscription.isSubscribed) {
      return {
        badge: title.toUpperCase(),
        badgeColor: brand.proDark,
        badgeBg: brand.proSurface,
        title,
        desc: subscription.endsAt
          ? t('profile.subscription.until', { date: subscription.endsAt.slice(0, 10) })
          : t('profile.subscription.paidDesc'),
      };
    }
    return {
      badge: t('profile.subscription.freeBadge'),
      badgeColor: colors.textSecondary,
      badgeBg: colors.border,
      title,
      desc: t('profile.subscription.gratisDesc'),
    };
  })();

  const usageLine = (() => {
    const { usage, limits } = subscription;
    if (!usage) return null;
    const of = (used: number, max: number | null) => (max === null ? String(used) : `${used} / ${max}`);
    return t('profile.subscription.usage', {
      people: of(usage.workers, limits.maxWorkers),
      locations: of(usage.locations, limits.maxLocations),
      runs: of(usage.autoSchedulesThisMonth, limits.maxAutoSchedulesPerMonth),
    });
  })();

  return (
    <ScrollView
      contentContainerStyle={styles.container}
      accessibilityLabel={t('nav.profile')}
    >
      <PageTitle title={t('nav.profile')} />
      {/* ── Hero identity header ───────────────────────────────────────── */}
      <ThemedView style={styles.heroCard}>
        <View style={styles.heroRow}>
          {/* Avatar circle */}
          <View style={styles.avatarCircle}>
            <ThemedText style={styles.avatarInitials}>
              {isLoaded ? initials : '…'}
            </ThemedText>
          </View>

          {/* Name + email + plan badge */}
          <View style={styles.heroInfo}>
            {displayName ? (
              <ThemedText type="defaultSemiBold" style={styles.heroName}>
                {displayName}
              </ThemedText>
            ) : AUTH_ENABLED ? (
              <ThemedText style={styles.heroName}>
                {isLoaded ? t('profile.identity.guestLabel') : t('common.loading')}
              </ThemedText>
            ) : null}

            {AUTH_ENABLED ? (
              email ? (
                <ThemedText style={styles.heroEmail}>{email}</ThemedText>
              ) : null
            ) : (
              <ThemedText style={styles.devBadge}>
                {t('profile.identity.devModeTitle')}
              </ThemedText>
            )}

            {/* Plan badge in hero */}
            {planConfig && !subscription.loading ? (
              <View style={{ marginTop: 6 }}>
                <PlanBadge
                  label={planConfig.badge}
                  color={planConfig.badgeColor}
                  bg={planConfig.badgeBg}
                />
              </View>
            ) : null}
          </View>

          {/* Identity tooltip */}
          <InfoTooltip
            content={t('profile.identity.tooltip')}
            label={t('profile.identity.sectionTitle')}
          />
        </View>

        {/* Dev-mode notice */}
        {!AUTH_ENABLED && (
          <ThemedView style={styles.devNotice}>
            <ThemedText style={styles.devNoticeText}>
              {t('profile.identity.devModeDesc')}
            </ThemedText>
            <ThemedText style={styles.devAccountId}>
              {t('profile.identity.accountIdLabel')}: {accountId}
            </ThemedText>
          </ThemedView>
        )}
      </ThemedView>

      {/* ── Subscription ──────────────────────────────────────────────── */}
      <ThemedView style={styles.card}>
        <SectionHeader
          title={t('profile.subscription.sectionTitle')}
          subtitle={t('profile.subscription.sectionSubtitle')}
          tooltip={t('profile.subscription.tooltip')}
          styles={styles}
        />

        {subscription.loading ? (
          <ThemedText style={styles.mutedText}>
            {t('profile.subscription.loadingPlan')}
          </ThemedText>
        ) : planConfig ? (
          <View style={styles.planBlock}>
            <View style={styles.planRow}>
              <PlanBadge
                label={planConfig.badge}
                color={planConfig.badgeColor}
                bg={planConfig.badgeBg}
              />
              <ThemedText type="defaultSemiBold" style={styles.planTitle}>
                {planConfig.title}
              </ThemedText>
            </View>
            <ThemedText style={styles.mutedText}>{planConfig.desc}</ThemedText>

            {usageLine ? <ThemedText style={styles.mutedText}>{usageLine}</ThemedText> : null}
            {subscription.error ? (
              <ThemedText style={styles.mutedText} accessibilityRole="alert">
                {t('profile.subscription.loadError')}
              </ThemedText>
            ) : null}

            <ManagerOnly show={!isMember}>
            <Pressable
              onPress={handleBillingPress}
              style={({ pressed }) => [styles.secondaryButton, pressed && { opacity: 0.75 }]}
              accessibilityRole="button"
              accessibilityLabel={t('profile.subscription.seePlans')}
              accessibilityHint={t('profile.subscription.seePlansHint')}
            >
              <ThemedText style={styles.secondaryButtonText}>{t('profile.subscription.seePlans')}</ThemedText>
            </Pressable>
            </ManagerOnly>
            {subscription.isPlatformAdmin ? (
              <Pressable
                onPress={() => router.push('/admin' as Href)}
                style={({ pressed }) => [styles.secondaryButton, pressed && { opacity: 0.75 }]}
                accessibilityRole="button"
                accessibilityLabel={t('profile.subscription.adminButton')}
                accessibilityHint={t('profile.subscription.adminButtonHint')}
              >
                <ThemedText style={styles.secondaryButtonText}>{t('profile.subscription.adminButton')}</ThemedText>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {/* What each plan includes. */}
        <ErrorBoundary>
          <CapabilityMatrix
            onUpgradePress={upgradeOffer(isMember, subscription, handleBillingPress)}
          />
        </ErrorBoundary>
        {pricingVisible ? <PricingModal visible onClose={() => setPricingVisible(false)} /> : null}
      </ThemedView>

      {/* ── My requests: "This is me", time off, shift swaps (CHG-111) ── */}
      <ThemedView style={styles.card}>
        <SectionHeader
          title={t('requests.me.title')}
          subtitle={t('requests.me.subtitle')}
          styles={styles}
        />
        <ErrorBoundary>
          <MyRequestsCard key={focusReloads} />
        </ErrorBoundary>
      </ThemedView>

      {/* ── Business locations ────────────────────────────────────────── */}
      <ThemedView style={styles.card}>
        <SectionHeader
          title={t('locations.sectionTitle')}
          subtitle={t('locations.sectionSubtitle')}
          styles={styles}
        />
        <ErrorBoundary>
          <LocationsManager
            accountId={accountId}
            reloadSignal={focusReloads}
            lockedLocationIds={lockedLocationIdsOf(subscription.usage)}
            planLabel={TIER_META[subscription.tier].label}
            readOnly={isMember}
          />
        </ErrorBoundary>
      </ThemedView>

      {/* ── Settings ──────────────────────────────────────────────────── */}
      <ThemedView style={styles.card}>
        <SectionHeader
          title={t('profile.settings.sectionTitle')}
          subtitle={t('profile.settings.sectionSubtitle')}
          tooltip={t('profile.settings.tooltip')}
          styles={styles}
        />

        <View style={styles.settingsRow}>
          <ThemedText style={styles.settingsLabel}>
            {t('profile.settings.languageLabel')}
          </ThemedText>
          <LanguageSelector
            currentLang={langCode}
            onSelect={setLanguage}
            locale={locale}
          />
        </View>
      </ThemedView>

      {/* ── Account actions ───────────────────────────────────────────── */}
      {/* Only with sign-in configured: in development mode there is no sign-in
          screen to go to (QA 2026-10-28). */}
      {AUTH_ENABLED ? (
        <ThemedView style={styles.card}>
          <SectionHeader
            title={t('profile.actions.sectionTitle')}
            subtitle={t('profile.actions.sectionSubtitle')}
            tooltip={t('profile.actions.tooltip')}
            styles={styles}
          />
          <Pressable
            onPress={handleSignOut}
            style={({ pressed }) => [
              styles.destructiveButton,
              pressed && { opacity: 0.75 },
            ]}
            accessibilityRole="button"
            accessibilityLabel={labelInName(t('profile.actions.signOutButton'), t('profile.actions.signOutA11y'))}
            accessibilityHint={t('profile.actions.signOutHint')}
          >
            <ThemedText style={styles.destructiveButtonText}>
              {t('profile.actions.signOutButton')}
            </ThemedText>
          </Pressable>
        </ThemedView>
      ) : null}

      {/* ── Guides & Tour ─────────────────────────────────────────────── */}
      <ThemedView style={styles.card}>
        <SectionHeader
          title={t('profile.guides.sectionTitle')}
          subtitle={t('profile.guides.sectionSubtitle')}
          tooltip={t('profile.guides.tooltip')}
          styles={styles}
        />
        {TOUR_MODES.map((mode) => ({ mode, label: t(`profile.guides.${mode}`) })).map(({ mode, label }) => (
          <Pressable
            key={mode}
            onPress={() => startTourMode(mode)}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityHint={t('profile.guides.startHint')}
            style={({ pressed }) => [styles.guideButton, pressed && { opacity: 0.75 }]}
          >
            <ThemedText style={styles.guideButtonText}>{label}</ThemedText>
          </Pressable>
        ))}
      </ThemedView>

      {/* ── About ─────────────────────────────────────────────────────── */}
      <ThemedView style={styles.card}>
        <SectionHeader
          title={t('profile.about.sectionTitle')}
          subtitle={t('profile.about.sectionSubtitle')}
          tooltip={t('profile.about.tooltip')}
          styles={styles}
        />

        <View style={styles.aboutRow}>
          <ThemedText style={styles.settingsLabel}>
            {t('profile.about.versionLabel')}
          </ThemedText>
          <ThemedText style={styles.mutedText}>{APP_VERSION}</ThemedText>
        </View>

        <LegalLinks color={colors.tintText} />

        {isDiagnosticsEnabled() && (
          <Pressable
            onPress={handleDiagnostics}
            style={({ pressed }) => [
              styles.secondaryButton,
              pressed && { opacity: 0.75 },
            ]}
            accessibilityRole="button"
            accessibilityLabel={labelInName(t('profile.about.diagnosticsButton'), t('profile.about.diagnosticsA11y'))}
            accessibilityHint={t('profile.about.diagnosticsHint')}
          >
            <ThemedText style={styles.secondaryButtonText}>
              {t('profile.about.diagnosticsButton')}
            </ThemedText>
          </Pressable>
        )}
      </ThemedView>
    </ScrollView>
  );
}

// ─── Styles ────────────────────────────────────────────────────────────────────

const makeStyles = (colors: ThemeColors, colorScheme: 'light' | 'dark') =>
  StyleSheet.create({
    container: {
      padding: 16,
      gap: 12,
      paddingBottom: 48,
    },

    // Hero card
    heroCard: {
      borderRadius: 16,
      padding: 20,
      backgroundColor: colors.surface,
      gap: 14,
      // Elevated shadow
      shadowColor: '#000',
      shadowOpacity: colorScheme === 'dark' ? 0.3 : 0.07,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 2 },
      elevation: 3,
    },
    heroRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
    },
    avatarCircle: {
      width: 56,
      height: 56,
      borderRadius: 28,
      backgroundColor: brand.primaryDark,
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
    },
    avatarInitials: {
      fontSize: 20,
      fontWeight: '700',
      color: '#FFFFFF',
      lineHeight: 28,
    },
    heroInfo: {
      flex: 1,
      gap: 2,
    },
    heroName: {
      fontSize: 17,
      fontWeight: '600',
      color: colors.text,
    },
    heroEmail: {
      fontSize: 14,
      color: colors.textSecondary, // #475569 · 6.86:1 AA
    },
    devBadge: {
      fontSize: 12,
      fontWeight: '700',
      color: brand.accentText, // #B45309: 4.84:1 on the amber surface (#D97706 was 3.07:1, CHG-162)
      letterSpacing: 0.4,
    },

    // Dev notice banner
    devNotice: {
      backgroundColor: brand.accentSurface,
      borderRadius: 10,
      padding: 12,
      borderLeftWidth: 3,
      borderLeftColor: brand.accent,
      gap: 4,
    },
    devNoticeText: {
      fontSize: 13,
      color: colors.textSecondary,
      lineHeight: 18,
    },
    devAccountId: {
      fontSize: 12,
      color: colors.textTertiary,
      fontFamily: 'monospace',
    },

    // Generic card
    card: {
      borderRadius: 14,
      padding: 18,
      backgroundColor: colors.surface,
      gap: 14,
      shadowColor: '#000',
      shadowOpacity: colorScheme === 'dark' ? 0.2 : 0.05,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 1 },
      elevation: 2,
    },

    // Section header inside card
    sectionHeader: {
      gap: 3,
    },
    sectionTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    sectionTitle: {
      fontSize: 16,
      fontWeight: '600',
      color: colors.text,
    },
    sectionSubtitle: {
      fontSize: 13,
      color: colors.textSecondary, // 6.86:1 AA
    },

    // Plan block
    planBlock: {
      gap: 10,
    },
    planRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    planTitle: {
      fontSize: 15,
      color: colors.text,
    },
    mutedText: {
      fontSize: 13,
      color: colors.textSecondary, // 6.86:1 AA
      lineHeight: 20,
    },
    pricingNote: {
      fontSize: 12,
      color: colors.textTertiary, // 4.35:1 — hint text
      textAlign: 'center',
    },

    // Upgrade button (violet gradient feel via solid color)
    upgradeButton: {
      backgroundColor: brand.pro, // #7C3AED · white text 6.67:1 AAA
      borderRadius: 10,
      paddingVertical: 14,
      paddingHorizontal: 20,
      alignItems: 'center',
      minHeight: 48,
      justifyContent: 'center',
    },
    upgradeButtonText: {
      color: '#FFFFFF',
      fontWeight: '700',
      fontSize: 15,
    },

    // Secondary (outlined) button
    secondaryButton: {
      borderWidth: 1.5,
      borderColor: colors.border,
      borderRadius: 10,
      paddingVertical: 12,
      paddingHorizontal: 16,
      alignItems: 'center',
      minHeight: 44,
      justifyContent: 'center',
    },
    secondaryButtonText: {
      color: colorScheme === 'dark' ? colors.tint : brand.primaryDeep, // #115E59 · 5.87:1 AA
      fontWeight: '600',
      fontSize: 15,
    },

    // Destructive (sign out)
    destructiveButton: {
      borderWidth: 1.5,
      borderColor: brand.error + '55',
      borderRadius: 10,
      paddingVertical: 12,
      paddingHorizontal: 16,
      alignItems: 'center',
      minHeight: 44,
      justifyContent: 'center',
      backgroundColor: brand.errorSurface,
    },
    destructiveButtonText: {
      color: colors.error, // light: #DC2626 4.64:1 · dark: #F87171 AA ✓
      fontWeight: '600',
      fontSize: 15,
    },

    // Settings row (label + control on same line)
    settingsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    settingsLabel: {
      fontSize: 14,
      color: colors.text,
      fontWeight: '500',
    },

    // Guide buttons
    guideButton: {
      borderWidth: 1.5,
      borderColor: brand.primary,
      borderRadius: 10,
      paddingVertical: 10,
      paddingHorizontal: 14,
      marginBottom: 8,
      alignItems: 'center',
    },
    guideButtonText: {
      color: colors.tintText,
      fontWeight: '600',
      fontSize: 14,
    },

    // About rows
    aboutRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
  });
