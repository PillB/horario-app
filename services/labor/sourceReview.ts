/**
 * When each rule pack was last checked against its sources, and by which
 * record (CHG-103). The labor-drift monitor (`npm run labor:drift`, weekly
 * workflow) uses it to say which packs are due for a new check and which
 * dated phases take effect soon.
 *
 * The dates are those of the QA records that checked the pack, not of the
 * last code change: a value edited without a new check keeps its old date.
 * When you re-check a pack against its primary sources, update its entry in
 * the same commit and name the record (a file in qa/ or research/).
 */
import type { DateKey } from './types';

export type PackReview = { reviewedOn: DateKey; record: string };

const GOLDEN = 'qa/labor-rules-golden.md (checked 2026-10-18)';
const AUDIT = 'qa/research-audit-2026-10-28.md';
const OPEN_ITEMS = 'qa/labor-rules-golden.md §21a, §21b, §23 and qa/redteam-app-walkthrough-2026-10-28.md (CHG-099, 2026-11-11)';

const golden = (): PackReview => ({ reviewedOn: '2026-10-18', record: GOLDEN });
const audited = (): PackReview => ({ reviewedOn: '2026-10-28', record: AUDIT });
const openItems = (): PackReview => ({ reviewedOn: '2026-11-11', record: OPEN_ITEMS });

export const PACK_REVIEWS: Readonly<Record<string, PackReview>> = {
  US: golden(), 'US-CA': golden(), 'US-NY': golden(), 'US-NY-NYC': golden(), 'US-OR': golden(),
  'US-WA': openItems(), 'US-WA-SEATTLE': openItems(), 'US-IL': openItems(),
  'US-IL-CHICAGO': audited(), 'US-IL-EVANSTON': audited(), 'US-PA-PHILADELPHIA': audited(),
  'US-CA-LA': golden(), 'US-CA-SF': golden(), 'US-CA-BERKELEY': golden(), 'US-CA-EMERYVILLE': golden(),
  CA: audited(), 'CA-ON': golden(), 'CA-BC': openItems(), 'CA-AB': openItems(), 'CA-OTHER': audited(), 'CA-QC': golden(),
  PE: audited(), MX: openItems(), CO: audited(), CL: golden(), BR: audited(), AR: golden(),
  EU: golden(), ES: golden(), FR: audited(), DE: golden(), IT: golden(), PT: golden(), NL: golden(),
  BE: golden(), IE: golden(), PL: openItems(), GB: golden(), AU: golden(), GENERIC: golden(),
};

/**
 * A person checked, close to its start date, that a dated phase still takes
 * effect as encoded (the gazette, the consolidated text, no suspension).
 * The monitor stops asking about a phase once it has a confirmation made in
 * the UPCOMING_PHASE_DAYS before `from`; an older one does not count,
 * because a reform can be amended between publication and its start.
 */
export type PhaseConfirmation = { pack: string; path: string; from: DateKey; confirmedOn: DateKey; record: string };

const PHASES_2026_12 = 'docs/labor/phase-confirmations-2026-12-11.md (CHG-130)';
const BR_TRANSITION_DAY = 'docs/labor/phase-confirmations-2026-12-14.md (CHG-139)';

export const PHASE_CONFIRMATIONS: readonly PhaseConfirmation[] = [
  // Brazil EC 141/2026: re-check after the STF plenary of 2026-12-14 (see the record).
  { pack: 'BR', path: 'weeklyOrdinaryMax.hours', from: '2026-12-16', confirmedOn: '2026-12-11', record: PHASES_2026_12 },
  { pack: 'BR', path: 'weeklyRestDays.days', from: '2026-12-16', confirmedOn: '2026-12-11', record: PHASES_2026_12 },
  // STF injunction, ADIs 8041 / 8042: 8 h 24 min a day during the 42-hour phase. Re-check after the plenary (ends 2026-12-15).
  { pack: 'BR', path: 'dailyOrdinaryMax.hours', from: '2026-12-16', confirmedOn: '2026-12-14', record: BR_TRANSITION_DAY },
  { pack: 'MX', path: 'weeklyOrdinaryMax.hours', from: '2027-01-01', confirmedOn: '2026-12-11', record: PHASES_2026_12 },
];
