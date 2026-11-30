/**
 * useProLocks — whether the account's plan, as the server computed it, leaves
 * out the Pro-only demand forecast and sales (POS) upload.
 *
 * The proxy refuses both on a plan below Pro (`PRO_ACTIONS`, server/plans.ts,
 * 402). Before (red team M4) the buttons stayed enabled and the user learned it
 * only from the refusal. A control is locked only once the plan has loaded:
 * while it loads, or when it could not be read, nothing is locked here and the
 * server's answer stands. The client never unlocks anything by itself.
 */
import { TIER_META, tierCanAccessFeature, type SubscriptionTier } from '@/constants/pricing';
import { useSubscription } from '@/hooks/useSubscription';

/** Set when the control is refused on the current plan: the plan's name, for the notice. */
export type ProLock = { planLabel: string } | null;

export type ProLocks = {
  /** "Run forecast" is refused on this plan. */
  forecast: ProLock;
  /** The sales CSV upload is refused on this plan. */
  pos: ProLock;
};

const lockFor = (loaded: boolean, tier: SubscriptionTier, feature: string): ProLock =>
  loaded && !tierCanAccessFeature(tier, feature) ? { planLabel: TIER_META[tier].label } : null;

/** Pure: the locks for the plan the server returned (`loaded` false → nothing locked). */
export function proLocksFor(loaded: boolean, tier: SubscriptionTier): ProLocks {
  return { forecast: lockFor(loaded, tier, 'demand_forecast'), pos: lockFor(loaded, tier, 'integrations.pos') };
}

export function useProLocks(): ProLocks {
  const { tier, usage } = useSubscription();
  // `usage` is set only by a successful read of the plan (null while loading and on error).
  return proLocksFor(usage !== null, tier);
}
