/**
 * Staff request screens (CHG-111): the manager's inbox (StaffRequestsView)
 * and a member's own card (MyRequestsView), with the hook's state given.
 * - approving time off over shifts asks keep / remove for exactly those shifts;
 * - a member sees no manager button; a manager's buttons send the right event;
 * - the member picks their name in a radio group (aria-checked);
 * - an open offer for another role is not offered to take;
 * - CHG-111 fixes: approving a swap runs the labor-rule check first and asks
 *   "Approve anyway?" on a finding; "remove" names the shifts it keeps;
 *   current links are listed with Remove link whatever their age.
 */
import React from 'react';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { en } from '@/locales/en';
import { es } from '@/locales/es';
import { StaffRequestsView, type SwapLaborContext } from '../requests/StaffRequestsPanel';
import type { ComplianceShift } from '@/hooks/useCompliance';
import type { Worker } from '@/types/scheduler';
import type { BusinessLocation } from '@/utils/locationValidation';
import { MyRequestsView } from '../requests/MyRequestsCard';
import { RequestsSummaryCard } from '../requests/RequestsSummaryCard';
import type { StaffRequestsState } from '@/hooks/useStaffRequests';
import type { ShiftSwapRequest, TimeOffRequest, Viewer } from '@/utils/staffRequests';

jest.mock('@/contexts/LocaleContext', () => {
  const { en: base } = jest.requireActual('@/locales/en');
  const resolve = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], base);
  return {
    useT: () => ({
      t: (path: string, params?: Record<string, string>) => {
        const value = resolve(path);
        if (typeof value !== 'string') return `MISSING:${path}`;
        return value.replace(/\{(\w+)\}/g, (_: string, k: string) => params?.[k] ?? `{${k}}`);
      },
    }),
  };
});

const textOf = (tree: ReactTestRenderer): string =>
  tree.root.findAll((n) => typeof n.props.children === 'string').map((n) => n.props.children as string).join(' | ');
const byTestId = (tree: ReactTestRenderer, id: string) => tree.root.findAll((n) => n.props.testID === id && typeof n.props.onPress === 'function');
const press = async (tree: ReactTestRenderer, id: string) => {
  const [node] = byTestId(tree, id);
  if (!node) throw new Error(`No pressable with testID ${id}. Text: ${textOf(tree)}`);
  await act(async () => {
    await node.props.onPress();
  });
};

const ANA = { id: 'w_ana', name: 'Ana', role: 'Cook' };
const BEN = { id: 'w_ben', name: 'Ben', role: 'Cook' };
const CAI = { id: 'w_cai', name: 'Cai', role: 'Server' };
const AM = { id: 't_am', name: 'AM', role: 'Cook', startTime: '08:00', endTime: '16:00' };
const BAR = { id: 't_bar', name: 'Bar', role: 'Server', startTime: '18:00', endTime: '23:00' };

const request: TimeOffRequest = {
  id: 'r1', workerId: 'w_ana', requestedBy: 'u_ana', startDate: '2027-02-01', endDate: '2027-02-03', reason: 'Wedding',
  status: 'pending', managerNote: '', shiftAction: null, createdAt: '', decidedAt: null,
};
const swap = (over: Partial<ShiftSwapRequest>): ShiftSwapRequest => ({
  id: 's1', rosterId: 'shift1', fromWorkerId: 'w_ana', requestedBy: 'u_ana', targetWorkerId: null, takerWorkerId: null,
  shiftDate: '2027-05-03', shiftTemplateId: 't_am', shiftLocation: '', note: '', managerNote: '', status: 'offered',
  expiredReason: null, createdAt: '', decidedAt: null, ...over,
});

const ok = <T extends object>(extra: T) => Promise.resolve({ success: true as const, ...extra });

function makeState(viewer: Viewer, over: Partial<StaffRequestsState> = {}): StaffRequestsState {
  return {
    viewer, claims: [], timeOff: [], swaps: [], links: [], truncated: false, loading: false, loadError: null, actionError: null, busy: null,
    pendingCount: 0, reload: jest.fn(async () => {}),
    claimMe: jest.fn(() => ok({})), askTimeOff: jest.fn(() => ok({})), offerShift: jest.fn(() => ok({})),
    decideTimeOff: jest.fn(), cancelClaim: jest.fn(), decideClaim: jest.fn(), unlink: jest.fn(), cancelTimeOff: jest.fn(),
    respond: jest.fn(), cancelSwap: jest.fn(), decideSwap: jest.fn(),
    ...over,
  } as unknown as StaffRequestsState;
}

const manager: Viewer = { userId: 'u_boss', canManage: true, worker: null, claim: null };
const memberBen: Viewer = { userId: 'u_ben', canManage: false, worker: { id: 'w_ben', name: 'Ben', role: 'Cook', archived: false }, claim: null };

// Spain (Estatuto de los Trabajadores art. 34.3): 12 h between working days. Ben closes 2027-05-02
// at 23:00; Ana's AM shift on 2027-05-03 starts at 08:00, 9 h later: a violation if Ben takes it.
const MADRID: BusinessLocation = {
  id: '00000000-0000-0000-0000-0000000000e1', name: 'Madrid', countryCode: 'ES', regionCode: null, cityCode: null,
  jurisdictionCode: 'ES', timeZone: 'Europe/Madrid', industry: 'retail', employerHeadcount: null, locationsCount: null,
  detectedHint: null, overrides: [], confirmedBy: 'u', confirmedAt: '2026-10-20T00:00:00Z',
};
const benWorker: Worker = { id: 'w_ben', displayId: 'W-2', name: 'Ben', role: 'Cook', skills: [], availability: [] };
const anaWorker: Worker = { id: 'w_ana', displayId: 'W-1', name: 'Ana', role: 'Cook', skills: [], availability: [] };
const amTemplate = { id: 't_am', name: 'AM', role: 'Cook', start: '08:00', end: '14:00', coverage: 1 };
const closeTemplate = { id: 't_close', name: 'Close', role: 'Cook', start: '17:00', end: '23:00', coverage: 1 };
const anasShift: ComplianceShift = { id: 'shift1', date: '2027-05-03', workerId: 'w_ana', templateId: 't_am', location: MADRID.id, status: 'Published', template: amTemplate, worker: anaWorker };
const labor = (bensShifts: ComplianceShift[]): SwapLaborContext => ({
  shifts: [anasShift, ...bensShifts],
  workersById: new Map([['w_ben', benWorker], ['w_ana', anaWorker]]),
  locations: [MADRID],
  locationsLoaded: true,
});
const bensClose = (date: string): ComplianceShift => ({ id: `ben-${date}`, date, workerId: 'w_ben', templateId: 't_close', location: MADRID.id, status: 'Published', template: closeTemplate, worker: benWorker });

describe('StaffRequestsView (manager inbox)', () => {
  const mount = (state: StaffRequestsState, context?: SwapLaborContext) => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = renderer.create(<StaffRequestsView state={state} workers={[ANA, BEN, CAI]} templates={[AM, BAR]} labor={context} />);
    });
    return tree;
  };

  it('approving time off over shifts asks keep or remove, then sends exactly the shifts shown', async () => {
    const decideTimeOff = jest
      .fn()
      .mockResolvedValueOnce({ success: true, outcome: 'needs_choice', request, shifts: [{ id: 'shift9', date: '2027-02-02', templateId: 't_am', status: 'Published' }], daysOff: 0, removedShifts: 0 })
      .mockResolvedValueOnce({ success: true, outcome: 'approved', request, daysOff: 3, removedShifts: 1 });
    const tree = mount(makeState(manager, { timeOff: [request], pendingCount: 1, decideTimeOff }));
    expect(textOf(tree)).toContain('Ana: 2027-02-01 to 2027-02-03');

    await press(tree, 'time-off-approve-r1');
    expect(decideTimeOff).toHaveBeenLastCalledWith('r1', true, '', undefined);
    expect(textOf(tree)).toContain('Ana has 1 shift(s) on these days: 2027-02-02 AM. Choose what happens to them.');
    expect(byTestId(tree, 'time-off-approve-r1')).toEqual([]);

    await press(tree, 'time-off-remove-r1');
    expect(decideTimeOff).toHaveBeenLastCalledWith('r1', true, '', { action: 'remove', shiftIds: ['shift9'] });
    expect(textOf(tree)).toContain('Approved: 3 day(s) off saved, 1 shift(s) removed.');
  });

  it('shows an accepted swap with Approve, an open one with Decline only', async () => {
    const decideSwap = jest.fn(() => ok({}));
    // Ben has no other shift: the check finds nothing and the approval goes straight through.
    const tree = mount(makeState(manager, {
      swaps: [swap({ id: 'acc', status: 'accepted', takerWorkerId: 'w_ben' }), swap({ id: 'open' })],
      decideSwap,
    }), labor([]));
    const text = textOf(tree);
    expect(text).toContain('Ana gives AM 08:00–16:00 on 2027-05-03 to Ben.');
    expect(text).toContain('Ana offers AM 08:00–16:00 on 2027-05-03 to anyone with the role Cook. Waiting for a coworker to accept.');
    expect(byTestId(tree, 'swap-approve-open')).toEqual([]);
    await press(tree, 'swap-approve-acc');
    expect(decideSwap).toHaveBeenCalledWith('acc', true, '');
  });

  it('asks "Approve anyway?" when giving the shift to the taker breaks a labor rule, and approves only on yes', async () => {
    const decideSwap = jest.fn(() => ok({}));
    const tree = mount(makeState(manager, { swaps: [swap({ id: 'acc', status: 'accepted', takerWorkerId: 'w_ben' })], decideSwap }), labor([bensClose('2027-05-02')]));
    await press(tree, 'swap-approve-acc');
    // Before: the approval was sent with no check at all.
    expect(decideSwap).not.toHaveBeenCalled();
    expect(textOf(tree)).toContain('Labor rule check with Ben on this shift: 1 violation(s). Approve anyway?');
    await press(tree, 'swap-approve-cancel-acc');
    expect(decideSwap).not.toHaveBeenCalled();
    await press(tree, 'swap-approve-acc');
    await press(tree, 'swap-approve-anyway-acc');
    expect(decideSwap).toHaveBeenCalledWith('acc', true, '');
  });

  it('asks before approving a swap it could not check (no roster here)', async () => {
    const decideSwap = jest.fn(() => ok({}));
    const tree = mount(makeState(manager, { swaps: [swap({ id: 'acc', status: 'accepted', takerWorkerId: 'w_ben' })], decideSwap }));
    await press(tree, 'swap-approve-acc');
    expect(decideSwap).not.toHaveBeenCalled();
    expect(textOf(tree)).toContain('The labor rules could not be checked for this shift');
  });

  it('"remove" over a past or attended shift says which shifts stay, then how many were kept', async () => {
    const decideTimeOff = jest
      .fn()
      .mockResolvedValueOnce({
        success: true, outcome: 'needs_choice', request, daysOff: 0, removedShifts: 0, keptShifts: 0,
        shifts: [
          { id: 'past', date: '2027-02-01', templateId: 't_am', status: 'Published', removable: false },
          { id: 'next', date: '2027-02-02', templateId: 't_am', status: 'Published', removable: true },
        ],
      })
      .mockResolvedValueOnce({ success: true, outcome: 'approved', request, daysOff: 3, removedShifts: 1, keptShifts: 1 });
    const tree = mount(makeState(manager, { timeOff: [request], decideTimeOff }));
    await press(tree, 'time-off-approve-r1');
    expect(textOf(tree)).toContain('Past shifts and shifts with clock-ins stay on the roster either way: 2027-02-01 AM.');
    await press(tree, 'time-off-remove-r1');
    expect(decideTimeOff).toHaveBeenLastCalledWith('r1', true, '', { action: 'remove', shiftIds: ['past', 'next'] });
    expect(textOf(tree)).toContain('Approved: 3 day(s) off saved, 1 shift(s) removed, 1 kept (past, or with clock-ins).');
  });

  it('lists every current link with Remove link, whatever its age (the old confirmed claim is not needed)', async () => {
    const unlink = jest.fn(() => ok({}));
    const tree = mount(makeState(manager, { links: [{ workerId: 'w_ana', userId: 'u_ana' }], unlink } as Partial<StaffRequestsState>));
    expect(textOf(tree)).toContain('Ana is linked to an account.');
    await press(tree, 'link-unlink-w_ana');
    expect(unlink).toHaveBeenCalledWith('w_ana');
  });

  it('confirms a claim with the claim id', async () => {
    const decideClaim = jest.fn(() => ok({}));
    const tree = mount(makeState(manager, {
      claims: [{ id: 'c1', workerId: 'w_ana', userId: 'u_x', status: 'pending', createdAt: '', decidedAt: null }],
      decideClaim,
    }));
    expect(textOf(tree)).toContain('Someone signed in as a team member says they are Ana.');
    await press(tree, 'claim-confirm-c1');
    expect(decideClaim).toHaveBeenCalledWith('c1', true);
  });

  it('renders nothing for a member', () => {
    const tree = mount(makeState(memberBen, { timeOff: [request] }));
    expect(tree.toJSON()).toBeNull();
  });
});

describe('MyRequestsView (a member for themselves)', () => {
  const team = {
    workers: [ANA, BEN, CAI, { id: 'w_dee', name: 'Dee', role: 'Cook', archivedAt: '2026-01-01T00:00:00Z' }],
    templates: [AM, BAR],
    shifts: [{ id: 'shift_ben', accountId: 'a', date: '2027-05-04', workerId: 'w_ben', templateId: 't_am', location: '', status: 'Published' as const, notified: false }],
  };
  const mount = (state: StaffRequestsState) => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = renderer.create(<MyRequestsView state={state} team={team} teamError={null} />);
    });
    return tree;
  };

  it('an unlinked member picks their name from the team (former staff left out) in a radio group', async () => {
    const claimMe = jest.fn(() => ok({}));
    const tree = mount(makeState({ userId: 'u_new', canManage: false, worker: null, claim: null }, { claimMe }));
    expect(tree.root.findAll((n) => n.props.testID === 'claim-pick-w_dee')).toEqual([]);
    const radio = () => tree.root.find((n) => n.props.testID === 'claim-pick-w_ben' && n.props.accessibilityRole === 'radio');
    expect(radio().props['aria-checked']).toBe(false);
    await press(tree, 'claim-pick-w_ben');
    expect(radio().props['aria-checked']).toBe(true);
    await press(tree, 'claim-send');
    expect(claimMe).toHaveBeenCalledWith('w_ben');
  });

  it('a linked member is offered Ana\'s open Cook shift but not a Server one, and can offer their own', async () => {
    const respond = jest.fn(() => ok({}));
    const offerShift = jest.fn(() => ok({}));
    const tree = mount(makeState(memberBen, {
      swaps: [swap({ id: 'cook' }), swap({ id: 'bar', shiftTemplateId: 't_bar', rosterId: 'shift2' })],
      respond,
      offerShift,
    }));
    expect(textOf(tree)).toContain('You are Ben (Cook).');
    expect(byTestId(tree, 'offer-take-cook').length).toBeGreaterThan(0);
    expect(byTestId(tree, 'offer-take-bar')).toEqual([]);
    expect(byTestId(tree, 'offer-refuse-cook')).toEqual([]);
    await press(tree, 'offer-take-cook');
    expect(respond).toHaveBeenCalledWith('cook', true);

    await press(tree, 'my-shift-offer-shift_ben');
    // Coworkers with Ben's role (Ana), never Ben himself or the Server.
    expect(byTestId(tree, 'offer-to-w_ana').length).toBeGreaterThan(0);
    expect(byTestId(tree, 'offer-to-w_cai')).toEqual([]);
    await press(tree, 'offer-to-w_ana');
    await press(tree, 'offer-send-shift_ben');
    expect(offerShift).toHaveBeenCalledWith('shift_ben', 'w_ana', '');
  });

  it('leaves a draft out of my shifts: it can still change, so it cannot be planned around or offered (CHG-164)', () => {
    const shift = (id: string, status: 'Draft' | 'Published') =>
      ({ id, accountId: 'a', date: '2027-05-04', workerId: 'w_ben', templateId: 't_am', location: '', status, notified: false });
    let tree!: ReactTestRenderer;
    act(() => {
      tree = renderer.create(<MyRequestsView state={makeState(memberBen)} team={{ ...team, shifts: [shift('draft', 'Draft'), shift('real', 'Published')] }} teamError={null} />);
    });
    // Counts, not nodes: printing a difference between rendered trees takes minutes.
    expect({ real: byTestId(tree, 'my-shift-offer-real').length > 0, draft: byTestId(tree, 'my-shift-offer-draft').length > 0 })
      .toEqual({ real: true, draft: false });
  });

  it('lists my shifts by date, then start time (CHG-156: the evening came first when stored first)', () => {
    const shift = (id: string, date: string, templateId: string) =>
      ({ id, accountId: 'a', date, workerId: 'w_ben', templateId, location: '', status: 'Published' as const, notified: false });
    const twoADay = {
      ...team,
      // AM 08:00 and Bar 18:00; stored evening first, and a later day before both.
      shifts: [shift('late', '2027-05-05', 't_am'), shift('eve', '2027-05-04', 't_bar'), shift('morn', '2027-05-04', 't_am')],
    };
    let tree!: ReactTestRenderer;
    act(() => {
      tree = renderer.create(<MyRequestsView state={makeState(memberBen)} team={twoADay} teamError={null} />);
    });
    const order = tree.root
      .findAll((n) => typeof n.props.testID === 'string' && n.props.testID.startsWith('my-shift-offer-'))
      .map((n) => n.props.testID.replace('my-shift-offer-', ''));
    expect([...new Set(order)]).toEqual(['morn', 'eve', 'late']);
  });

  it('checks the dates before sending time off', async () => {
    const askTimeOff = jest.fn(() => ok({}));
    const tree = mount(makeState(memberBen, { askTimeOff }));
    const input = (id: string) => tree.root.find((n) => n.props.testID === id && typeof n.props.onChangeText === 'function');
    act(() => input('time-off-start').props.onChangeText('2027-02-30'));
    await press(tree, 'time-off-send');
    expect(askTimeOff).not.toHaveBeenCalled();
    expect(textOf(tree)).toContain('Enter real dates as YYYY-MM-DD');
    act(() => input('time-off-start').props.onChangeText('2027-02-03'));
    await press(tree, 'time-off-send');
    // An empty last day is a one-day request.
    expect(askTimeOff).toHaveBeenCalledWith('2027-02-03', '2027-02-03', '');
  });
});

describe('locale', () => {
  const keys = (node: unknown, prefix = ''): string[] =>
    typeof node === 'object' && node !== null
      ? Object.entries(node).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k))
      : [prefix];
  it('every staff-request sentence exists in Spanish', () => {
    const esKeys = new Set(keys(es.requests));
    expect(keys(en.requests).filter((k) => !esKeys.has(k))).toEqual([]);
  });
  it('the plans screen and the landing page no longer say swaps and time-off requests are missing', () => {
    for (const text of [en.pricing.planned, en.landing.notYet.body, es.pricing.planned, es.landing.notYet.body]) {
      expect(text).not.toMatch(/swaps, time.off|cambios de turno, (las )?solicitudes|Shift swaps, time-off requests/i);
    }
  });
});

describe('RequestsSummaryCard (Home)', () => {
  const mount = (viewer: Viewer | null, n: number, onOpen = jest.fn()) => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = renderer.create(<RequestsSummaryCard pendingCount={n} viewer={viewer} onOpen={onOpen} />);
    });
    return tree;
  };
  it('tells a manager how many requests wait and opens the team step', async () => {
    const onOpen = jest.fn();
    const tree = mount(manager, 2, onOpen);
    expect(textOf(tree)).toContain('2 request(s) from your team need an answer.');
    await press(tree, 'requests-summary-open');
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
  it('shows nothing to a member, before the role is known, or when nothing waits', () => {
    expect(mount(memberBen, 2).toJSON()).toBeNull();
    expect(mount(null, 2).toJSON()).toBeNull();
    expect(mount(manager, 0).toJSON()).toBeNull();
  });
});
