/**
 * StaffRequestsPanel (CHG-111) — the manager's inbox on the scheduler's team
 * step: "This is me" claims to confirm, time-off requests to approve or
 * decline, and shift swaps a coworker accepted. Renders nothing for a member
 * (their requests are on Profile, MyRequestsCard).
 *
 * Approving time off over the person's shifts asks first: the server answers
 * "needs_choice" with the shifts, and the manager chooses keep or remove for
 * exactly those shifts.
 */
import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { InputField } from '@/components/scheduler/InputField';
import { TextActionButton } from '@/components/scheduler/TextActionButton';
import { useT } from '@/contexts/LocaleContext';
import { useStaffRequests, type StaffRequestsState } from '@/hooks/useStaffRequests';
import type { ConflictingShift } from '@/services/staffRequestService';
import type { ShiftSwapRequest, TimeOffRequest, WorkerClaim } from '@/utils/staffRequests';

import { Buttons, ErrorText, makeLookup, Muted, RequestRow, type Lookup, type Person, type TemplateInfo } from './shared';

type T = ReturnType<typeof useT>['t'];

type Props = {
  workers: readonly Person[];
  templates: readonly TemplateInfo[];
  /** Called after an approval changed the roster or days off. */
  onScheduleChanged?: () => void;
};

export function StaffRequestsPanel({ workers, templates, onScheduleChanged }: Props) {
  const state = useStaffRequests({ onScheduleChanged });
  return <StaffRequestsView state={state} workers={workers} templates={templates} />;
}

type SchedulerTemplate = { id: string; name: string; role: string; start: string; end: string };

/** The panel as the scheduler's team step holds its data: former staff named too, templates as the scheduler keeps them. */
export function SchedulerRequests(props: {
  workers: readonly Person[];
  formerWorkers: readonly Person[] | undefined;
  shiftTemplates: readonly SchedulerTemplate[];
  onScheduleChanged: () => void;
}) {
  const people = [...props.workers, ...(props.formerWorkers ?? [])];
  const templates = props.shiftTemplates.map((tpl) => ({ id: tpl.id, name: tpl.name, role: tpl.role, startTime: tpl.start, endTime: tpl.end }));
  return <StaffRequestsPanel workers={people} templates={templates} onScheduleChanged={props.onScheduleChanged} />;
}

type ViewProps = { state: StaffRequestsState; workers: readonly Person[]; templates: readonly TemplateInfo[] };

/** The inbox itself, given the hook's state (tests pass their own). */
export function StaffRequestsView({ state, workers, templates }: ViewProps) {
  const { t } = useT();
  if (!state.viewer?.canManage) {
    return state.loadError ? <LoadError state={state} t={t} /> : null;
  }
  const lookup = makeLookup(workers, templates);
  const claims = state.claims.filter((c) => c.status === 'pending' || c.status === 'confirmed');
  const timeOff = state.timeOff.filter((r) => r.status === 'pending');
  const swaps = state.swaps.filter((s) => s.status === 'offered' || s.status === 'accepted');
  const empty = claims.length + timeOff.length + swaps.length === 0;
  return (
    <View style={styles.box} testID="staff-requests">
      <ThemedText type="defaultSemiBold" accessibilityRole="header">
        {t('requests.title')} · {t('requests.count', { n: String(state.pendingCount) })}
      </ThemedText>
      {state.loadError ? <LoadError state={state} t={t} /> : null}
      {state.actionError ? <ErrorText>{state.actionError}</ErrorText> : null}
      {state.truncated ? <Muted>{t('requests.truncated')}</Muted> : null}
      {empty ? <Muted>{t('requests.none')}</Muted> : null}
      {claims.length ? <ClaimList claims={claims} state={state} lookup={lookup} t={t} /> : null}
      {timeOff.length ? <TimeOffList requests={timeOff} state={state} lookup={lookup} t={t} /> : null}
      {swaps.length ? <SwapList swaps={swaps} state={state} lookup={lookup} t={t} /> : null}
    </View>
  );
}

function LoadError({ state, t }: { state: StaffRequestsState; t: T }) {
  return (
    <View style={styles.inline}>
      <ErrorText>{t('requests.loadError', { error: state.loadError ?? '' })}</ErrorText>
      <TextActionButton
        label={t('requests.retry')}
        onPress={() => void state.reload()}
        accessibilityLabel={t('requests.retry')}
        accessibilityHint={t('requests.retryHint')}
      />
    </View>
  );
}

type ListProps<R> = { state: StaffRequestsState; lookup: Lookup; t: T } & R;

function ClaimList({ claims, state, lookup, t }: ListProps<{ claims: WorkerClaim[] }>) {
  return (
    <View>
      <ThemedText type="defaultSemiBold">{t('requests.claims.title')}</ThemedText>
      {claims.map((c) => {
        const name = lookup.personName(c.workerId);
        return (
          <RequestRow key={c.id} testID={`claim-${c.id}`}>
            {c.status === 'pending' ? (
              <>
                <ThemedText>{t('requests.claims.says', { name })}</ThemedText>
                <Buttons>
                  <TextActionButton
                    label={t('requests.claims.confirm')}
                    onPress={() => void state.decideClaim(c.id, true)}
                    accessibilityLabel={t('requests.claims.confirmA11y', { name })}
                    accessibilityHint={t('requests.claims.confirmHint', { name })}
                    testID={`claim-confirm-${c.id}`}
                  />
                  <TextActionButton
                    label={t('requests.claims.reject')}
                    onPress={() => void state.decideClaim(c.id, false)}
                    accessibilityLabel={t('requests.claims.rejectA11y', { name })}
                    accessibilityHint={t('requests.claims.rejectHint')}
                    testID={`claim-reject-${c.id}`}
                  />
                </Buttons>
              </>
            ) : (
              <>
                <ThemedText>{t('requests.claims.linked', { name })}</ThemedText>
                <TextActionButton
                  label={t('requests.claims.unlink')}
                  onPress={() => void state.unlink(c.workerId)}
                  accessibilityLabel={t('requests.claims.unlinkA11y', { name })}
                  accessibilityHint={t('requests.claims.unlinkHint')}
                  testID={`claim-unlink-${c.id}`}
                />
              </>
            )}
          </RequestRow>
        );
      })}
    </View>
  );
}

function TimeOffList({ requests, state, lookup, t }: ListProps<{ requests: TimeOffRequest[] }>) {
  return (
    <View>
      <ThemedText type="defaultSemiBold">{t('requests.timeOff.title')}</ThemedText>
      {requests.map((r) => (
        <TimeOffRow key={r.id} request={r} state={state} lookup={lookup} t={t} />
      ))}
    </View>
  );
}

function TimeOffRow({ request: r, state, lookup, t }: ListProps<{ request: TimeOffRequest }>) {
  const [note, setNote] = useState('');
  const [conflicts, setConflicts] = useState<ConflictingShift[] | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const name = lookup.personName(r.workerId);

  const decide = async (approve: boolean, choice?: { action: 'keep' | 'remove'; shiftIds: string[] }) => {
    const result = await state.decideTimeOff(r.id, approve, note, choice);
    if (!result.success) return;
    if (result.outcome === 'needs_choice') {
      setConflicts(result.shifts ?? []);
      return;
    }
    setConflicts(null);
    setDone(
      result.outcome === 'approved'
        ? t('requests.timeOff.approved', { n: String(result.daysOff), removed: String(result.removedShifts) })
        : t('requests.timeOff.declined'),
    );
  };

  return (
    <RequestRow testID={`time-off-request-${r.id}`}>
      <ThemedText>
        {r.startDate === r.endDate
          ? t('requests.timeOff.oneDay', { name, start: r.startDate })
          : t('requests.timeOff.range', { name, start: r.startDate, end: r.endDate })}
      </ThemedText>
      {r.reason ? <Muted>{t('requests.timeOff.reason', { reason: r.reason })}</Muted> : null}
      {done ? <Muted>{done}</Muted> : null}
      <InputField
        label={t('requests.noteLabel')}
        value={note}
        placeholder={t('requests.notePlaceholder')}
        onChangeText={setNote}
        accessibilityLabel={t('requests.noteLabel')}
        accessibilityHint={t('requests.noteHint')}
        testID={`time-off-note-${r.id}`}
      />
      {conflicts ? (
        <ShiftChoice name={name} conflicts={conflicts} lookup={lookup} t={t} onChoose={(action) => void decide(true, { action, shiftIds: conflicts.map((s) => s.id) })} requestId={r.id} />
      ) : (
        <Buttons>
          <TextActionButton
            label={t('requests.timeOff.approve')}
            onPress={() => void decide(true)}
            accessibilityLabel={t('requests.timeOff.approveA11y', { name })}
            accessibilityHint={t('requests.timeOff.approveHint')}
            testID={`time-off-approve-${r.id}`}
          />
          <TextActionButton
            label={t('requests.timeOff.decline')}
            onPress={() => void decide(false)}
            accessibilityLabel={t('requests.timeOff.declineA11y', { name })}
            accessibilityHint={t('requests.timeOff.declineHint')}
            testID={`time-off-decline-${r.id}`}
          />
        </Buttons>
      )}
    </RequestRow>
  );
}

type ChoiceProps = {
  name: string;
  conflicts: ConflictingShift[];
  lookup: Lookup;
  t: T;
  requestId: string;
  onChoose: (action: 'keep' | 'remove') => void;
};

function ShiftChoice({ name, conflicts, lookup, t, requestId, onChoose }: ChoiceProps) {
  const dates = conflicts.map((s) => `${s.date} ${lookup.template(s.templateId)?.name ?? ''}`.trim()).join(', ');
  return (
    <View style={styles.choice}>
      <ThemedText accessibilityRole="alert">{t('requests.timeOff.hasShifts', { name, n: String(conflicts.length), dates })}</ThemedText>
      <Buttons>
        <TextActionButton
          label={t('requests.timeOff.keep')}
          onPress={() => onChoose('keep')}
          accessibilityLabel={t('requests.timeOff.keep')}
          accessibilityHint={t('requests.timeOff.keepHint')}
          testID={`time-off-keep-${requestId}`}
        />
        <TextActionButton
          label={t('requests.timeOff.remove')}
          onPress={() => onChoose('remove')}
          accessibilityLabel={t('requests.timeOff.remove')}
          accessibilityHint={t('requests.timeOff.removeHint')}
          testID={`time-off-remove-${requestId}`}
        />
      </Buttons>
    </View>
  );
}

function SwapList({ swaps, state, lookup, t }: ListProps<{ swaps: ShiftSwapRequest[] }>) {
  return (
    <View>
      <ThemedText type="defaultSemiBold">{t('requests.swaps.title')}</ThemedText>
      {swaps.map((s) => (
        <SwapRow key={s.id} swap={s} state={state} lookup={lookup} t={t} />
      ))}
    </View>
  );
}

function SwapRow({ swap: s, state, lookup, t }: ListProps<{ swap: ShiftSwapRequest }>) {
  const [note, setNote] = useState('');
  const template = lookup.template(s.shiftTemplateId);
  const shift = template ? `${template.name} ${template.startTime}–${template.endTime}` : '?';
  const from = lookup.personName(s.fromWorkerId);
  const taker = lookup.personName(s.takerWorkerId);
  const to = s.targetWorkerId ? lookup.personName(s.targetWorkerId) : t('requests.swaps.anyone', { role: template?.role ?? '?' });
  return (
    <RequestRow testID={`swap-${s.id}`}>
      <ThemedText>
        {s.status === 'accepted'
          ? t('requests.swaps.accepted', { from, shift, date: s.shiftDate, taker })
          : t('requests.swaps.offered', { from, shift, date: s.shiftDate, to })}
      </ThemedText>
      {s.note ? <Muted>{t('requests.swaps.note', { note: s.note })}</Muted> : null}
      <InputField
        label={t('requests.noteLabel')}
        value={note}
        placeholder={t('requests.notePlaceholder')}
        onChangeText={setNote}
        accessibilityLabel={t('requests.noteLabel')}
        accessibilityHint={t('requests.noteHint')}
        testID={`swap-note-${s.id}`}
      />
      <Buttons>
        {s.status === 'accepted' ? (
          <TextActionButton
            label={t('requests.swaps.approve')}
            onPress={() => void state.decideSwap(s.id, true, note)}
            accessibilityLabel={t('requests.swaps.approveA11y', { date: s.shiftDate, taker })}
            accessibilityHint={t('requests.swaps.approveHint', { taker })}
            testID={`swap-approve-${s.id}`}
          />
        ) : null}
        <TextActionButton
          label={t('requests.swaps.decline')}
          onPress={() => void state.decideSwap(s.id, false, note)}
          accessibilityLabel={t('requests.swaps.declineA11y', { date: s.shiftDate })}
          accessibilityHint={t('requests.swaps.declineHint', { from })}
          testID={`swap-decline-${s.id}`}
        />
      </Buttons>
    </RequestRow>
  );
}

const styles = StyleSheet.create({
  box: { gap: 8, marginTop: 16 },
  inline: { gap: 6 },
  choice: { gap: 6 },
});
