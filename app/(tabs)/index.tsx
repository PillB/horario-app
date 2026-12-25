import { useMemo } from 'react';
import { useRouter, type Href } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ErrorBoundary } from '@/components/ErrorBoundary';
import { LocationSetupCard } from '@/components/locations/LocationSetupCard';
import { PersonalizedFeed } from '@/components/PersonalizedFeed';
import { ProfileAchievements, type Achievement } from '@/components/ProfileAchievements';
import { StreakCounter } from '@/components/StreakCounter';
import { TeamInviteModal } from '@/components/TeamInviteModal';
import { Checklist } from '@/components/scheduler/Checklist';
import { SkeletonCard } from '@/components/SkeletonCard';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { useLiveRosterSummary } from '@/hooks/useLiveRosterSummary';
import { usePersonalizedFeed, type FeedItem } from '@/hooks/usePersonalizedFeed';
import { useResponsive } from '@/hooks/useResponsive';
import { useHiddenCard } from '@/hooks/useHiddenCard';
import { usePostingHabit } from '@/hooks/usePostingHabit';
import { useTeamInvite } from '@/hooks/useTeamInvite';
import { useLocations } from '@/hooks/useLocations';
import { useRefreshOnFocus } from '@/hooks/useRefreshOnFocus';
import { useStaffRequests } from '@/hooks/useStaffRequests';
import { RequestsSummaryCard } from '@/components/requests/RequestsSummaryCard';
import { useT } from '@/contexts/LocaleContext';
import { useIdentity } from '@/contexts/IdentityContext';
import { TourStep } from '@/components/TourStep';
import { Colors, brand, ThemeColors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';
import { PageTitle } from '@/components/PageTitle';
import type { SchedulerSection } from '@/hooks/useSchedulerHandlers';
import type { OnboardingStep } from '@/types/scheduler';
import { labelInName } from '@/utils/labelInName';

const schedulerHref = (section?: SchedulerSection): Href =>
  (section ? { pathname: '/scheduler', params: { section } } : '/scheduler') as Href;

/**
 * What the gaps card says when nothing is open (CHG-159): "all filled" only when
 * demand is stored for this week or next; demand stored for other dates only is not
 * a reason to call these two weeks full.
 */
export const noGapsKey = (windowTargets: number, storedTargets: number): string =>
  windowTargets > 0 ? 'home.staffingGaps.allStaffed'
    : storedTargets > 0 ? 'home.staffingGaps.noTargetsInWindow'
      : 'home.staffingGaps.noTargets';

/** Open positions (people still missing), the figure Analytics counts. */
const openPositions = (gaps: readonly { gap: number }[]): number => gaps.reduce((sum, g) => sum + g.gap, 0);

type HomeState = {
  isMember: boolean;
  rosterLoading: boolean;
  rosterError: boolean;
  setupLeft: boolean;
  needsLocation: boolean;
  habitsHidden: boolean;
};

/**
 * Which Home sections show. Staff (members) cannot set up the account or change the
 * schedule, so the setup checklist, location setup, quick actions, suggested actions,
 * habits and the "build your first shifts" button are a manager's (CHG-156). While the
 * role is unknown, `isMember` is false and the manager view shows, as before.
 */
function homeSections(s: HomeState) {
  const loaded = !s.rosterLoading && !s.rosterError;
  const manager = !s.isMember;
  const setup = manager && loaded && s.setupLeft;
  return {
    loaded,
    setup,
    managerActions: manager,
    locationSetup: manager && s.needsLocation,
    quickActions: manager && !setup,
    feed: manager && loaded,
    habits: manager && !s.habitsHidden,
  };
}

export default function HomeScreen() {
  const { t } = useT();
  const router = useRouter();
  const { accountId: ACCOUNT_ID } = useIdentity();
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const { isWideLayout } = useResponsive();
  const {
    upcomingShifts, shiftCount, publishedCount, staffingGaps, windowTargets, setup, loading: rosterLoading, error: rosterError, refresh,
  } = useLiveRosterSummary(ACCOUNT_ID);
  // First-run: ask where the business is until it has a confirmed location.
  const { locations, loaded: locationsLoaded, save: saveLocation, refresh: refreshLocations } = useLocations(ACCOUNT_ID);

  // The weekly "posted ahead" habit, from when shifts were published (CHG-106).
  const postingHabit = usePostingHabit(ACCOUNT_ID, locations);
  const habitsCard = useHiddenCard('home-habits');

  // Tabs stay mounted: coming back from the roster (where a week was just
  // published) must show it, and a location added on Profile hides the setup
  // card. The first focus is the mount, which already loads.
  // Staff requests waiting for a manager (CHG-111).
  const staffRequests = useStaffRequests({ accountId: ACCOUNT_ID });
  useRefreshOnFocus(() => {
    refresh();
    postingHabit.refresh();
    void refreshLocations();
    void staffRequests.reload();
  });
  const { inviteModalVisible, openInvite, closeInvite } = useTeamInvite();
  // Staff see no manager sections (`homeSections`, CHG-156).
  const isMember = staffRequests.viewer?.canManage === false;

  // Suggested next actions, built from what is stored: open gaps, unpublished
  // drafts, missing availability or demand. Nothing is listed that is not true.
  const draftCount = Math.max(0, shiftCount - publishedCount);
  const feedSource = useMemo<FeedItem[]>(() => {
    const items: FeedItem[] = [];
    if (staffingGaps.length > 0) {
      items.push({
        id: 'feed-gaps', category: 'roster', impactScore: 1,
        title: t('home.feed.gapsTitle', { n: String(staffingGaps.length) }),
        summary: t('home.feed.gapsSummary'),
      });
    }
    if (draftCount > 0) {
      items.push({
        id: 'feed-drafts', category: 'roster', impactScore: 0.9,
        title: t('home.feed.draftsTitle', { n: String(draftCount) }),
        summary: t('home.feed.draftsSummary'),
      });
    }
    if (setup.workers > 0) {
      items.push({
        id: 'feed-availability', category: 'availability', impactScore: 0.6,
        title: t('home.feed.availabilityTitle'),
        summary: t('home.feed.availabilitySummary'),
      });
    }
    if (setup.workers > 0 && setup.templates > 0 && setup.targets === 0) {
      items.push({
        id: 'feed-forecast', category: 'forecast', impactScore: 0.7,
        title: t('home.feed.forecastTitle'),
        summary: t('home.feed.forecastSummary'),
      });
    }
    return items;
  }, [draftCount, setup.targets, setup.templates, setup.workers, staffingGaps.length, t]);
  const { items: feedItems } = usePersonalizedFeed({ focus: 'roster', prefersShortTasks: true }, feedSource);
  const feedSection: Record<FeedItem['category'], SchedulerSection> = {
    availability: 'workers', forecast: 'forecast', roster: 'shifts', wellness: 'shifts',
  };

  const styles = makeStyles(colors, colorScheme ?? 'light');

  // Setup steps still to do, each linking to its step of the scheduler.
  const setupSteps = useMemo<OnboardingStep[]>(
    () => [
      {
        key: 'workers',
        title: t('scheduler.onboarding.addWorkers'),
        description: t('scheduler.onboarding.addWorkersDesc'),
        completed: setup.workers > 0,
        actionLabel: t('scheduler.onboarding.addWorkersAction'),
        onPress: () => router.push(schedulerHref('workers')),
      },
      {
        key: 'templates',
        title: t('scheduler.onboarding.saveTemplates'),
        description: t('scheduler.onboarding.saveTemplatesDesc'),
        completed: setup.templates > 0,
        actionLabel: t('scheduler.onboarding.saveTemplatesAction'),
        onPress: () => router.push(schedulerHref('templates')),
      },
      {
        key: 'forecast',
        title: t('scheduler.onboarding.runForecast'),
        description: t('scheduler.onboarding.runForecastDesc'),
        completed: setup.targets > 0,
        actionLabel: t('scheduler.onboarding.runForecastAction'),
        onPress: () => router.push(schedulerHref('forecast')),
      },
    ],
    [router, setup.targets, setup.templates, setup.workers, t],
  );
  const setupDone = setupSteps.filter((step) => step.completed).length;

  // Milestones from stored data only (CHG-106): setup, then the posting habit,
  // then coverage. Nothing compares people or counts hours worked.
  const habit = postingHabit.habit;
  const milestones = useMemo(() => {
    const noticeDays = String(postingHabit.goal.days);
    return [
      {
        id: 'setup', title: t('home.achievements.setupTitle'), description: t('home.achievements.setupDesc'),
        progress: setupDone, goal: setupSteps.length,
      },
      {
        id: 'first-ahead', title: t('home.achievements.firstAheadTitle', { n: noticeDays }),
        description: t('home.achievements.firstAheadDesc'),
        progress: Math.min(1, habit?.aheadWeeks ?? 0), goal: 1,
      },
      {
        id: 'four-in-a-row', title: t('home.achievements.fourInARowTitle'),
        description: t('home.achievements.fourInARowDesc', { n: noticeDays }),
        progress: Math.min(4, habit?.bestRun ?? 0), goal: 4,
      },
      {
        id: 'fully-staffed', title: t('home.achievements.fullyStaffedTitle'),
        // Only demand inside the next 7 days can be checked; no demand there is not "staffed".
        description: windowTargets > 0 ? t('home.achievements.fullyStaffedDesc') : t('home.achievements.fullyStaffedNeedsDemand'),
        progress: windowTargets > 0 && staffingGaps.length === 0 ? 1 : 0, goal: 1,
      },
    ];
  }, [habit, postingHabit.goal.days, setupDone, setupSteps.length, staffingGaps.length, t, windowTargets]);
  const show = homeSections({
    isMember, rosterLoading, rosterError: rosterError !== null, setupLeft: setupDone < setupSteps.length,
    needsLocation: locationsLoaded && locations.length === 0, habitsHidden: habitsCard.hidden,
  });
  const showSetup = show.setup;

  return (
    <>
    <PageTitle title={t('nav.home')} />
    <ScrollView contentContainerStyle={styles.page}>
      <TourStep target="home-header">
      <ThemedView style={styles.card}>
        <View style={[styles.titleContainer, isWideLayout ? styles.titleRow : styles.titleStack]}>
          <View style={[styles.heroCopy, isWideLayout && styles.heroCopyWide]}>
            <ThemedText type="subtitle" accessibilityRole="header">{t('home.weekStats.title')}</ThemedText>
            <ThemedText style={styles.mutedText}>{t('home.hero.tagline2')}</ThemedText>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={labelInName(t('home.openScheduler'), t('home.openSchedulerA11y'))}
            accessibilityHint={t('home.openSchedulerHint')}
            onPress={() => router.push(schedulerHref())}
            style={({ pressed }) => [styles.primaryButton, pressed && styles.pressed]}>
            <ThemedText style={styles.primaryButtonText}>{t('home.openScheduler')}</ThemedText>
          </Pressable>
        </View>
        {rosterLoading ? <SkeletonCard rows={1} /> : rosterError ? (
          <View style={styles.errorBox} accessibilityRole="alert">
            {/* The detail line already says what failed (a network error says so); the title
                said "network error" for every failure and repeated it (CHG-156). */}
            <ThemedText style={styles.errorText}>{t('home.loadError')}</ThemedText>
            <ThemedText style={styles.mutedText}>{rosterError}</ThemedText>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('common.tryAgain')}
              accessibilityHint={t('errors.retryHint')}
              onPress={refresh}
              style={({ pressed }) => [styles.inviteButton, pressed && styles.pressed]}>
              <ThemedText style={styles.inviteButtonText}>{t('common.tryAgain')}</ThemedText>
            </Pressable>
          </View>
        ) : (
          <View style={styles.kpiRow}>
            <View style={styles.kpiCell}>
              <ThemedText type="title" style={styles.kpiValue}>{String(shiftCount)}</ThemedText>
              <ThemedText style={styles.mutedText}>{t('home.weekStats.scheduled')}</ThemedText>
            </View>
            <View style={styles.kpiDivider} />
            <View style={styles.kpiCell}>
              <ThemedText type="title" style={[styles.kpiValue, { color: staffingGaps.length > 0 ? colors.error : colors.success }]}>
                {String(openPositions(staffingGaps))}
              </ThemedText>
              <ThemedText style={styles.mutedText}>{t('home.weekStats.gaps')}</ThemedText>
            </View>
          </View>
        )}
      </ThemedView>
      </TourStep>

      <RequestsSummaryCard
        pendingCount={staffRequests.pendingCount}
        viewer={staffRequests.viewer}
        onOpen={() => router.push(schedulerHref('workers'))}
      />

      {show.locationSetup ? (
        <ErrorBoundary>
          <LocationSetupCard onSave={saveLocation} />
        </ErrorBoundary>
      ) : null}

      {showSetup ? (
        <Checklist steps={setupSteps} progress={setupDone / setupSteps.length} />
      ) : null}

      {!rosterError ? (
      <ErrorBoundary onRetry={refresh}>
        <View style={isWideLayout ? styles.columns : styles.stack}>
        <ThemedView style={[styles.card, isWideLayout && styles.column]}>
          <ThemedText type="subtitle">{t('home.upcomingShifts.title')}</ThemedText>
          {rosterLoading ? (
            <SkeletonCard rows={3} />
          ) : upcomingShifts.length === 0 ? (
            <>
              <ThemedText style={styles.mutedText}>{t('home.upcomingShifts.empty')}</ThemedText>
              {show.managerActions ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={labelInName(t('home.upcomingShifts.buildFirst'), t('home.upcomingShifts.buildFirstA11y'))}
                accessibilityHint={t('home.quickActions.buildShiftsHint')}
                onPress={() => router.push(schedulerHref('shifts'))}
                style={styles.emptyStateCta}>
                <ThemedText style={styles.emptyStateCtaText}>{t('home.upcomingShifts.buildFirst')}</ThemedText>
              </Pressable>
              ) : null}
            </>
          ) : (
            upcomingShifts.map((shift) => (
              <View key={shift.id} style={styles.rowBetween}>
                <View style={styles.rowText}>
                  <ThemedText type="defaultSemiBold">{shift.workerName}</ThemedText>
                  <ThemedText style={styles.mutedText}>
                    {shift.templateName} • {shift.templateStart}–{shift.templateEnd}
                  </ThemedText>
                </View>
                <ThemedText style={styles.badge}>{shift.date}</ThemedText>
              </View>
            ))
          )}
        </ThemedView>

        <ThemedView style={[styles.card, isWideLayout && styles.column]}>
          <ThemedText type="subtitle">{t('home.staffingGaps.title')}</ThemedText>
          {rosterLoading ? (
            <SkeletonCard rows={2} />
          ) : staffingGaps.length === 0 ? (
            <ThemedText style={styles.mutedText}>{t(noGapsKey(windowTargets, setup.targets))}</ThemedText>
          ) : (
            staffingGaps.map((gap) => (
              <View key={`${gap.date}::${gap.role}`} style={styles.rowBetween}>
                <View style={styles.rowText}>
                  <ThemedText type="defaultSemiBold">{gap.role}</ThemedText>
                  <ThemedText style={styles.mutedText}>{gap.date}</ThemedText>
                </View>
                <View style={styles.gapPill}>
                  <ThemedText style={styles.badge}>{t('home.staffingGaps.open', { n: String(gap.gap) })}</ThemedText>
                  <ThemedText style={styles.mutedText}>{t('home.staffingGaps.requiredCount', { n: String(gap.required) })}</ThemedText>
                </View>
              </View>
            ))
          )}
        </ThemedView>
        </View>
      </ErrorBoundary>
      ) : null}

      {/* The setup checklist already links to the same places. */}
      {show.quickActions ? (
      <ThemedView style={styles.card}>
        <ThemedText type="subtitle">{t('home.quickActions.title')}</ThemedText>
        <View style={isWideLayout ? styles.columns : styles.actions}>
          {([
            ['workers', 'addAvailability'],
            ['templates', 'buildShifts'],
            ['shifts', 'publishRoster'],
          ] as const).map(([section, key]) => (
            <Pressable
              key={key}
              accessibilityRole="button"
              // No separate label: the name is the visible title and description (WCAG 2.5.3, CHG-162).
              accessibilityHint={t(`home.quickActions.${key}Hint`)}
              onPress={() => router.push(schedulerHref(section))}
              style={({ pressed }) => [styles.actionButton, isWideLayout && styles.column, pressed && styles.actionPressed]}>
              <ThemedText type="defaultSemiBold">{t(`home.quickActions.${key}`)}</ThemedText>
              <ThemedText style={styles.mutedText}>{t(`home.quickActions.${key}Desc`)}</ThemedText>
            </Pressable>
          ))}
        </View>
      </ThemedView>
      ) : null}

      {show.feed ? (
        <ThemedView style={styles.card}>
          <PersonalizedFeed
            items={feedItems}
            onSelectItem={(item) => router.push(schedulerHref(feedSection[item.category]))}
          />
        </ThemedView>
      ) : null}

      {show.habits ? (
        <HomeHabits
          postingHabit={postingHabit}
          milestones={milestones}
          showMilestones={show.loaded}
          onOpenRoster={() => router.push(schedulerHref('shifts'))}
          onHide={() => habitsCard.setHidden(true)}
          styles={styles}
        />
      ) : null}

      <HomeTeam
        loading={rosterLoading}
        error={rosterError}
        workers={setup.workers}
        onOpenTeam={() => router.push(schedulerHref('workers'))}
        onOpenCode={openInvite}
        styles={styles}
      />

      {habitsCard.hidden ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={labelInName(t('home.achievements.show'), t('home.achievements.showA11y'))}
          accessibilityHint={t('home.achievements.showHint')}
          onPress={() => habitsCard.setHidden(false)}
          style={({ pressed }) => [styles.textButton, pressed && styles.pressed]}>
          <ThemedText style={styles.inviteButtonText}>{t('home.achievements.show')}</ThemedText>
        </Pressable>
      ) : null}
    </ScrollView>
    <TeamInviteModal visible={inviteModalVisible} onClose={closeInvite} />
    </>
  );
}

type HomeStyles = ReturnType<typeof makeStyles>;

/** The title and button of the team card: an empty team is asked for people, a stored one shows its size (CHG-161). */
export const teamCardText = (people: number | null): { title: string; button: string } => {
  if (people === 0) return { title: 'home.invite.title', button: 'home.invite.addPeople' };
  if (people === null) return { title: 'home.invite.yourTeam', button: 'home.invite.openTeam' };
  return { title: people === 1 ? 'home.invite.onePerson' : 'home.invite.people', button: 'home.invite.openTeam' };
};

/** The team: how to add people, or how many there are; no number while it loads or after a failed load. */
function HomeTeam({ loading, error, workers, onOpenTeam, onOpenCode, styles }: {
  loading: boolean;
  error: string | null;
  workers: number;
  onOpenTeam: () => void;
  onOpenCode: () => void;
  styles: HomeStyles;
}) {
  const { t } = useT();
  const people = loading || error ? null : workers;
  const text = teamCardText(people);
  return (
    <ThemedView style={styles.card}>
      <ThemedText type="defaultSemiBold" testID="home-team-title">{t(text.title, { n: String(people ?? '') })}</ThemedText>
      <ThemedText style={styles.mutedText}>{t(people === 0 ? 'home.invite.desc' : 'home.invite.teamDesc')}</ThemedText>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t(text.button)}
        accessibilityHint={t('home.invite.addPeopleHint')}
        style={({ pressed }) => [styles.inviteButton, pressed && styles.pressed]}
        onPress={onOpenTeam}
        testID="home-add-people"
      >
        <ThemedText style={styles.inviteButtonText}>{t(text.button)}</ThemedText>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('home.invite.cta')}
        accessibilityHint={t('home.invite.ctaHint')}
        style={({ pressed }) => [styles.textButton, pressed && styles.pressed]}
        onPress={onOpenCode}
        testID="home-team-code"
      >
        <ThemedText style={styles.inviteButtonText}>{t('home.invite.cta')}</ThemedText>
      </Pressable>
    </ThemedView>
  );
}

/** The posting habit and milestones, with the button that hides them (CHG-106). */
function HomeHabits({ postingHabit, milestones, showMilestones, onOpenRoster, onHide, styles }: {
  postingHabit: ReturnType<typeof usePostingHabit>;
  milestones: Achievement[];
  showMilestones: boolean;
  onOpenRoster: () => void;
  onHide: () => void;
  styles: HomeStyles;
}) {
  const { t } = useT();
  return (
    <>
      <TourStep target="streak-counter">
        <ThemedView style={styles.card}>
          <StreakCounter
            habit={postingHabit.habit}
            goal={postingHabit.goal}
            loading={postingHabit.loading}
            error={postingHabit.error}
            onRetry={postingHabit.refresh}
            onOpenRoster={onOpenRoster}
          />
        </ThemedView>
      </TourStep>
      {showMilestones ? (
        <ThemedView style={styles.card}>
          <ProfileAchievements items={milestones} />
        </ThemedView>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={labelInName(t('home.achievements.hide'), t('home.achievements.hideA11y'))}
        accessibilityHint={t('home.achievements.hideHint')}
        onPress={onHide}
        style={({ pressed }) => [styles.textButton, pressed && styles.pressed]}>
        <ThemedText style={styles.inviteButtonText}>{t('home.achievements.hide')}</ThemedText>
      </Pressable>
    </>
  );
}

const makeStyles = (colors: ThemeColors, scheme: 'light' | 'dark') =>
  StyleSheet.create({
    page: {
      padding: 16,
      gap: 16,
      width: '100%',
      maxWidth: 1100,
      alignSelf: 'center',
    },
    pressed: {
      opacity: 0.75,
    },
    textButton: {
      alignSelf: 'flex-start',
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: 4,
    },
    actionPressed: {
      backgroundColor: colors.background,
    },
    columns: {
      flexDirection: 'row',
      gap: 16,
      alignItems: 'stretch',
    },
    stack: {
      gap: 16,
    },
    column: {
      flex: 1,
    },
    rowText: {
      flexShrink: 1,
    },
    errorBox: {
      gap: 8,
      alignItems: 'flex-start',
    },
    errorText: {
      color: colors.error,
      fontWeight: '600',
    },
    titleContainer: {
      gap: 12,
      alignItems: 'center',
    },
    titleRow: {
      flexDirection: 'row',
    },
    titleStack: {
      flexDirection: 'column',
      alignItems: 'flex-start',
    },
    heroCopy: {
      gap: 8,
      width: '100%',
    },
    heroCopyWide: {
      flex: 1,
    },
    mutedText: {
      // Uses theme-aware textSecondary: Slate 600 (6.86:1) light / Slate 400 (5.27:1) dark — both ✓ AA
      color: colors.textSecondary,
    },
    card: {
      gap: 12,
      padding: 16,
      borderRadius: 12,
      // Uses theme surface token: #FFFFFF (light) / #1E293B (dark) — visually distinct from page background
      backgroundColor: colors.surface,
    },
    rowBetween: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: 10,
      // Minimum touch target height per WCAG 2.5.5
      minHeight: 44,
    },
    badge: {
      fontWeight: '700',
    },
    gapPill: {
      alignItems: 'flex-end',
      gap: 4,
    },
    actions: {
      gap: 10,
    },
    actionButton: {
      padding: 12,
      borderRadius: 10,
      borderWidth: 1,
      // Uses theme-aware border and surface tokens — adapt correctly in dark mode
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    primaryButton: {
      // brand.primaryDark (#0F766E): white text gives 9.30:1 ✅ AAA; aligns with teal brand palette
      backgroundColor: brand.primaryDark,
      paddingVertical: 10,
      paddingHorizontal: 16,
      borderRadius: 10,
    },
    primaryButtonText: {
      color: '#FFFFFF',
      fontWeight: '700',
    },
    emptyStateCta: {
      marginTop: 6,
      alignSelf: 'flex-start',
    },
    emptyStateCtaText: {
      // brand.primaryDeep (#115E59): 5.87:1 ✅ AA on white surface; scheme tint (#2DD4BF) in dark mode: 8.95:1 ✅ AAA
      color: scheme === 'dark' ? colors.tint : brand.primaryDeep,
      fontWeight: '600',
      // Increased to 16px for mobile readability; ensures AA at corrected colour
      fontSize: 16,
    },
    kpiRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 0,
    },
    kpiCell: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 8,
    },
    kpiValue: {
      fontSize: 28,
      lineHeight: 36,
      fontWeight: '700',
    },
    kpiDivider: {
      width: 1,
      height: 48,
      backgroundColor: colors.border,
    },
    inviteButton: {
      borderWidth: 1.5,
      borderColor: brand.primary,
      borderRadius: 10,
      paddingVertical: 10,
      paddingHorizontal: 16,
      alignSelf: 'flex-start',
    },
    inviteButtonText: {
      color: colors.tintText, // light #0F766E 5.47:1 on white ✓ AA (#0D9488 was 3.74:1)
      fontWeight: '600',
      fontSize: 14,
    },
  });