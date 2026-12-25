/**
 * Facts the Terms of Service and the Privacy Policy depend on (/terms, /privacy).
 *
 * One place for every value a lawyer or the owner still has to fill. A value
 * that is `null` renders as a visible "[Pending: …]" marker on both pages, so
 * a missing fact can never read as a real one. Sources, open questions and
 * what each placeholder needs: docs/legal/README.md.
 *
 * Until a lawyer has reviewed both texts, `LEGAL_REVIEWED` stays false and the
 * pages show a "Draft: pending legal review" banner.
 */

/** Set to true only after a lawyer has reviewed /terms and /privacy in both languages. */
export const LEGAL_REVIEWED = false;

/** The date the texts last changed (YYYY-MM-DD). Change it with every edit of a legal text. */
export const LEGAL_LAST_UPDATED = '2026-12-11';

/**
 * Facts that are unknown today. Each one is `null` until the owner fills it.
 * Spelling of names and numbers is the owner's; nothing here is translated.
 */
export const LEGAL_FACTS: Record<LegalFact, string | null> = {
  /** Registered legal name of the company that runs Horario (Paddle needs the exact same name in both texts). */
  entityName: null,
  /** Peruvian tax id (RUC, 11 digits), or the company number where it is registered. */
  ruc: null,
  /** Registered address. */
  address: null,
  /** Email for questions, complaints and privacy requests. */
  contactEmail: null,
  /** City whose courts hear disputes (governing law is Peru). */
  governingCity: null,
  /** Days after the first payment in which a refund is accepted without a reason (Paddle accepts 14 to 90). */
  refundDays: null,
  /** Days of notice before a price or a material change of the terms applies. */
  noticeDays: null,
  /** Days after an account is closed until its data is deleted, backups included. */
  deletionDays: null,
  /** Code of Horario's data banks in the Registro Nacional de Protección de Datos Personales (ANPD). */
  anpdRegistration: null,
  /** Web host and the country of its servers (Cloudflare Workers is planned, not deployed). */
  hosting: null,
  /** Country or region of the Supabase project that stores the data (not created yet). */
  databaseRegion: null,
  /** Liability cap the lawyer sets, if any. */
  liabilityCap: null,
};

export type LegalFact =
  | 'entityName'
  | 'ruc'
  | 'address'
  | 'contactEmail'
  | 'governingCity'
  | 'refundDays'
  | 'noticeDays'
  | 'deletionDays'
  | 'anpdRegistration'
  | 'hosting'
  | 'databaseRegion'
  | 'liabilityCap';

export const LEGAL_FACT_KEYS = Object.keys(LEGAL_FACTS) as LegalFact[];

/** The fact's value, or the translated "[Pending: …]" marker. */
export function legalFactParams(
  t: (key: string, params?: Record<string, string>) => string,
  facts: Record<LegalFact, string | null> = LEGAL_FACTS,
): Record<LegalFact | 'updated', string> {
  const params = { updated: LEGAL_LAST_UPDATED } as Record<LegalFact | 'updated', string>;
  for (const key of LEGAL_FACT_KEYS) {
    params[key] = facts[key] ?? t('legal.pending', { what: t(`legal.fact.${key}`) });
  }
  return params;
}

// ─── What the Privacy Policy lists ────────────────────────────────────────────

/**
 * Groups of stored data the Privacy Policy describes, in the order shown.
 * Each has `legal.privacy.data.<id>.title` and `.body` in every locale.
 */
export const DATA_CATEGORIES = ['account', 'staff', 'schedule', 'locations', 'sales', 'billing', 'usage'] as const;
export type DataCategory = (typeof DATA_CATEGORIES)[number];

/**
 * Every table in supabase/migrations, and where the Privacy Policy covers it.
 * Drift guard: app/__tests__/legal.test.tsx scans the
 * migrations for CREATE TABLE and fails when a table is missing here (or is
 * listed here but no longer exists). A table that holds no personal data says
 * why, so the choice is reviewed, not assumed.
 */
export const TABLE_PRIVACY: Record<string, { category: DataCategory } | { personal: false; why: string }> = {
  workers: { category: 'staff' },
  worker_availability: { category: 'staff' },
  worker_time_off: { category: 'staff' },
  worker_claims: { category: 'staff' },
  time_off_requests: { category: 'staff' },
  shift_swap_requests: { category: 'staff' },
  roster: { category: 'schedule' },
  attendance: { category: 'schedule' },
  attendance_history: { category: 'schedule' },
  shifts: { category: 'schedule' },
  shift_messages: { category: 'schedule' },
  message_outbox: { category: 'schedule' },
  locations: { category: 'locations' },
  location_history: { category: 'locations' },
  pos_sales: { category: 'sales' },
  subscriptions: { category: 'billing' },
  paddle_events: { category: 'billing' },
  account_entitlements: { category: 'account' },
  // The value of one open position and its currency (CHG-147); the user id of who set it.
  account_settings: { category: 'account' },
  onboarding_progress: { category: 'usage' },
  usage_limits: { category: 'usage' },
  // App events (CHG-123): which screens and actions are used, solver and forecast results; the user as a pseudonym.
  app_events: { category: 'usage' },
  account_first_publish: { category: 'usage' },
  // Shared request limit (CHG-126): a pseudonym of the user and a count per minute; idle rows deleted after a day.
  api_rate_limits: { category: 'usage' },
  referrals: { category: 'usage' },
  referral_redemptions: { category: 'usage' },
  shift_templates: { personal: false, why: 'Shift names, roles, times and head counts; no person is named.' },
  demand_targets: { personal: false, why: 'Staff needed per date and role, and a manager note about demand.' },
  external_signals: { personal: false, why: 'Demand signals per date and role (events, weather).' },
};

/**
 * Service providers that receive personal data, in the order shown. Each has
 * `legal.privacy.processors.<id>` in every locale. A new provider is added
 * here and in the Privacy Policy before it receives any data.
 */
export const PROCESSORS = ['clerk', 'supabase', 'paddle', 'hosting'] as const;

/** Paddle's own terms for buyers (Paddle is the merchant of record). Read 2026-11-30. */
export const PADDLE_LINKS = {
  buyerTerms: 'https://www.paddle.com/legal/checkout-buyer-terms',
  refundPolicy: 'https://www.paddle.com/legal/refund-policy',
  privacy: 'https://www.paddle.com/legal/privacy',
  buyerSupport: 'https://paddle.net',
} as const;

// ─── Page structure ───────────────────────────────────────────────────────────

export type LegalDoc = 'terms' | 'privacy';

/** A section: `legal.<doc>.<id>.title` and `.p1` … `.p<paragraphs>`; `list` adds a generated list after the text. */
export type LegalSection = { id: string; paragraphs: number; list?: 'dataCategories' | 'processors' | 'paddleLinks' };

export const LEGAL_SECTIONS: Record<LegalDoc, readonly LegalSection[]> = {
  terms: [
    { id: 'who', paragraphs: 3 },
    { id: 'service', paragraphs: 3 },
    { id: 'accounts', paragraphs: 3 },
    { id: 'plans', paragraphs: 5, list: 'paddleLinks' },
    { id: 'data', paragraphs: 3 },
    { id: 'use', paragraphs: 2 },
    { id: 'availability', paragraphs: 3 },
    { id: 'ip', paragraphs: 2 },
    { id: 'liability', paragraphs: 3 },
    { id: 'end', paragraphs: 3 },
    { id: 'consumer', paragraphs: 2 },
    { id: 'law', paragraphs: 2 },
    { id: 'contact', paragraphs: 1 },
  ],
  privacy: [
    { id: 'who', paragraphs: 3 },
    { id: 'data', paragraphs: 1, list: 'dataCategories' },
    { id: 'device', paragraphs: 3 },
    { id: 'purposes', paragraphs: 3 },
    { id: 'automated', paragraphs: 2 },
    { id: 'recipients', paragraphs: 2, list: 'processors' },
    { id: 'transfers', paragraphs: 2 },
    { id: 'retention', paragraphs: 4 },
    { id: 'rights', paragraphs: 4 },
    { id: 'security', paragraphs: 2 },
    { id: 'children', paragraphs: 1 },
    { id: 'processor', paragraphs: 3 },
    { id: 'changes', paragraphs: 2 },
  ],
};

export const LEGAL_ROUTES: Record<LegalDoc, '/terms' | '/privacy'> = { terms: '/terms', privacy: '/privacy' };
