/**
 * MyRequestsCard (CHG-111) — what a person on the team can do for themselves,
 * on Profile:
 *   1. not linked yet: pick their own name ("This is me"); a manager confirms;
 *   2. linked: ask for time off, offer one of their upcoming shifts (to one
 *      coworker with the same role, or to anyone with it), take a shift
 *      offered to them, and see where each request stands.
 * The server decides every step (utils/staffRequests.ts mirrors its rules to
 * show only the buttons that can work).
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { InputField } from '@/components/scheduler/InputField';
import { TextActionButton } from '@/components/scheduler/TextActionButton';
import { Colors } from '@/constants/Colors';
import { useIdentity } from '@/contexts/IdentityContext';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';
import { useStaffRequests, type StaffRequestsState } from '@/hooks/useStaffRequests';
import { fetchRoster, fetchShiftTemplates, fetchWorkers, type DbRosterShift } from '@/services/rosterService';
import { todayKey } from '@/utils/dateKeys';
import { swapEvents, validateTimeOffRequestInput, type ShiftSwapRequest, type Viewer } from '@/utils/staffRequests';

import { Buttons, ErrorText, makeLookup, Muted, RequestRow, type Lookup, type Person, type TemplateInfo } from './shared';

type T = ReturnType<typeof useT>['t'];

export type TeamData = { workers: Person[]; templates: TemplateInfo[]; shifts: DbRosterShift[] };

/** The team, templates and roster from today on, for names and "my shifts". */
function useTeamData(reloadKey: number): { data: TeamData | null; error: string | null } {
  const [data, setData] = useState<TeamData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([fetchWorkers(), fetchShiftTemplates(), fetchRoster({ fromDate: todayKey() })]).then(([w, tpl, r]) => {
      if (!live) return;
      if (!w.ok || !tpl.ok || !r.ok) {
        setError((!w.ok && w.error) || (!tpl.ok && tpl.error) || (!r.ok && r.error) || '');
        return;
      }
      setError(null);
      setData({ workers: w.data, templates: tpl.data, shifts: r.data });
    });
    return () => {
      live = false;
    };
  }, [reloadKey]);
  return { data, error };
}

export function MyRequestsCard() {
  const [reloadKey, setReloadKey] = useState(0);
  // A swap approval moves a shift: reload the roster with the requests.
  const { accountId } = useIdentity();
  const state = useStaffRequests({ accountId, onScheduleChanged: () => setReloadKey((k) => k + 1) });
  const team = useTeamData(reloadKey);
  return <MyRequestsView state={state} team={team.data} teamError={team.error} />;
}

type ViewProps = { state: StaffRequestsState; team: TeamData | null; teamError: string | null };

export function MyRequestsView({ state, team, teamError }: ViewProps) {
  const { t } = useT();
  const viewer = state.viewer;
  const loadError = state.loadError ?? teamError;
  if (loadError) {
    return (
      <View style={styles.box}>
        <ErrorText>{t('requests.loadError', { error: loadError })}</ErrorText>
        <TextActionButton label={t('requests.retry')} onPress={() => void state.reload()} accessibilityLabel={t('requests.retry')} accessibilityHint={t('requests.retryHint')} />
      </View>
    );
  }
  if (!viewer || !team) return <Muted>{t('common.loading')}</Muted>;
  const lookup = makeLookup(team.workers, team.templates);
  return (
    <View style={styles.box} testID="my-requests">
      {state.actionError ? <ErrorText>{state.actionError}</ErrorText> : null}
      <LinkSection state={state} viewer={viewer} team={team} lookup={lookup} t={t} />
      {viewer.worker && !viewer.worker.archived ? <LinkedSections state={state} viewer={viewer} team={team} lookup={lookup} t={t} /> : null}
    </View>
  );
}

type SectionProps = { state: StaffRequestsState; viewer: Viewer; team: TeamData; lookup: Lookup; t: T };

function LinkSection({ state, viewer, team, lookup, t }: SectionProps) {
  if (viewer.worker) {
    return viewer.worker.archived ? (
      <Muted>{t('requests.me.former')}</Muted>
    ) : (
      <ThemedText>{t('requests.me.youAre', { name: viewer.worker.name, role: viewer.worker.role })}</ThemedText>
    );
  }
  if (viewer.claim) {
    const claim = viewer.claim;
    return (
      <View style={styles.box}>
        <ThemedText>{t('requests.me.waiting', { name: lookup.personName(claim.workerId) })}</ThemedText>
        <TextActionButton
          label={t('requests.me.cancel')}
          onPress={() => void state.cancelClaim(claim.id)}
          accessibilityLabel={t('requests.me.cancelA11y')}
          accessibilityHint={t('requests.me.cancelHint')}
          testID="claim-cancel"
        />
      </View>
    );
  }
  return <ClaimPicker state={state} people={team.workers.filter((w) => !w.archivedAt)} t={t} />;
}

function ClaimPicker({ state, people, t }: { state: StaffRequestsState; people: Person[]; t: T }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const colors = Colors[useColorScheme() ?? 'light'];
  if (people.length === 0) return <Muted>{t('requests.me.noTeam')}</Muted>;
  const name = people.find((p) => p.id === chosen)?.name ?? '';
  return (
    <View style={styles.box}>
      <ThemedText type="defaultSemiBold">{t('requests.me.pick')}</ThemedText>
      <Muted>{t('requests.me.pickHint')}</Muted>
      <View accessibilityRole="radiogroup" accessibilityLabel={t('requests.me.pickGroup')} style={styles.chips}>
        {people.map((p) => {
          const selected = p.id === chosen;
          return (
            <Pressable
              key={p.id}
              onPress={() => setChosen(p.id)}
              accessibilityRole="radio"
              aria-checked={selected}
              accessibilityState={{ checked: selected }}
              accessibilityLabel={`${p.name}, ${p.role}`}
              accessibilityHint={t('requests.me.pickItemHint')}
              style={[styles.chip, { borderColor: selected ? colors.tint : colors.border }]}
              testID={`claim-pick-${p.id}`}
            >
              <ThemedText>{p.name}</ThemedText>
              <Muted>{p.role}</Muted>
            </Pressable>
          );
        })}
      </View>
      <TextActionButton
        label={t('requests.me.send')}
        onPress={() => (chosen ? void state.claimMe(chosen) : undefined)}
        // Starts with the visible text (WCAG 2.5.3 Label in Name, CHG-163).
        accessibilityLabel={`${t('requests.me.send')}: ${chosen ? name : t('requests.me.pickFirst')}`}
        accessibilityHint={t('requests.me.sendHint')}
        testID="claim-send"
      />
    </View>
  );
}

function LinkedSections(props: SectionProps) {
  return (
    <>
      <TimeOffForm {...props} />
      <MyTimeOffList {...props} />
      <MyShifts {...props} />
      <OffersForMe {...props} />
    </>
  );
}

function TimeOffForm({ state, t }: SectionProps) {
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const send = async () => {
    const last = end.trim() || start.trim();
    // The id is checked by the hook; any UUID passes this check of the dates.
    const check = validateTimeOffRequestInput({ id: '00000000-0000-4000-8000-000000000000', startDate: start.trim(), endDate: last, reason });
    if (!check.ok) {
      setMessage(t('requests.me.badDates'));
      return;
    }
    const result = await state.askTimeOff(check.value.startDate, check.value.endDate, check.value.reason);
    if (result.success) {
      setStart('');
      setEnd('');
      setReason('');
      setMessage(t('requests.me.sent'));
    } else setMessage(null);
  };
  return (
    <View style={styles.box}>
      <ThemedText type="defaultSemiBold">{t('requests.me.timeOffTitle')}</ThemedText>
      <InputField label={t('requests.me.start')} value={start} onChangeText={setStart} placeholder="2027-01-31" accessibilityLabel={t('requests.me.start')} accessibilityHint={t('requests.me.dateHint')} testID="time-off-start" />
      <InputField label={t('requests.me.end')} value={end} onChangeText={setEnd} placeholder="2027-02-02" accessibilityLabel={t('requests.me.end')} accessibilityHint={t('requests.me.endHint')} testID="time-off-end" />
      <InputField label={t('requests.me.reason')} value={reason} onChangeText={setReason} accessibilityLabel={t('requests.me.reason')} accessibilityHint={t('requests.me.reasonHint')} testID="time-off-reason" />
      {message ? <Muted>{message}</Muted> : null}
      <TextActionButton label={t('requests.me.sendTimeOff')} onPress={() => void send()} accessibilityLabel={t('requests.me.sendTimeOff')} accessibilityHint={t('requests.me.sendTimeOffHint')} testID="time-off-send" />
    </View>
  );
}

function MyTimeOffList({ state, viewer, t }: SectionProps) {
  const mine = state.timeOff.filter((r) => r.requestedBy === viewer.userId);
  if (mine.length === 0) return null;
  return (
    <View>
      <ThemedText type="defaultSemiBold">{t('requests.me.myTimeOff')}</ThemedText>
      {mine.map((r) => (
        <RequestRow key={r.id} testID={`my-time-off-${r.id}`}>
          <ThemedText>
            {r.startDate === r.endDate ? r.startDate : `${r.startDate} – ${r.endDate}`} · {t(`requests.status.${r.status}`)}
          </ThemedText>
          {r.managerNote ? <Muted>{t('requests.me.managerNote', { note: r.managerNote })}</Muted> : null}
          {r.status === 'pending' ? (
            <TextActionButton label={t('requests.me.cancel')} onPress={() => void state.cancelTimeOff(r.id)} accessibilityLabel={t('requests.me.cancelA11y')} accessibilityHint={t('requests.me.cancelHint')} testID={`my-time-off-cancel-${r.id}`} />
          ) : null}
        </RequestRow>
      ))}
    </View>
  );
}

const statusText = (s: ShiftSwapRequest, t: T): string =>
  s.status === 'expired' && s.expiredReason ? t(`requests.expired.${s.expiredReason}`) : t(`requests.status.${s.status}`);

function MyShifts({ state, viewer, team, lookup, t }: SectionProps) {
  const me = viewer.worker;
  // By date, then start time: two shifts on one day were in stored order, the evening first (CHG-156).
  const mine = useMemo(() => {
    const start = (s: DbRosterShift) => lookup.template(s.templateId)?.startTime ?? '';
    return team.shifts
      // Published only: a draft can still change, so it is not theirs to plan around or offer (CHG-164).
      .filter((s) => s.workerId === me?.id && s.status === 'Published')
      .sort((a, b) => a.date.localeCompare(b.date) || start(a).localeCompare(start(b)));
  }, [team.shifts, me?.id, lookup]);
  if (!me) return null;
  return (
    <View>
      <ThemedText type="defaultSemiBold">{t('requests.me.shiftsTitle')}</ThemedText>
      {mine.length === 0 ? <Muted>{t('requests.me.noShifts')}</Muted> : null}
      {mine.map((shift) => {
        const offer = state.swaps.find((s) => s.rosterId === shift.id && s.requestedBy === viewer.userId && (s.status === 'offered' || s.status === 'accepted'));
        return <MyShiftRow key={shift.id} shift={shift} offer={offer} state={state} viewer={viewer} team={team} lookup={lookup} t={t} />;
      })}
    </View>
  );
}

type ShiftRowProps = SectionProps & { shift: DbRosterShift; offer: ShiftSwapRequest | undefined };

function MyShiftRow({ shift, offer, state, viewer, team, lookup, t }: ShiftRowProps) {
  const [open, setOpen] = useState(false);
  const template = lookup.template(shift.templateId);
  const line = t('requests.me.shiftLine', { shift: template?.name ?? '?', date: shift.date, start: template?.startTime ?? '', end: template?.endTime ?? '' });
  return (
    <RequestRow testID={`my-shift-${shift.id}`}>
      <ThemedText>{line}</ThemedText>
      {offer ? (
        <>
          <Muted>{t('requests.me.offerStatus', { status: statusText(offer, t) })}</Muted>
          <TextActionButton label={t('requests.me.cancel')} onPress={() => void state.cancelSwap(offer.id)} accessibilityLabel={t('requests.me.cancelOfferA11y', { date: shift.date })} accessibilityHint={t('requests.me.cancelHint')} testID={`my-offer-cancel-${offer.id}`} />
        </>
      ) : open ? (
        <OfferForm shift={shift} role={template?.role ?? null} viewer={viewer} team={team} state={state} t={t} onDone={() => setOpen(false)} />
      ) : (
        <TextActionButton label={t('requests.me.offer')} onPress={() => setOpen(true)} accessibilityLabel={t('requests.me.offerA11y', { date: shift.date })} accessibilityHint={t('requests.me.offerHint')} testID={`my-shift-offer-${shift.id}`} />
      )}
    </RequestRow>
  );
}

type OfferFormProps = { shift: DbRosterShift; role: string | null; viewer: Viewer; team: TeamData; state: StaffRequestsState; t: T; onDone: () => void };

function OfferForm({ shift, role, viewer, team, state, t, onDone }: OfferFormProps) {
  const colors = Colors[useColorScheme() ?? 'light'];
  const [target, setTarget] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const coworkers = team.workers.filter((w) => !w.archivedAt && w.id !== viewer.worker?.id && w.role === role);
  const options = [{ id: null as string | null, label: t('requests.me.anyone') }, ...coworkers.map((w) => ({ id: w.id as string | null, label: w.name }))];
  const send = async () => {
    const result = await state.offerShift(shift.id, target, note);
    if (result.success) onDone();
  };
  return (
    <View style={styles.box}>
      <View accessibilityRole="radiogroup" accessibilityLabel={t('requests.me.offerTo')} style={styles.chips}>
        {options.map((o) => {
          const selected = o.id === target;
          return (
            <Pressable
              key={o.id ?? 'anyone'}
              onPress={() => setTarget(o.id)}
              accessibilityRole="radio"
              aria-checked={selected}
              accessibilityState={{ checked: selected }}
              accessibilityLabel={o.label}
              accessibilityHint={t('requests.me.offerToHint')}
              style={[styles.chip, { borderColor: selected ? colors.tint : colors.border }]}
              testID={`offer-to-${o.id ?? 'anyone'}`}
            >
              <ThemedText>{o.label}</ThemedText>
            </Pressable>
          );
        })}
      </View>
      <InputField label={t('requests.noteLabel')} value={note} onChangeText={setNote} accessibilityLabel={t('requests.noteLabel')} accessibilityHint={t('requests.me.offerNoteHint')} testID={`offer-note-${shift.id}`} />
      <Buttons>
        <TextActionButton label={t('requests.me.sendOffer')} onPress={() => void send()} accessibilityLabel={t('requests.me.sendOffer')} accessibilityHint={t('requests.me.sendOfferHint')} testID={`offer-send-${shift.id}`} />
        <TextActionButton label={t('common.cancel')} onPress={onDone} accessibilityLabel={t('common.cancel')} accessibilityHint={t('requests.me.closeOfferHint')} />
      </Buttons>
    </View>
  );
}

function OffersForMe({ state, viewer, lookup, t }: SectionProps) {
  const forMe = state.swaps
    .map((s) => ({ swap: s, events: swapEvents(s, viewer, lookup.template(s.shiftTemplateId)?.role ?? null) }))
    .filter((x) => x.events.includes('accept'));
  const taken = state.swaps.filter((s) => s.takerWorkerId === viewer.worker?.id && s.requestedBy !== viewer.userId);
  return (
    <View>
      <ThemedText type="defaultSemiBold">{t('requests.me.forMeTitle')}</ThemedText>
      {forMe.length === 0 ? <Muted>{t('requests.me.forMeNone')}</Muted> : null}
      {forMe.map(({ swap: s, events }) => {
        const template = lookup.template(s.shiftTemplateId);
        const from = lookup.personName(s.fromWorkerId);
        return (
          <RequestRow key={s.id} testID={`offer-for-me-${s.id}`}>
            <ThemedText>{t('requests.me.offeredBy', { from, shift: template?.name ?? '?', date: s.shiftDate, start: template?.startTime ?? '', end: template?.endTime ?? '' })}</ThemedText>
            {s.note ? <Muted>{t('requests.swaps.note', { note: s.note })}</Muted> : null}
            <Buttons>
              <TextActionButton label={t('requests.me.take')} onPress={() => void state.respond(s.id, true)} accessibilityLabel={t('requests.me.takeA11y', { date: s.shiftDate })} accessibilityHint={t('requests.me.takeHint')} testID={`offer-take-${s.id}`} />
              {events.includes('refuse') ? (
                <TextActionButton label={t('requests.me.sayNo')} onPress={() => void state.respond(s.id, false)} accessibilityLabel={t('requests.me.sayNoA11y', { date: s.shiftDate })} accessibilityHint={t('requests.me.sayNoHint', { from })} testID={`offer-refuse-${s.id}`} />
              ) : null}
            </Buttons>
          </RequestRow>
        );
      })}
      {taken.map((s) => (
        <Muted key={s.id}>{t('requests.me.takenLine', { date: s.shiftDate, status: statusText(s, t) })}</Muted>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, minHeight: 44, justifyContent: 'center' },
});
