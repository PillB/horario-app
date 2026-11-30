/**
 * The Analytics period reaches the recommendations (CHG-110, red team M8):
 * before, InsightsPanel always read all dates while the screen above it showed
 * the chosen period.
 */
import { renderHook } from '../testUtils/fakeProxy';

import { useLeaderInsights } from '../useLeaderInsights';

const mockUseAnalytics = jest.fn((..._args: unknown[]) => ({ loaded: false, loading: true, error: null, refresh: () => {} }));
jest.mock('@/hooks/useAnalytics', () => ({ useAnalytics: (...args: unknown[]) => mockUseAnalytics(...args) }));
jest.mock('@/hooks/useCapacityForecast', () => ({
  useCapacityForecast: () => ({ gaps: [], burnoutRisks: [], trends: [], loading: false, error: null }),
}));
jest.mock('@/contexts/IdentityContext', () => ({ useIdentity: () => ({ accountId: 'org_a', userId: 'u1', isLoaded: true }) }));
jest.mock('@/services/analytics', () => ({ trackEvent: jest.fn(async () => undefined) }));

describe('useLeaderInsights period', () => {
  it('reads the analytics for the range it is given', async () => {
    const range = { from: '2026-11-24', to: '2026-11-30' };
    await renderHook(() => useLeaderInsights(undefined, range), {});
    expect(mockUseAnalytics).toHaveBeenLastCalledWith('org_a', range);
  });
});
