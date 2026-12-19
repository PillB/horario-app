// @ts-nocheck
/* eslint-disable import/first */

// Mock the hook so no real fetch calls happen.
jest.mock('@/hooks/useAnalytics', () => ({
  ...jest.requireActual('@/hooks/useAnalytics'),
  useAnalytics: jest.fn(),
}));

// Provide a minimal LocaleContext so components using useT() work without a Provider.
jest.mock('@/contexts/LocaleContext', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { en } = require('@/locales/en');
  function resolve(obj, path) {
    return path.split('.').reduce((a, k) => a?.[k], obj) ?? path;
  }
  return {
    useT: () => ({
      t: (key, params) => {
        let val = resolve(en, key);
        if (typeof val !== 'string') val = key;
        if (params) Object.entries(params).forEach(([k, v]) => { val = val.replace(`{${k}}`, v); });
        return val;
      },
      locale: en,
      langCode: 'en',
      setLanguage: () => {},
      isLoading: false,
    }),
    LocaleProvider: ({ children }) => children,
  };
});

// The insights panel loads its own data; it has its own tests. The stub
// records each mount and the props it was given.
const mockPanelMounts: number[] = [];
const mockPanelProps: { reloadSignal?: number }[] = [];
jest.mock('@/components/analytics/InsightsPanel', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { useEffect } = require('react');
  return {
    InsightsPanel: (props: { reloadSignal?: number }) => {
      mockPanelProps.push(props);
      useEffect(() => {
        mockPanelMounts.push(1);
      }, []);
      return null;
    },
  };
});

// The Hours report loads its own data; the stub shows whether it was rendered.
jest.mock('@/components/analytics/HoursReport', () => ({ HoursReport: () => 'hours-report-card' }));
// whoAmI: a member by default; a test makes the viewer a manager.
const mockFetchViewer = jest.fn();
jest.mock('@/services/staffRequestService', () => ({ fetchViewer: (...args) => mockFetchViewer(...args) }));
const viewerAs = (canManage) => ({ ok: true, data: { userId: 'u1', canManage, worker: null } });
// CHG-147: the locations (for the currency) and the stored value per open position.
const mockLocations = jest.fn();
const mockUncoveredValue = jest.fn();
jest.mock('@/services/locationService', () => ({
  listLocations: (...args) => mockLocations(...args),
  getUncoveredValue: (...args) => mockUncoveredValue(...args),
  setUncoveredValue: jest.fn(),
}));

// Themed components need useColorScheme.
jest.mock('@/hooks/useColorScheme', () => ({
  useColorScheme: () => 'light',
}));

// expo-router Link needs a stub.
// useFocusEffect keeps the latest callback; a test calls it once per focus
// (the first call is the mount's focus).
let mockFocus: (() => void) | null = null;
jest.mock('expo-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => children,
  useRouter: () => ({ push: jest.fn() }),
  useFocusEffect: (cb: () => void) => { mockFocus = cb; },
}));

// TourStep requires WelcomeTourProvider — stub it out to a passthrough.
jest.mock('@/components/TourStep', () => ({
  TourStep: ({ children }: { children: React.ReactNode }) => children,
}));

import React from 'react';
import renderer, { act } from 'react-test-renderer';

import AnalyticsScreen from '../explore';
import { useAnalytics } from '@/hooks/useAnalytics';

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Finds all host (native) Text nodes that contain exactly the given string.
 * ThemedText creates multiple fiber layers (ThemedText → Text host), each
 * forwarding testID and children. Filtering to typeof node.type === 'string'
 * and node.children[0] === text finds only the actual rendered text nodes.
 */
const findTextNodes = (
  tree: renderer.ReactTestRenderer,
  text: string,
) =>
  tree.root.findAll(
    (node) =>
      typeof node.type === 'string' &&
      Array.isArray(node.children) &&
      node.children[0] === text,
  );

/** Finds the first host node bearing the given testID. */
const findHostByTestID = (
  tree: renderer.ReactTestRenderer,
  testID: string,
) =>
  tree.root
    .findAll((node) => node.props.testID === testID && typeof node.type === 'string')
    .at(0);

// ─── Fixture ──────────────────────────────────────────────────────────────────

const baseResult = {
  coverageRate: 75,
  hasDemand: true,
  draftShifts: 3,
  publishedShifts: 8,
  workerHours: [
    { workerId: 'w1', workerName: 'Alice', hours: 32, shiftsCount: 4 },
    { workerId: 'w2', workerName: 'Bob', hours: 16, shiftsCount: 2 },
  ],
  fairnessScore: 8.0,
  uncoveredPositions: 13,
  loading: false,
  loaded: true,
  error: null,
  refresh: jest.fn(),
};

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('AnalyticsScreen', () => {
  beforeEach(() => {
    mockFetchViewer.mockResolvedValue(viewerAs(false));
    mockLocations.mockResolvedValue({ ok: true, data: [] });
    mockUncoveredValue.mockResolvedValue({ ok: true, data: { value: null, currency: null } });
  });
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('renders coverage rate value', () => {
    (useAnalytics as jest.Mock).mockReturnValue(baseResult);

    let tree: renderer.ReactTestRenderer | null = null;
    act(() => {
      tree = renderer.create(<AnalyticsScreen />);
    });

    // '75%' should appear in the rendered text nodes
    expect(findTextNodes(tree!, '75%').length).toBeGreaterThan(0);

    act(() => { tree!.unmount(); });
  });

  it('renders draft count value', () => {
    (useAnalytics as jest.Mock).mockReturnValue(baseResult);

    let tree: renderer.ReactTestRenderer | null = null;
    act(() => {
      tree = renderer.create(<AnalyticsScreen />);
    });

    expect(findTextNodes(tree!, '3').length).toBeGreaterThan(0);

    act(() => { tree!.unmount(); });
  });

  // CHG-147 (Pablo, 2026-12-18): a count of open positions; money only from the business's own value.
  describe('open positions', () => {
    const render = async () => {
      let tree: renderer.ReactTestRenderer | null = null;
      await act(async () => { tree = renderer.create(<AnalyticsScreen />); });
      await act(async () => { await Promise.resolve(); });
      return tree!;
    };
    const textOf = (tree: renderer.ReactTestRenderer, testID: string) =>
      findHostByTestID(tree, testID)?.children?.join('') ?? null;

    it('shows the count and no money before a value is set (was "$1,950" from a fixed 325)', async () => {
      (useAnalytics as jest.Mock).mockReturnValue(baseResult);
      mockLocations.mockResolvedValue({ ok: true, data: [{ jurisdictionCode: 'PE' }] });
      mockUncoveredValue.mockResolvedValue({ ok: true, data: { value: null, currency: null } });
      const tree = await render();
      expect(textOf(tree, 'analytics-uncovered-positions')).toBe('13');
      expect(findHostByTestID(tree, 'analytics-uncovered-money')).toBeUndefined();
      expect(findTextNodes(tree, '$1,950')).toHaveLength(0);
      act(() => { tree.unmount(); });
    });

    it('shows the money in the locations\' currency once a value is set', async () => {
      (useAnalytics as jest.Mock).mockReturnValue(baseResult);
      mockLocations.mockResolvedValue({ ok: true, data: [{ jurisdictionCode: 'PE' }] });
      mockUncoveredValue.mockResolvedValue({ ok: true, data: { value: 150, currency: 'PEN' } });
      const tree = await render();
      expect(textOf(tree, 'analytics-uncovered-money')).toBe('About S/ 1,950.00, at S/ 150.00 per open position (your value).');
      act(() => { tree.unmount(); });
    });

    it('hides the money when the value is in a currency the locations no longer use', async () => {
      (useAnalytics as jest.Mock).mockReturnValue(baseResult);
      mockLocations.mockResolvedValue({ ok: true, data: [{ jurisdictionCode: 'PE' }] });
      mockUncoveredValue.mockResolvedValue({ ok: true, data: { value: 150, currency: 'USD' } });
      const tree = await render();
      expect(findHostByTestID(tree, 'analytics-uncovered-money')).toBeUndefined();
      act(() => { tree.unmount(); });
    });

    it('offers the value form to a manager only', async () => {
      (useAnalytics as jest.Mock).mockReturnValue(baseResult);
      mockLocations.mockResolvedValue({ ok: true, data: [{ jurisdictionCode: 'PE' }] });
      mockUncoveredValue.mockResolvedValue({ ok: true, data: { value: null, currency: null } });
      const asMember = await render();
      expect(findHostByTestID(asMember, 'uncovered-value-edit')).toBeUndefined();
      act(() => { asMember.unmount(); });
      mockFetchViewer.mockResolvedValue(viewerAs(true));
      const asManager = await render();
      expect(findHostByTestID(asManager, 'uncovered-value-edit')).toBeDefined();
      act(() => { asManager.unmount(); });
    });

    it('shows a dash, not 0, when the period has no demand', async () => {
      (useAnalytics as jest.Mock).mockReturnValue({ ...baseResult, hasDemand: false, uncoveredPositions: 0 });
      mockLocations.mockResolvedValue({ ok: true, data: [] });
      mockUncoveredValue.mockResolvedValue({ ok: true, data: { value: null, currency: null } });
      const tree = await render();
      expect(textOf(tree, 'analytics-uncovered-positions')).toBe('—');
      act(() => { tree.unmount(); });
    });
  });

  it('renders one HoursBar per worker (host View with worker testID)', () => {
    (useAnalytics as jest.Mock).mockReturnValue(baseResult);

    let tree: renderer.ReactTestRenderer | null = null;
    act(() => {
      tree = renderer.create(<AnalyticsScreen />);
    });

    expect(findHostByTestID(tree!, 'hours-bar-w1')).toBeTruthy();
    expect(findHostByTestID(tree!, 'hours-bar-w2')).toBeTruthy();

    act(() => { tree!.unmount(); });
  });

  it('shows SkeletonCard and hides KPI cards when loading', () => {
    (useAnalytics as jest.Mock).mockReturnValue({ ...baseResult, loading: true, loaded: false });

    let tree: renderer.ReactTestRenderer | null = null;
    act(() => {
      tree = renderer.create(<AnalyticsScreen />);
    });

    const skeleton = tree!.root.findAll(
      (node) => node.props.testID === 'skeleton-card' && typeof node.type === 'string',
    );
    expect(skeleton.length).toBeGreaterThan(0);

    // '75%' should NOT appear in the loading state
    expect(findTextNodes(tree!, '75%')).toHaveLength(0);

    act(() => { tree!.unmount(); });
  });

  it('shows error message on error state', () => {
    (useAnalytics as jest.Mock).mockReturnValue({
      ...baseResult,
      loading: false,
      error: 'network failure',
    });

    let tree: renderer.ReactTestRenderer | null = null;
    act(() => {
      tree = renderer.create(<AnalyticsScreen />);
    });

    expect(findTextNodes(tree!, 'network failure').length).toBeGreaterThan(0);

    act(() => { tree!.unmount(); });
  });

  // D5 (CHG-109): tabs stay mounted, so returning to Analytics must reload.
  it('reloads on a return to the screen, not on the first focus', () => {
    const refresh = jest.fn();
    (useAnalytics as jest.Mock).mockReturnValue({ ...baseResult, refresh });
    let tree: renderer.ReactTestRenderer | null = null;
    act(() => {
      tree = renderer.create(<AnalyticsScreen />);
    });
    act(() => { mockFocus!(); }); // the mount's focus: the hook already loads
    expect(refresh).not.toHaveBeenCalled();
    act(() => { mockFocus!(); }); // back from another tab
    expect(refresh).toHaveBeenCalledTimes(1);
    act(() => { tree!.unmount(); });
  });

  // A return to the screen reloads: the figures already shown stay until the
  // answer, and the insights reload in place instead of remounting.
  it('keeps the figures while a reload runs, and reloads the insights without a remount', () => {
    mockPanelMounts.length = 0;
    mockPanelProps.length = 0;
    (useAnalytics as jest.Mock).mockReturnValue(baseResult);
    let tree: renderer.ReactTestRenderer | null = null;
    act(() => {
      tree = renderer.create(<AnalyticsScreen />);
    });
    const signalBefore = mockPanelProps.at(-1)!.reloadSignal;
    act(() => { mockFocus!(); }); // the mount's focus
    (useAnalytics as jest.Mock).mockReturnValue({ ...baseResult, loading: true, loaded: true });
    act(() => { mockFocus!(); }); // back from another tab
    expect(findTextNodes(tree!, '75%').length).toBeGreaterThan(0);
    expect(
      tree!.root.findAll((node) => node.props.testID === 'skeleton-card' && typeof node.type === 'string'),
    ).toHaveLength(0);
    expect(mockPanelMounts).toHaveLength(1);
    expect(mockPanelProps.at(-1)!.reloadSignal).not.toBe(signalBefore);
    act(() => { tree!.unmount(); });
  });

  // CHG-140: the old figures stay during a reload, so the screen says they are being updated
  // and marks the KPI row busy; once the answer is in, both go. The browser flow (FL-15) read
  // the old counts when it did not wait for this.
  it('says the figures are being updated while a reload runs, and stops once it ends', () => {
    (useAnalytics as jest.Mock).mockReturnValue({ ...baseResult, loading: true, loaded: true });
    let tree: renderer.ReactTestRenderer | null = null;
    act(() => { tree = renderer.create(<AnalyticsScreen />); });
    expect(findTextNodes(tree!, 'Updating these figures…')).not.toHaveLength(0);
    const busy = () => tree!.root.findAll((n) => typeof n.type === 'string' && n.props['aria-busy'] === true);
    expect(busy()).not.toHaveLength(0);
    (useAnalytics as jest.Mock).mockReturnValue(baseResult);
    act(() => { tree!.update(<AnalyticsScreen />); });
    expect(findTextNodes(tree!, 'Updating these figures…')).toHaveLength(0);
    expect(busy()).toHaveLength(0);
    act(() => { tree!.unmount(); });
  });

  it('says when a list was cut short (D2)', () => {
    (useAnalytics as jest.Mock).mockReturnValue({ ...baseResult, truncated: true });
    let tree: renderer.ReactTestRenderer | null = null;
    act(() => {
      tree = renderer.create(<AnalyticsScreen />);
    });
    expect(findHostByTestID(tree!, 'analytics-truncated')).toBeDefined();
    act(() => { tree!.unmount(); });
  });

  it('shows the Hours report and its exports to a manager only (CHG-111)', async () => {
    (useAnalytics as jest.Mock).mockReturnValue(baseResult);
    const hasHoursCard = (tree) => JSON.stringify(tree.toJSON()).includes('hours-report-card');
    let member: renderer.ReactTestRenderer | null = null;
    await act(async () => {
      member = renderer.create(<AnalyticsScreen />);
    });
    // Before: every member saw the card and could download its exports.
    expect(hasHoursCard(member!)).toBe(false);
    act(() => { member!.unmount(); });

    mockFetchViewer.mockResolvedValue(viewerAs(true));
    let manager: renderer.ReactTestRenderer | null = null;
    await act(async () => {
      manager = renderer.create(<AnalyticsScreen />);
    });
    expect(hasHoursCard(manager!)).toBe(true);
    act(() => { manager!.unmount(); });
  });
});
