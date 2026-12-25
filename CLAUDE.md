# CLAUDE.md — Horario App

> **READ THIS FIRST at the start of every session.**
> Also read `Claude_changes.md` in parallel for all prior decisions and considerations.
>
> **Also read [`AGENTS.md`](AGENTS.md)** (path: `AGENTS.md` at the repository root). It is the working standard for every agent and person here: the expert standard (research what the best expert would do, reject a choice they could name a reason to reject, state every trade-off), rounds with a test for every task and every round, no tautological tests, verbose diagnostics, the cyclomatic complexity ceiling of 10 (`npm run lint:complexity`), the drift guards, the rounds R0 to R8 and the review roles (`docs/process/REVIEW_ROLES.md`). Where this file and AGENTS.md disagree on how to work, AGENTS.md wins.

---

## 1. Project Purpose

**Horario** (Spanish for "schedule"; shown to users as **Equipara** since CHG-152, the repository and code keep the name Horario) is a production-targeted mobile/web scheduling and shift-optimization app built with Expo (React Native). Its goals:

- Fair, efficient assignment of shifts/turns to workers considering availability, skills, preferences, labor-law constraints, and demand forecasts.
- Real-time staffing gap visibility and revenue-exposure tracking.
- Notifications, analytics, and scalability to multi-tenant enterprise use.

---

## 2. Tech Stack

| Layer | Technology |
|---|---|
| Mobile/Web framework | Expo SDK 58, React Native 0.88.2, React 19.3 |
| Routing | Expo Router 58 (file-based; React Navigation is inside it: `expo-router/react-navigation`, `expo-router/js-tabs`) |
| Language | TypeScript 6.0 (strict) |
| Backend/DB | Supabase (PostgreSQL, RLS, realtime) |
| Local storage | AsyncStorage (RN) / localStorage (web) |
| Secure server actions | Expo Router API routes (`app/api/`) acting as a secure proxy with service-role Supabase key |
| Styling | React Native `StyleSheet` (no external CSS library) |
| Tests | Jest + jest-expo, react-test-renderer |
| Lint | ESLint with eslint-config-expo |
| Icons | @expo/vector-icons + expo-symbols |
| Animations | react-native-reanimated 4 (react-native-worklets), expo-haptics |
| Auto-assign solver | HiGHS via npm `highs` 1.15.3 (MIT, single-threaded WebAssembly, web Worker only) |

---

## 3. Architecture Overview

```
horario-app/
├── app/
│   ├── _layout.tsx             Root layout (Stack navigator)
│   ├── +not-found.tsx          404 fallback
│   ├── (tabs)/
│   │   ├── _layout.tsx         Tab bar layout (Home, Scheduler, Explore)
│   │   ├── index.tsx           Home: this week's numbers, setup checklist, upcoming shifts, staffing gaps
│   │   ├── scheduler.tsx       Scheduling UI, one step at a time (team, templates, demand, roster)
│   │   ├── explore.tsx         Analytics screen (coverage, hours per worker, fairness)
│   │   └── profile.tsx         Plan, locations, account
│   ├── welcome.tsx             Public landing page (signed-out visitors land here)
│   └── api/
│       ├── secure-proxy+api.ts Server-side Expo Router API route (service-role Supabase proxy)
│       └── geo-hint+api.ts     Country hint from the host's IP headers
├── utils/schedulerMetrics.ts   Open-position count (pure function)
├── components/                 Shared UI components
├── constants/Colors.ts         Theme color tokens
├── hooks/                      Custom React hooks (forecast, roster, analytics, wellness, etc.)
├── services/
│   ├── demandForecast.ts       Client-side forecast service (history via secure proxy, fit on the client)
│   ├── forecasting/            Statistical forecaster: models, backtest selection, intervals
│   ├── onboardingProgress.ts   Onboarding fetch/upsert (client-side + secure proxy)
│   └── supabaseClient.ts       Anon Supabase client factory
├── supabase/migrations/        SQL migration files
└── docs/                       Supabase setup + env docs
```

### Data Flow

```
Client (Expo App)
  → services/demandForecast.ts (anon-key or no-key calls)
  → app/api/secure-proxy+api.ts  ← service-role key lives HERE ONLY
  → Supabase (PostgreSQL)
      ├── shifts             (historical shifts for forecasting)
      ├── external_signals   (demand boost signals)
      ├── demand_targets     (AI/manual demand forecasts)
      ├── locations          (confirmed jurisdiction + IANA zone per business location)
      └── onboarding_progress, workers, roster, …

Location setup (components/locations/LocationSetupCard.tsx)
  → GET app/api/geo-hint+api.ts  (echoes validated x-equipara-ip-* headers the Worker sets from Cloudflare's request.cf; all null in local dev)
  + expo-localization device region / time zone
  → suggestion only; the user confirms → upsertLocation (server re-checks the jurisdiction)
```

---

## 4. Current Feature Status

> Rows marked "re-verified" were checked against the code on that date; others may be stale.

| Feature | Status | Notes |
|---|---|---|
| Home dashboard | Working | "This week" numbers, location setup, setup checklist that links to the scheduler step, upcoming shifts, staffing gaps (`hooks/useLiveRosterSummary.ts`, `fetch*` services); a failed load shows an error with retry instead of an empty account — re-verified 2026-11-10 (CHG-095), checked in a browser at 1280 and 390 px |
| Scheduler UI | Working | One step at a time behind a step bar (`components/scheduler/SectionNav.tsx`: team, shift templates, demand, roster; `?section=` deep link, `goToSection` in `useSchedulerHandlers`); data loads from the proxy and survives a reload; first-load / error / truncated notice with retry (`SyncNotice.tsx`); optimistic writes roll back with the server error in the banner; availability takes several weekdays at once — re-verified 2026-11-10 (CHG-095), full flow run in a browser (web only, no device) |
| Worker management (add/view) | Partial | Team import is one all-or-nothing request (`importWorkers`, CHG-100). Persisted through the proxy (`useWorkers`); labor attributes birth date, night worker, weekly-limit opt-out, no fixed hours (`20261020000002_worker_labor_attributes.sql`, `utils/workerLaborValidation.ts`, 13+ and real past date checked server-side) — re-verified 2026-10-20. Remove (two-tap) and Edit (loads the row into the form, sends `ifUpdatedAt`, CHG-098) in the UI. Former staff (CHG-110, Pablo's decision): removing a person who has worked shifts archives them (`workers.archived_at`, `remove_worker()` under the roster lock, migration `20261130000115`): past shifts kept (Peru keeps attendance records 5 years; forecast and posting habit read them), upcoming shifts removed, availability deleted, days off kept; a person with no shifts is deleted. Former staff are not counted in the people limit, cannot get shifts (trigger `roster_worker_active`), show "(former)" in Analytics; "Former staff" list with Restore (`restoreWorker`, people limit applies). Worker switches pass `aria-checked` / `aria-label`. Hourly pay (`workers.hourly_rate`, CHG-124, `utils/workerPay.ts`): optional, managers only (`listWorkers` sends null to a member) |
| Staff screens | Working | A member (`whoAmI` `canManage` false) gets `components/staff/StaffHome.tsx` and `StaffSchedule.tsx` instead of the manager's Home and Scheduler: own shifts, the published team week, own recorded times, nothing that writes (CHG-164). Unknown role: the manager's screen — added 2026-12-25 |
| Planning week and changing a person | Working | Roster step: one week picker (`WeekPicker`, `hooks/usePlanningWeek.ts`, `utils/planningWeek.ts`) drives the cards, list, calendar and form date; opens on the earliest week with upcoming drafts, else next week from Thursday on (CHG-157). "Change person" on a listed shift lists who can take it by auto-assign's own rules (`services/replacements.ts`, CHG-158) — added 2026-12-25 |
| Public holidays | Peru only | `HolidayRule` in a labor pack (`services/labor/holidays.ts`, CHG-160): named in the calendar, 2× in the rules panel and labor cost; Peru's 16 for 2024 to 2027. `holidayListEnding` in the drift monitor lists a pack whose list runs out — added 2026-12-25 |
| Shift template management | Working | Persisted through the proxy (`useShiftTemplates`: load / add / update / remove, paged, rollback); delete refused with 409 while roster shifts use it; Edit loads the row into the form and sends `ifUpdatedAt` (CHG-098) |
| Roster (shift assignment) | Working | Persisted through the proxy (`useRoster`: load / add / update / status / notify / remove, paged); a status change clears `notified`, notify needs Published (409); one row per (account, date, worker, template) (`20261021000001_roster_unique_slot.sql`, 409 on duplicate); Publish / Unpublish / Notify / Remove buttons on each row — re-verified 2026-10-21 (CHG-088). `addRosterShifts` adds a batch of new shifts all or none (auto-assign apply, CHG-098); with `countAutoAssign` the run is counted in the same transaction (CHG-101). The database refuses a shift that overlaps another shift of the same worker (409, CHG-101). The "Mark as told" button sets the `notified` flag only and says so; nothing is sent (CHG-096). Publish / unpublish a whole week in one request (`setShiftsStatus` → `set_roster_status()`, all or none, location lock applies; migration `20261130000114`), "Publish N draft shifts" asks first when the week has labor-rule findings (also the single Publish). "Share week" builds a text of the published week (`utils/weekShare.ts`) for the share sheet / WhatsApp link / copy / print (CHG-110). A roster location must be '' or one of the account's locations (CHG-109) |
| Availability tracking | Working | Persisted through the proxy (`worker_availability`, via `useWorkers` add / remove slot), validated by `utils/schedulingValidation.ts` on both sides — re-verified 2026-10-21 (CHG-088). Several days are one request (`addAvailabilitySlots`, CHG-109); the server refuses a slot that overlaps another slot of the same worker on the same weekday (trigger `worker_availability_no_overlap`, 409; an end at or before the start runs past midnight; touching slots allowed; migration `20261130000116`, CHG-110) |
| Demand forecasting | Working | Statistical forecaster fitted in the client (`services/forecasting/`): seasonal naive, weekday profile with recency weighting, Holt-Winters (additive weekly season, damped trend), and the equal-weight combination of weekday profile, Theta (M4 benchmark: SES with drift on the seasonally adjusted series) and Holt-Winters (CHG-136; Theta alone as a candidate made out-of-sample MASE worse and is not one); chosen per role by rolling-origin backtest on MASE vs. seasonal naive (a more complex model must be 2 % better); interval bounds are split-conformal order statistics of the backtest errors, newer origins weighted more (half-life 4 origins, CHG-114); `required` = forecast at the service level (default P80), to the nearest person (`plannedHeadcount`, CHG-114). A recent lasting jump in demand is found on weekly totals and the history before it is scaled to the new level, in the final fit and at every backtest origin (`changePoint.ts`, CHG-116). Out-of-sample evaluation of the whole pipeline: `services/forecasting/evaluation.ts`, `npm run eval:forecast` (simulated businesses with known truth + UCI Bike Sharing; CI job `evaluation`): 80 % intervals hold 83–88 % out of sample, 76–77 % after a sudden level shift; from 2 weeks after a jump the plan covers 80 % of days or more (CHG-116). The Demand step shows each role's forecast checked on the last 8 weeks it had not seen (error per day, plan coverage, MASE vs naive, range coverage) and a day-by-day chart against the plan (`recentCheck.ts`, `ForecastCheck.tsx`, CHG-118); the backtest MASE is labelled optimistic. Ablation table (CHG-143, `scripts/eval/ablation.eval.test.ts`): each component removed in turn with paired stratified bootstrap intervals; the gate fails a component that is better removed on every row measured; adaptive conformal inference was tried and rejected (no gain in weeks 0–1 after a jump, more over-staffing after). Proxy only pages history (`forecastHistory`, `listForecastSignals`). External API (EXPO_PUBLIC_FORECAST_API_URL) optional, tried first — added 2026-10-20 (CHG-086) |
| Demand target overrides | Working | Persisted via proxy: `loadTargets` returns overrides only (paged, date / role filters), `upsertTargets` writes validated override rows, `deleteDemandTarget` (manager only, 404 when none); `useDemandForecast.removeOverride` rolls back on failure. Two-tap Remove on override rows (CHG-098) |
| Open positions (was uncovered loss) | Working | CHG-147 (Pablo's decision 2026-12-18): Analytics and the Demand step count demand positions with nobody published (`countUncoveredPositions`, one shift = one person, as `utils/staffingGaps.ts`). Money only once a manager enters what one open position costs, in the one currency of the account's locations (`account_settings`, `utils/uncoveredValue.ts`, `UncoveredPositionsCard`); before CHG-147 it was positions × a fixed 325 in dollars |
| Onboarding checklist | Working | Persisted to Supabase via proxy |
| Session wellness prompts | Working | In-memory, no persistence |
| Posting habit, milestones, personalized actions, invite | Partial | On Home. Posting habit (CHG-106): weeks whose schedule was published at least N days ahead (N = 7, or the law's notice when longer; a fair-workweek notice is named, not imposed), from `roster.published_at` set by the database (`utils/postingHabit.ts`, `hooks/usePostingHabit.ts`, `components/StreakCounter.tsx`); a new account's first schedule is not counted (CHG-161); milestones from stored data (`ProfileAchievements`); both can be hidden on the device (`useHiddenCard`). No points, no leaderboards, nothing scores staff. Personalized actions are built from stored data; invite code lives on the device only and joins no one. The team code says joining is not built yet (CHG-110) |
| Team import and days off | Working | `components/scheduler/TeamTools.tsx`: CSV import / export saved through the proxy; days off stored in `worker_time_off` through the proxy (`hooks/useTimeOff.ts`), respected by auto-assign as a hard rule of both engines per date (`AssignmentInput.daysOff`, `fetchDaysOffOn`; a failed read stops the run, CHG-108) — CHG-098. A day off carries its client id; the device-to-server migration is one request (`importTimeOff`) (CHG-110) |
| Playbooks, advanced controls, POS upload | Working | Templates step: `PlaybookLibrary` saves real templates. Roster step: `AdvancedControls` limits merge into auto-assign once changed. Demand step: `PosUploadSection` + `ForecastEnhancementsCard` — CHG-097. CHG-110: "Import all" is one request (`addShiftTemplates` → `add_shift_templates()`, all or none, duplicates by name / role / hours skipped under a per-account lock). Advanced Controls keeps only minimum rest and maximum weekly hours, saved per location as overrides (stricter than the law only, else explained); collapsed sections are not rendered (they blocked clicks on web). POS upload goes through the shared proxy helper; forecast and POS upload show a Pro-only notice below Pro (`useProLocks`, `ProOnlyNotice`); the sales card is "Sales-adjusted forecast" with the number of sales days |
| Shift messages | Partial (manual send) | Outbox (CHG-111, Pablo's pick "WhatsApp link, then API"): `message_outbox` filled by roster triggers in the same transaction as every publish / change / unpublish (one message per person and ISO week, dedupe key); "Send on WhatsApp" opens a prefilled wa.me link, then `confirmMessageSent` → `mark_outbox_sent()` marks it sent and the shifts told in one transaction; "Messages to send (N)" on the roster step. Workers have optional `phone` (E.164) / `email`. Dispatcher (`server/messaging/`, `claim_outbox` with SKIP LOCKED, backoff, idempotency) and WhatsApp Cloud API / Resend providers exist but are off and not scheduled. Old `shift_messages` copied in, kept read-only. Docs `docs/architecture/features/message-outbox.md` |
| Labor cost | Working (estimate) | CHG-124: `services/labor/laborCost.ts`, `components/scheduler/LaborCostCard.tsx` on the roster step, managers only: the visible Monday–Sunday week's base pay (hours × hourly rate) plus premiums the labor engine prices (overtime bands, multiplier findings, fixed premiums), one total per pack currency (soles in Peru). Lists people without a rate, premium hours without a price (Peru / Mexico daily overtime, Poland night premium on the minimum wage) and shifts it cannot cost. No employer contributions, gratificaciones or CTS. Beside it, staffing against demand (CHG-142, `utils/demandFit.ts`, `DemandFitCard`): shifts above the stored demand with the least hours they take, positions still open, shifts with no demand stored |
| Analytics insights | Working | `components/analytics/InsightsPanel.tsx`: recommendations, capacity outlook, demand this week from stored roster, workers and targets — CHG-097 |
| Plans and limits | Working (checkout built, off until Paddle keys are set) | Gratis / Esencial / Pro per location (`constants/pricing.ts`, from the product research). The server decides the plan on every gated request (`server/plans.ts`): highest active row of `account_entitlements` (trial, tester, comp, paddle) or an active `subscriptions` row, else Gratis; a new account gets one 14-day Pro trial. Enforced in the proxy at the action's first database request (`gatedClient`): people limit (10 / 40 / none, former staff not counted; over the limit every scheduling write except deletes is 402, and the Scheduler says so up front, `PlanLimitNotice`), locations (1 / 1 / none, or the grant's `location_quota`; over it only the locations beyond the plan are locked, the oldest by `created_at` stay usable, CHG-109; `getSubscription` returns `lockedLocationIds` so the picker and Profile mark them, CHG-110), a plan that cannot be read refuses gated writes with 503 (deletes stay open), 1 auto-filled week a month on Gratis (`consume_auto_assign`; one run fills the chosen date's Monday–Sunday week from today on, and on a limited plan the proxy and `apply_auto_assign` refuse a counted batch that spans two weeks, CHG-108), forecast and sales upload Pro only. Plans screen `components/PricingModal.tsx` (Profile, upgrade banner); tester access on `/admin` for `HORARIO_PLATFORM_ADMIN_USER_IDS` — added 2026-11-11 (CHG-099). Paid plans (CHG-104): Paddle as merchant of record; `createCheckoutSession` (plan price × locations, signed account reference in `custom_data`) → `/pay` (Paddle.js overlay) → signed webhook `app/api/paddle-webhook+api.ts` → `apply_paddle_subscription()` → `subscriptions` row, read by `server/plans.ts` (active / trialing, past_due for 14 days, `quantity` = paid locations); `changeSubscription` (prorated), `createBillingPortalSession`, `cancelSubscription` (end of period) in `server/billing.ts`; iOS shows no buy button. On a plan with a monthly auto-schedule limit every `addRosterShifts` batch is counted. Switch-on steps: `docs/manual-setup/SETUP_PADDLE.md`, catalog script `scripts/paddle/setup.js` |
| Real-use walkthrough (CHG-156) | Done 2026-12-25 | Manager and staff logins on a local stack (`HORARIO_DEV_ROLE=member`); fixes listed in CHG-156; staff see no setup, plan or location controls on Home / Profile (`homeSections`, `LocationsManager readOnly`) |
| Observability | Working (no error tracker yet) | CHG-123: `server/observability.ts` (`serverLog`): one JSON line per log, request id (`X-Request-Id`, also in 5xx bodies), action and pseudonymous account / user on every line of a request (AsyncLocalStorage), one `proxy.request` line per request. App events go to `app_events` through the proxy action `logEvents` (`services/eventSink.ts`, `server/appEvents.ts`, migration `20261207000121`), including `solver_run` and `forecast_checked`. Client crashes (render, uncaught, unhandled rejection) are `client_error` events (`services/errorReporting.ts`, masked message, first frame, one per distinct error, 20 per session, CHG-137). The client checks each event against the server's rules first (`utils/appEventRules.ts`) because one refused event loses its whole batch; before CHG-137 phone ids and the `isFirst` / `successCount` / `templateCount` props made the server refuse batches. Platform health (CHG-138): SQL `ops_health(p_days)` (migration `20261212000126`, service role only), proxy action `adminOpsHealth` (platform admins), card on `/admin` with alerts from `server/opsHealth.ts` `HEALTH_RULES` (solver failures, solver p95, forecast coverage, crash spread, minutes to first published shift), each with a minimum sample; shown on the page, not sent. Queries and field list: `docs/architecture/features/observability.md`. Not built: source-mapped error tracker, pushed alerts, purge schedule |
| Push notifications | Missing | No push; messages go through the outbox (WhatsApp link sent by the manager) |
| Authentication | Working | Clerk sign-in; API routes verify Clerk session JWTs and fail closed (`server/proxyAuth.ts`) — re-verified 2026-10-18. CHG-146: the session is checked before the body is read, bodies capped at 1 MiB (413, `readJsonBody` in `server/http.ts`), JWKS fetched with a 5 s timeout, refetched for an unknown `kid` at most every 30 s, one shared fetch; CORS sends no Allow-Origin for a refused origin |
| Permissions (manager vs member) | Working | `canManage` = personal account, or org role `admin` / `org:admin`. Manager-only (`MANAGER_ACTIONS` in `app/api/secure-proxy+api.ts`, 403 for a member): every scheduling write (workers incl. labor attributes, availability, templates, roster upsert / status / notify / delete, demand overrides, POS upload), locations, billing. Members: every read, `forecast` (model rows stored only for a manager), their own onboarding and usage count. `whoAmI` (CHG-111) gives the client the role and linked person; the Hours card and request decisions use it, other write controls stay visible and show the 403 text. Members: their own requests, their own attendance, coworkers' days off without the reason — added 2026-10-21 (CHG-091). Reversible decision |
| Real-time updates | Missing | No Supabase realtime subscriptions |
| Shift optimization algorithm | Working (web) / Partial (native) | Web: exact ILP (`services/optimizer/`, HiGHS 1.15 WASM, single-threaded) in a Web Worker, lexicographic coverage → fairness → continuity, 2 s budget, compared with the greedy and never worse; reports the coverage stage's MIP dual bound as `coverageBound`, shown to managers under the gaps as proof that no legal schedule fills more (CHG-113); falls back to the greedy on no Worker / WASM failure / timeout (CHG-085). Native: greedy + 2-opt only (`services/shiftAssigner.ts`, no WebAssembly in Hermes). Both overnight-aware, IANA time zone, elapsed-time hours and rest, every shortfall reported with a reason — added 2026-10-20 (CHG-085). Asserted in Chromium in CI (CHG-119: exact engine, optimal, 168 ms solve, 0.67 s end to end); native greedy evens hours with moves and swaps (CHG-121) |
| Analytics screen | Working | `explore.tsx` + `hooks/useAnalytics.ts`: coverage per date and role against demand ("—" when no demand exists), draft / published counts, hours per worker (overnight shifts counted), fairness (needs two workers), open positions (money only from the business's own value, CHG-147). Period filter: this week / last 4 weeks / all dates (CHG-098). The tab's hooks share list reads started in the same React commit (`services/readCoalescer.ts`, CHG-142): 10 requests per visit, was 26 |
| Attendance and hours | Working (manager-recorded) | CHG-111, migrations `20261130000117` / `20261130000120`: `attendance` + `attendance_history` written only by SQL functions with the database clock (`attendance_clock_in` / `_out` / `correct`), one open entry per person, clock-in only for a shift dated yesterday..today (business zone), planned start / end snapshotted at clock-in, corrections need a reason and `ifUpdatedAt`; a shift with clock-ins cannot be deleted or moved; `purge_attendance` (≥ 5 years, DS 004-2006-TR) exists, not scheduled. Clock in / out on roster rows, Attendance card; Analytics Hours card (managers only): planned vs clocked, late arrivals, CSV. Members see only their own entries. No self clock (PIN) yet. Docs `docs/architecture/features/attendance-and-hours.md` |
| Staff requests | Working | CHG-111, migrations `20261130000118` / `20261130000120`: `workers.user_id` via "This is me" claim the manager confirms; time-off requests (approve writes days off; shifts on those days: keep, or remove future ones without clock-ins); swaps / give-aways (coworker accepts, manager approves after a labor-rule check in the panel; the SQL re-checks role, day off, overlap, unchanged shift under the roster lock). `whoAmI` returns role and linked person. Lock order: roster, then staff requests. Docs `docs/architecture/features/staff-requests.md` |
| Terms and Privacy | Draft | `/terms`, `/privacy` (en, es), public; facts to fill and `LEGAL_REVIEWED` in `constants/legal.ts` (banner until reviewed); `app/__tests__/legal.test.tsx` fails when a migration adds a table without a privacy entry. Lawyer's checklist `docs/legal/README.md` (CHG-111) |
| Public landing page | Working | `app/welcome.tsx` (`landing.*`, en + es): signed-out visitors land here; plans read `constants/pricing.ts`; states what is not built yet. Copy rules and evidence: `/mnt/project-files/marketing/` (no unbacked claims; `app/__tests__/welcome.test.tsx` bans "cancel anytime", "most popular" and similar). Sign-in / sign-up text comes from the translations — added 2026-11-21 (CHG-105) |
| Guided tour | Working | Three guides (overview, scheduler, analytics) chosen in a picker (`contexts/WelcomeTourContext.tsx`, `components/TourSpotlight.tsx`, `components/TourStep.tsx`): a non-blocking card docked at the bottom, a ring measured from the live target, navigation to each step's route and scheduler step; no step blocks on an action — rebuilt 2026-11-10 (CHG-095) |
| Labor-law constraint engine | Partial | Rule engine + jurisdiction packs (`services/labor/`). Scheduler shows findings for the visible roster week, grouped by verdict with citations and per-shift markers (`hooks/useCompliance.ts`, `components/scheduler/CompliancePanel.tsx`); a shift uses its roster entry's location, else the account's only location, else a set-up prompt. Auto-assign merges the location's legal hard limits with business limits and uses its IANA zone (`utils/autoAssignSettings.ts`) — re-verified 2026-10-20. Since CHG-125 both auto-assign engines also hold the weekly rest (`weeklyRestHours`, where missing it is a violation: EU 35 h, Peru, Mexico, Brazil 24 h…) and Brazil's whole days off (`weeklyRestDays`), checked as the engine checks them; a gap they leave open says `weekly_rest`. Since CHG-127 both also hold overtime caps where the panel calls breaking them a violation (Mexico: 4 h a day by shift kind, 4 days and 9 to 12 h a week, dated; Brazil: 2 h a day with the 52.5-minute night hour), reason `overtime`; they never plan the LFT 68 hours above Mexico's weekly cap. Since CHG-128 a template can plan one break (minutes, start, paid or unpaid; `utils/shiftBreak.ts`): the panel, labor cost and both auto-assign engines count an unpaid break out of the hours worked and a paid one in, and the break rules see it. Still not held by auto-assign: the break rules themselves (a template without a break is assigned as before and the panel warns), daily span (Alberta), night duty (Netherlands). Location overrides (`services/labor/overrides.ts`: rest minimum, daily / weekly maximum, break minutes) must be stricter than the pack on save (400 otherwise) and are applied stricter-wins in `evaluateShifts` (`EvaluationContext.overrides`) and `legalConstraintsFor`; a shift inside a spring-forward gap moves after the gap with its wall-clock length, as in the assigner (`zonedShiftSpan`) — added 2026-10-21 (CHG-089). No consent, publish time or school days fed to the engine yet (template breaks are, CHG-128). CHG-099: Mexico weekly overtime (`weeklyOvertimeMax`, dated caps from the 2026 reform), Poland night window, Washington and Illinois state packs, BC split-shift span, Alberta pack (`CA-AB`); a stored location whose place now resolves to another pack shows a re-confirm notice on Profile (`locationNeedsReconfirm`), its jurisdiction is never changed for the user |
| Business locations / jurisdiction | Working | `locations` table + `listLocations` / `upsertLocation` / `deleteLocation` (admin) proxy actions; country detected from IP (`/api/geo-hint`) and device, always confirmed by the user; setup card on Home until a location exists, management on Profile — added 2026-10-20 (CHG-076). Change history: `location_history`, written by a trigger on every insert / update / delete (who, when, old / new jurisdiction, zone, industry, headcount, overrides); deletes go through `delete_location()` to record the actor; `listLocationHistory` proxy action; read-only list in the Profile LocationsManager — added 2026-10-21 (CHG-089) |
| Multi-tenant support | Working | Tenant = Clerk org id, else user id; enforced in the proxy and by RLS (`20261018000001_tenant_isolation.sql`) — re-verified 2026-10-18 |
| Date/time picker components | Missing | Raw text inputs only |
| Error boundaries | Partial | ErrorBoundary used in `app/_layout.tsx` and some screens |
| CI/CD pipeline | Working | `ci.yml` (typecheck, lint, tests, web export, local-Supabase RLS + isolation tests, Playwright browser tests, forecast evaluation and solver benchmark, mutation score, run only when the change can move the score, on a PR its changes and on main everything since the last green commit, `scripts/ci/mutationScope.js`, CHG-130 / CHG-133; node_modules restored from the Actions cache by `.github/actions/node-deps` (exact lockfile key, deploy.yml keeps a clean `npm ci`); every job has a timeout, guarded with the other runner-time rules by `scripts/__tests__/workflowBudget.test.ts`, CHG-133); `security.yml` (CodeQL, gitleaks, CHG-115); `migrate.yml` (dev on merge, prod manual); `deploy.yml` off until `HORARIO_DEPLOY_ENABLED` (no deployment exists yet; host Cloudflare Workers, Worker `equipara` in account `horario`: `wrangler.jsonc`, `worker/`, versions uploaded and checked before `versions deploy`, CHG-165; the product's domains equipara.app and equipara.dev were bought 2026-12-12 on Cloudflare, DNSSEC on, equipara.dev redirects and sends no mail, owner steps `docs/manual-setup/SETUP_DOMAINS.md`; horario.app, equipara.com and horario-app.vercel.app are others' and `check-env` refuses them, CHG-152; first-deploy order and the Mac paste block in `docs/manual-setup/DEPLOY_PRODUCTION.md`, `scripts/deploy/deploy-interactive.sh`, CHG-135); weekly `labor-drift.yml` and `mutation-core.yml` each open or update one `scheduled-check` issue when they fail and close it when they pass (`scripts/ci/checkIssue.js`, CHG-132) |
| EAS build config | Partial | `eas.json` exists; not re-verified |

---

## 5. Database Schema (Supabase)

### Tables that exist (via migrations; every one has `account_id` and the tenant RLS policy):
- `shifts` — historical shift data (date, role, worker_id, hours)
- `external_signals` — demand boost signals (date, role, signal_type, weight)
- `demand_targets` — model/override demand forecasts (date, role, required, source, …)
- `onboarding_progress` — account-level onboarding flags
- `workers`, `worker_availability`, `shift_templates`, `roster` — core scheduling data. `roster` has the unique index `roster_account_slot_key` (account_id, date, worker_id, template_id) (`20261021000001_roster_unique_slot.sql`; required since `20261021000091_audit_and_slot_guards.sql`: `private.ensure_roster_slot_key()` creates it, or raises so the push fails when duplicates exist). `upsertRosterShift` ignores a client `notified`: new shifts are stored false, an edit keeps the stored value and clears it when date, worker, template or status change (CHG-091)
- `roster.published_at` — when the shift's status last became Published; set and kept by trigger `roster_published_at` (`20261123000108`), never by a client; cleared on Draft. Rows published before it got their `updated_at` (never earlier than the real time).
- `worker_time_off` — one-off days a worker cannot work, unique (worker_id, date) (`20261113000103`). View `forecast_shift_history` (`20261113000104`, service role only): `shifts` plus Published roster shifts on dates without imported rows; the forecast reads it (CHG-098).
- `shift_templates.break_minutes`, `break_start`, `break_paid` (CHG-128, `20261211000124`): 0 with no start, or 1..240 minutes starting inside the shift and ending before it ends (check `shift_templates_break_inside`, written out because the proxy's role cannot run functions in `private`); `add_shift_templates()` stores them. An edit that names no break keeps the stored one.
- `workers.hourly_rate` (CHG-124, `20261207000122`): numeric(10,2), null or 0..1,000,000, the work location's currency; managers only.
- `app_events` (CHG-123, `20261207000121`): app events, the user as a pseudonym, written only by the proxy (`logEvents`), tenant RLS SELECT, `purge_app_events()` (13 months, not scheduled).
- `usage_limits`, `pos_sales`, `subscriptions`, `referrals`, `referral_redemptions`, `shift_messages`. `subscriptions.tier` is `gratis` / `esencial` / `pro` (CHG-099). `usage_limits.auto_assign_month` / `auto_assign_month_count` hold the per-month auto-schedule count; `consume_auto_assign(user, account, limit)` checks and counts atomically (returns -1 when the limit is reached).
- Functions and triggers for simultaneous requests (CHG-100): `insert_within_limit(table, account, limit, rows)` (workers and locations: per-account lock, count, insert one row or a whole batch, service role only; `20261111000101`); triggers `demand_targets_keep_override` (a model row never replaces an override) and `onboarding_progress_keep_done` (a finished step stays finished) (`20261111000102`). Roster (CHG-101, `20261118000105`): trigger `roster_no_overlap` (per-account lock, then refuses with 23P01 a new or moved shift that overlaps another shift of the same worker, in the templates' wall-clock times; the proxy answers 409); `apply_auto_assign(user, account, limit, rows)` counts an auto-schedule run and inserts its shifts in one transaction (service role only; `addRosterShifts` with `countAutoAssign: true`); since `20261125000110` (CHG-108) it takes 1 to 1000 shifts and, with a limit, refuses (22023) a batch whose dates fall in more than one ISO week. Templates (CHG-102, `20261121000106`): trigger `template_times_no_overlap` refuses (23P01, 409) a time edit that would put someone with that template on two shifts at once from yesterday on; template times must be 00:00–23:59.
- Paddle (CHG-104, `20261122000107_paddle_billing.sql`): `subscriptions` gains `paddle_customer_id`, `paddle_subscription_id` (unique), `paddle_price_id`, `quantity`, `past_due_since`, `paddle_occurred_at`, status `paused`, provider `paddle`. `paddle_events` (event id primary key, payload, outcome applied / stale / unmatched / second_subscription / recorded): written only by `apply_paddle_subscription()` and `record_paddle_event()` (SECURITY DEFINER, service role only); the service role can read, not edit or delete it. Deliveries for one subscription run one at a time: both functions take a per-subscription advisory lock before reading, then the account lock (`20261125000109`, CHG-107; race tested with two real connections in `server/__tests__/paddleRace.integration.test.ts`, which needs `SUPABASE_TEST_DB_URL`).
- `account_entitlements` — who has which plan, from when to when, from which source and why (`20261111000099_plans_entitlements.sql`). Written by the service role only; a row is never edited or deleted, only revoked once (trigger `account_entitlements_guard`), so the table is its own audit log. One `trial` row per account (unique index). Tenant RLS SELECT.
- `account_settings` (CHG-147, `20261219000127`): one row per account, the value of one open position and its currency (both null or both set), `updated_by`; written only by the proxy (`setUncoveredPositionValue`, managers, `server/accountSettings.ts`), which requires the currency of every location of the account; tenant RLS SELECT.
- `locations` — business locations: country / region / city codes, confirmed `jurisdiction_code` (from `services/labor/jurisdictions.ts`), IANA `time_zone`, `industry`, `employer_headcount`, `locations_count`, `detected_hint`, `overrides`, `confirmed_by` / `confirmed_at` (`20261020000001_locations.sql`). Law follows the work location: the jurisdiction is stored here, never per user or device. `time_zone` must be a local zone of the country (`zoneFitsCountry`, never UTC; CHG-093). `overrides` is an array of typed stricter-only limits (`services/labor/overrides.ts`).
- `location_history` — audit log of `locations` (`20261021000089_location_history.sql`): written only by the `locations_history` trigger (SECURITY DEFINER); `changed_by` = transaction setting `horario.actor` (set by `delete_location()`), else `confirmed_by`. anon / authenticated / service_role cannot insert, update or delete it (DELETE revoked from service_role in `20261021000091`); rows go only through `purge_location_history(p_older_than)` (SECURITY DEFINER, service_role only, age ≥ 2 years); tenant RLS SELECT.

### Tables that need to be created:
- `accounts` — tenant accounts (today the tenant is the Clerk org / user id)

---

## 6. Coding Standards

### General
- **TypeScript strict mode** — never use `any` without explicit justification.
- **Functional components only** — no class components.
- **No vibe-coding** — read files before changing them; no speculation.
- **Minimal surface area** — don't add features, abstractions, or helpers not needed for the current task.
- **TDD preferred** — write or update tests before or alongside implementation.

### React / React Native
- Use `useMemo`/`useCallback` for expensive computations or stable references passed as props.
- Prefer controlled inputs; avoid uncontrolled refs for form state.
- All interactive elements must have `accessibilityRole`, `accessibilityLabel`, and `accessibilityHint`.
- Use `ThemedText` and `ThemedView` instead of raw `Text`/`View` for theming consistency.
- Avoid anonymous inline styles; use `StyleSheet.create`.
- Checkable state on web: pass `aria-checked` (radios, checkboxes, switches). react-native-web 0.20 drops `accessibilityState` except `disabled`. Wrap radios in a labelled `accessibilityRole="radiogroup"`.
- Every literal `t('…')` key must exist in `locales/en.ts` (`t()` returns `''` for a missing key; `hooks/__tests__/localeKeys.test.ts` enforces it).
- Teal text and icons use `colors.tintText` / `brand.primaryDark` (#0F766E). `brand.primary` / `colors.tint` (#0D9488) is for fills and borders only (3.74:1 as text). White text sits on `brand.primaryDark`, not on `brand.primary`. Amber text uses `brand.accentText` (#B45309); `brand.accentDark` (#D97706) is for fills only (CHG-162). No `accessibilityRole` on a `Switch` or `TextInput` (RNW already renders the right role; a second one nests controls). A button whose `accessibilityLabel` is a separate translation passes it through `labelInName(visible, label)` (`utils/labelInName.ts`, WCAG 2.5.3, CHG-163); `TextActionButton` does it for its callers. A CSV a person can open in a spreadsheet goes through `csvCell` (`utils/csv.ts`, formula guard).
- Web pages are rendered to HTML at build time: text from the clock, time zone or browser locale renders after mount (`useHasMounted`), or hydration fails (React #418).
- Every route screen renders `<PageTitle title=… />` (document `<title>`).

### Security
- **Service-role key NEVER leaves the server** (`app/api/secure-proxy+api.ts`).
- All write operations to Supabase must go through the secure proxy.
- A new proxy write action that changes scheduling data goes in `SCHEDULING_WRITE_ACTIONS` (manager-only, and plan-gated: refused over the plan's people limit unless its name starts with `delete`). A Pro-only action goes in `PRO_ACTIONS` (`server/plans.ts`). The client never decides a plan; `server/__tests__/memberPermissions.test.ts` fails until every dispatch case is classified.
- Validate all user inputs on both client and server.
- Never store secrets in `EXPO_PUBLIC_*` env vars.
- Sanitize all form data before constructing Supabase queries.
- RLS policies must be active on all tables. `supabase/tests/database/catalog_privileges.test.sql` (CHG-134) checks the whole catalog: RLS on every public table, no privilege for anon, only SELECT for authenticated and only with the tenant read policy, views `security_invoker`, SECURITY DEFINER functions closed to anon / authenticated with a pinned `search_path`, no sequence grants. Since `20261212000125` a new public table or sequence starts with no grant to anon or authenticated: a new table's migration enables RLS, adds the tenant policy and grants SELECT to authenticated itself.

### Concurrency (CHG-100)
- Two requests of the proxy are two database transactions. A rule that depends on other rows ("at most N", "only if unchanged", "not while X exists") is enforced in one statement or one SQL function, never by a read followed by a write.
- A count limit: `insert_within_limit` (per-account `pg_advisory_xact_lock`, count, insert). A plan limit on a new table goes through `insertWithinLimit` in `server/plans.ts`.
- "One per X": a unique index and `ON CONFLICT` (or handle 23505), never select-then-insert.
- An edit form sends the row's `updatedAt` exactly as received (`ifUpdatedAt`), and the server compares it inside the UPDATE (409 when changed, 404 when deleted). Never pass it through `Date`.
- Several rows that belong together are one request (a bulk insert or one SQL function), never a loop of single-row calls.
- A create carries a client id that is kept until the save succeeds, so a retry after a lost answer is the same row. After a failed write the list reloads.
- A rule of the row itself that every writer must respect is a trigger (`demand_targets_keep_override`, `onboarding_progress_keep_done`).
- A trigger's message reaches the user only when the proxy recognises its first words (`dbFailure`); a new trigger sentence is added there.
- A count and the write it pays for are one SQL function (`apply_auto_assign`), never "count, then save" in two requests. A rule between rows of one account (no overlapping shifts) is a trigger that takes the account's advisory lock before it reads.

### Performance
- Pagination / limit all Supabase list queries (default: 500 max).
- Use `Promise.all` for parallel independent fetches.
- Guard async state updates with request-ID refs (see `useDemandForecast.ts` pattern).
- Memoize derived computations with `useMemo`.

### Naming Conventions
- Files: `camelCase.ts` / `PascalCase.tsx` for components.
- Types/interfaces: `PascalCase`.
- Constants: `SCREAMING_SNAKE_CASE`.
- Hooks: `useCamelCase`.
- DB columns: `snake_case` (Supabase convention).
- TypeScript types: `camelCase` for properties (mapped from DB `snake_case`).

---

## 7. Testing Strategy

- **Unit tests**: Pure functions (metrics, validators, utils) — co-located in `__tests__/`.
- **Component tests**: Use `react-test-renderer` + `act` for async flows.
- **Integration tests**: Key hook interactions mocking the secure proxy fetch.
- **Browser tests**: Playwright specs in `e2e/` (CHG-098); `e2e/sweep.spec.ts` (CHG-110, opt-in `HORARIO_SWEEP=1`, fresh tenant) presses every visible control on 14 pages and fails on page errors, console errors, 5xx, the error boundary or a switch without state; `e2e/flows.spec.ts` (CHG-109) simulates first setup and daily / weekly / monthly use across every tab, opt-in with `HORARIO_FLOW_SIM=1` and a fresh `HORARIO_DEV_ACCOUNT_ID` starting `sim-` (it ends the trial). `e2e/ux-walkthrough.spec.ts` (CHG-161) repeats the UX walkthrough and keeps its pictures (CI artifact `ux-pictures`). The `e2e` CI job runs the other specs against a dev server with the local auth bypass and a local Supabase; it does not set `HORARIO_FLOW_SIM` or `HORARIO_SWEEP`, so the flow simulation and the sweep run only by hand or in the daily QA run (CHG-140). The sweep takes well over an hour; use `SWEEP_PAGES` to run part of it. Locally: `npx playwright test --trace off` with the dev server and Supabase running. Each run names its rows uniquely; no retries.
- **Evaluation** (CHG-113, CHG-117): `npm run eval:forecast` (forecast accuracy and calibration out of sample, against seasonal naive and the M4 benchmarks Theta, Comb and an equal-weight combination of the three pre-CHG-136 candidates, gated within 10 % of the best, each row's difference from the best with a 95 % bootstrap interval, CHG-143; `scripts/eval/results/forecast.json`; ablation table `scripts/eval/results/ablation.json`; `EVAL_SEED_OFFSET=100 EVAL_SEEDS=36` confirms a change on seeds it was not chosen on, report in a new private temp folder), `npm run bench:assign` (`BENCH_SIZES=10,50`); CI job `evaluation` keeps both reports as artifacts.
- **Six-hourly QA rounds** (CHG-153, `docs/qa/ROUNDS.md`): `npm run qa:ml-round` scores the forecaster and the solver on fresh seeds against the claims in `scripts/qa/ledger.ts` (preregistered, pooled over rounds, ledger in `/mnt/project-files/qa/rounds/`); `e2e/explore.spec.ts` (opt-in `HORARIO_EXPLORE=1`) walks the app with hostile input and checks every step, with a planted canary; it also runs an axe-core WCAG A / AA scan at the end of every visit (CHG-162). Server calls that never reach the server show `errors.networkError` (`fetchOrNetworkError`), never the browser's text.
- **Mutation testing** (CHG-115): `npm run test:mutation` (Stryker on the forecasting, evaluation and metric modules, floor 80 % in `stryker.config.json`, 84 % measured; CI job `mutation`, which on a PR runs only when a changed file is loaded by the mutated modules' tests or configures the run, always on main, CHG-130). `npm run test:mutation:core` (CHG-121): the labor engine, location overrides, the assigner's legal constraints and the greedy assigner, about 2,800 mutants (about 3.7 h on one runner), floor in `stryker.core.config.json`; the weekly workflow `mutation-core.yml` runs it as 9 shards, each estimated under 60 minutes from measured minutes per line range (CHG-150, CHG-151; `scripts/ci/mutationShards.js`, `stryker.core.shard.config.mjs`, `MUTATION_SHARD=i`) and scores them together (CHG-144). Security CI: `.github/workflows/security.yml` (CodeQL security-extended, gitleaks on new commits).
- **Run tests**: `npm test`
- **Lint**: `npm run lint`, then `npm run lint:complexity` (ceiling 10, ratchet over `complexity-baseline.json`; AGENTS.md §4)
- **Drift** (CHG-103): `npm run test:drift` runs the suite in other time zones and with the clock moved ahead (`HORARIO_TEST_NOW`, `scripts/testing/fakeNow.js`; CI job `drift`). `npm run labor:drift` (weekly workflow `labor-drift.yml`, `HORARIO_DRIFT_LINKS=1` checks links) lists packs due for review, reform phases starting within 60 days and dead source links (`services/labor/sourceDrift.ts`, review dates in `services/labor/sourceReview.ts`).

### Test File Location Convention
- `app/(tabs)/__tests__/` for screen tests
- `hooks/__tests__/` for hook tests
- `components/__tests__/` for component tests
- `services/__tests__/` for service tests (to be added)

---

## 8. Scheduling / Optimization Domain Knowledge

### Current approach
Manual assignment with client-side validation, plus auto-assign (suggestions the manager applies):
- Times are wall-clock times in the business IANA zone (`utils/zonedTime.ts`); durations, overlap and rest are measured in elapsed time (a 22:00–06:00 night is 9 h on a fall-back night, 7 h on spring-forward); a span the spring-forward gap would make zero or negative (02:00–03:00 New York on 2026-03-08) moves to after the gap with its wall-clock length (`zonedSpan`, CHG-087); weekdays and calendar days come from the local date key
- **Hard constraints** (both engines, one definition: `checkEligibility` in `services/shiftAssigner.ts`): role match; no stored day off on that date (`daysOff`, CHG-108); availability covers the shift (overnight and split slots); no overlap with any shift of the worker, and never two positions of one slot (a zero-length interval occupies its instant); minimum rest between shifts; max daily hours (by start date) and ISO-weekly hours. Limits are the location's legal hard limits (with its stricter-only overrides applied) merged with the business's (`utils/autoAssignSettings.ts`, stricter wins).
- **Greedy + local improvement** (`assignShifts`): first-fit to the worker with the fewest hours, then moves (one shift to another eligible worker) and 2-opt swaps that each lower Σ hours² of the workers involved (CHG-121; the earlier swap objective Σ 1/(1 + h) favoured uneven hours), refill. Runs inline; the only engine on native.
- **ILP** (`services/optimizer/assignmentModel.ts`, CHG-085): binary x[w,s] for every (worker, slot) pair that passes the single-shift checks against the existing roster; coverage rows Σx ≤ required; per worker, one row per maximal clique of slots that overlap or are closer than the minimum rest (an interval graph on [start, end + rest)); daily and weekly hour rows in minutes. Coverage per slot is the template's coverage minus the shifts already stored for that date, template and location (CHG-156; both engines, `filledBefore`). Objective is **lexicographic, solved as four stages**: (1) maximize filled positions; (2) with coverage fixed, minimize Σ over role groups of the largest |hours − group mean| (hours in the run's ISO weeks, existing + new; linear because the mean is linear); (3) minimize minutes above the soft daily ordinary limit where the excess is overtime (Peru 8 h, `ordinaryDailyHours`; no stacked doubles, CHG-156); (4) with those fixed, maximize continuity (same template on the same weekday before = 2, same template = 1). Workers have no preference fields yet, so continuity is the only soft preference.
- **Run** (`services/optimizer/shiftOptimizer.ts`): greedy first, then the ILP stages within a shared time budget (default 2 s); every solver assignment is re-checked, open slots any worker can still take are filled, shortfalls get the greedy's reason codes, and the best of greedy and ILP schedules by (coverage, spread, continuity) is returned. `solver.engine` / `fallbackReason` say which won and why.
- **Where it runs** (`services/optimizer/autoAssignClient.ts`): web → a shared Web Worker (`solverWorker.ts`, bundled by Metro via `require.unstable_resolveWorker`; `highs` loaded with `require` to get its CommonJS build, because the ESM build's `import.meta` breaks classic scripts; the WASM is a Metro asset, `wasm` in `metro.config.js` assetExts). Client timeout = budget + 8 s grace, then terminate and run the greedy inline; AbortSignal cancels. Native or no Worker → greedy inline. `useAutoAssign`, `useDemandAwareSchedule` and the scheduler's `handleAutoAssign` all go through `runAutoAssign`.
- **Bench**: `npm run bench:assign` (gated: ILP ≥ greedy, ≤ proven bound, nothing dropped, within budget; CI job `evaluation` runs 10 and 50 workers, CHG-113).

### Next
- Day-of-week preferences and skills once workers carry them; feed them into stage 3.

---

## 9. Environment Variables

| Variable | Location | Purpose |
|---|---|---|
| `EXPO_PUBLIC_SUPABASE_URL` | Client | Supabase project URL |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Client | Supabase anon public key |
| `EXPO_PUBLIC_SECURE_PROXY_URL` | Client | URL of the secure proxy API route |
| `EXPO_PUBLIC_FORECAST_API_URL` | Client | Optional: External AI forecast API URL |
| `EXPO_PUBLIC_ACCOUNT_ID` | Client | Current account/tenant ID |
| `EXPO_PUBLIC_USER_ID` | Client | Current user ID (pre-auth placeholder) |
| `SUPABASE_SERVICE_ROLE_KEY` | Server only | Service-role key — NEVER expose to client |
| `CLERK_JWKS_URL` | Server only | Clerk JWKS URL; required — API routes return 503 without it |
| `CLERK_ISSUER` | Server only | Optional; expected `iss` (defaults to the JWKS URL origin) |
| `CLERK_AUTHORIZED_PARTIES` | Server only | Optional comma-separated `azp` allow-list |
| `HORARIO_INSECURE_DEV_AUTH` / `HORARIO_DEV_ACCOUNT_ID` | Server, local dev only | Skip Clerk with one fixed tenant; refused when NODE_ENV=production or EXPO_PUBLIC_APP_ENV=production |
| `EXPO_PUBLIC_APP_ENV` | Client (build time) | `production` hides diagnostics |
| `HORARIO_PLATFORM_ADMIN_USER_IDS` | Server only | Comma-separated Clerk user ids that may grant and revoke plans (`/admin`). `HORARIO_DEV_PLATFORM_ADMIN=1` does the same in the local insecure mode only |
| `EXPO_PUBLIC_CHECKOUT_ENABLED` | Client (build time) | `1` shows the buy buttons on the plans screen; leave unset until the sandbox test in `SETUP_PADDLE.md` passes |
| `PADDLE_API_KEY` | Server only | Paddle API key; `pdl_sdbx_` = sandbox API, `pdl_live_` = live API |
| `PADDLE_WEBHOOK_SECRET` | Server only | Webhook destination secret; also signs the checkout's account reference |
| `PADDLE_PRICE_ESENCIAL_MONTH` / `_YEAR`, `PADDLE_PRICE_PRO_MONTH` / `_YEAR` | Server only | Paddle price ids (`pri_…`), printed by `scripts/paddle/setup.js` |
| `EXPO_PUBLIC_PADDLE_CLIENT_TOKEN`, `EXPO_PUBLIC_PADDLE_ENV` | Client | Paddle.js token (public) and `sandbox` / `production`, for `/pay` |

Production deploys (CHG-129): `.github/workflows/deploy.yml` runs `scripts/deploy/deploy.sh` after CI passes on `main`, off until the repository variable `HORARIO_DEPLOY_ENABLED` is `true`. The script refuses a Production environment that `scripts/deploy/deployment.js check-env` rejects, migrates before the app, uploads a Cloudflare Workers version that takes no traffic, checks its `/deployment.json` and `/api/health`, then deploys it and attaches equipara.app (CHG-165). Server secrets are Worker secrets (`wrangler secret put`); the Worker sets `NODE_ENV=production`; `/api/health` reads the commit from `HORARIO_DEPLOY_SHA`. What to create first: `docs/manual-setup/DEPLOY_PRODUCTION.md`.

---

## 10. Key Files to Know

| File | Purpose |
|---|---|
| `app/(tabs)/scheduler.tsx` | Main scheduling UI; renders one step at a time |
| `components/scheduler/SectionNav.tsx` | The scheduler's step bar (tablist, check marks, counts) |
| `contexts/WelcomeTourContext.tsx` | Guided-tour state: modes, steps (route + scheduler step), reducer |
| `components/TourSpotlight.tsx` | Guide picker and the tour's overlay card and ring |
| `utils/schedulerMetrics.ts` | Pure uncovered-loss metric functions |
| `app/api/secure-proxy+api.ts` | Server-side Supabase proxy (service role) |
| `services/demandForecast.ts` | Client-facing forecast service |
| `services/forecasting/` | Forecast models (`models.ts`), backtest selection and intervals (`selection.ts`), per-role pipeline (`statisticalForecast.ts`) |
| `utils/locationValidation.ts` | Location validation shared by client and proxy (jurisdiction must match the place) |
| `components/locations/LocationSetupCard.tsx` | Location / jurisdiction confirmation form (detection pre-fills only) |
| `services/supabaseClient.ts` | Anon client factory (unused by app code) |
| `services/onboardingProgress.ts` | Onboarding persistence |
| `constants/pricing.ts` | Plans, prices, limits, feature gates (client and server) |
| `server/plans.ts` | Effective plan (`resolvePlan`, `effectivePlanFrom`), the gate (`planGate`, `gatedClient`) |
| `server/paddle.ts` / `server/billing.ts` | Paddle config, webhook signature, signed account reference, subscription mapping, API client / the proxy's payment actions |
| `app/api/paddle-webhook+api.ts` | The only writer of paid plans |
| `hooks/useSubscription.ts` | The plan as the server computed it; Gratis until loaded or on error |
| `hooks/useCompliance.ts` | Labor-rule findings for the visible roster week, per location |
| `utils/autoAssignSettings.ts` | Legal + business constraints and time zone for an auto-assign run |
| `services/labor/overrides.ts` | Location override schema, stricter-only validation, `applyOverrides` |
| `services/optimizer/autoAssignClient.ts` | `runAutoAssign`: Web Worker ILP with timeout / cancel, greedy fallback |
| `services/optimizer/assignmentModel.ts` | ILP model and LP text (HiGHS) for auto-assign |
| `utils/workerLaborValidation.ts` | Worker labor attributes validation shared by client and proxy |
| `utils/schedulingValidation.ts` | Worker / availability / template / roster shift / demand override validation shared by client and proxy |
| `hooks/usePersistedList.ts` | Request-id guarded list load + optimistic write with rollback (used by useWorkers, useShiftTemplates, useRoster); a write rolls back / reconciles only while its item is still what it applied, else reloads; its outcome is dropped after a tenant switch (CHG-091) |
| `services/rosterService.ts` | Proxy calls for workers, availability, templates, roster (`fetch*` page through every page and report errors) |
| `components/scheduler/SyncNotice.tsx` | Loading / load-error / truncated notice for the scheduler's stored data |
| `hooks/useDemandForecast.ts` | Forecast state management hook |
| `hooks/useSessionWellness.ts` | Break-prompt wellness hook |
| `docs/architecture/STATE_MACHINES.md` / `STACK.md` | Every implicit state machine with diagrams, fixed and open items; where code, hosting, database, auth, payments and docs live (CHG-109) |
| `services/labor/laborCost.ts` | The week's labor cost from hourly pay and the labor engine's premiums (CHG-124) |
| `server/observability.ts` / `server/appEvents.ts` | Structured logs with request ids / the `logEvents` action (CHG-123) |
| `AGENTS.md` | Working standard for agents and people (expert standard, tests, complexity ceiling, drift guards) |
| `scripts/complexity/gate.js` | Cyclomatic complexity ratchet (`npm run lint:complexity`) |
| `docs/process/REVIEW_ROLES.md` | Who reviews a change, the gates, trigger paths and the reviewer prompt (CHG-166) |
| `scripts/review/reviewResult.js` | Checks a reviewer's result block; a broken one is never an approval |
| `docs/ROUNDS.md` / `docs/TRADEOFFS.md` | The rounds of each task / the numbered trade-offs |
| `services/labor/sourceReview.ts` | When each rule pack was last checked against its sources; confirmed reform phases |
| `services/labor/sourceDrift.ts` | Pack integrity and drift checks (dated values, cites, review age, upcoming phases, link status) |

---

## 11. Known Technical Debt & Issues

1. `scheduler.tsx` shows one step at a time (CHG-095); logic lives in `hooks/useSchedulerHandlers.ts`, which is still large.
2. ~~Workers, templates, and roster are entirely in-memory~~ — persisted through the proxy and loaded on start (CHG-088). No edit forms yet (hooks expose update).
3. ~~`persistShiftStatus` / `persistShiftNotification` stubs~~ — gone; `useRoster.setShiftStatus` / `notifyShift` call the proxy (CHG-088).
4. ~~Home masked load errors as an empty account~~ — `useLiveRosterSummary` uses the `fetch*` services and shows the error with retry (CHG-095).
5. Form inputs use raw text for dates and times — no date/time picker components.
6. ~~No authentication~~ — Clerk sessions verified in the API routes (`server/proxyAuth.ts`); the tenant comes from the session, not from env vars.
7. ~~No error boundaries~~ — `ErrorBoundary` wraps the app in `app/_layout.tsx`.
8. ~~`explore.tsx` placeholder~~ — it is the analytics screen (all-time, no date filter yet).
13. Unwired features are wired in, not deleted (Pablo, 2026-11-10; CHG-097). Pricing is wired (CHG-099: `PricingModal` on Profile and the upgrade banner). Still unreachable: `FeatureGate` (no screen uses it yet), `useReferral`, `useAutoAssign` / `useDemandAwareSchedule`, `services/supabaseClient.ts`, `useStreak` (the self-reported daily streak, replaced on Home by the weekly posting habit in CHG-106; kept, not deleted).
17. Concurrency (review 2026-11-11): closed in CHG-098, CHG-100 and CHG-101 except: the server's overlap check is wall-clock (no time zone / DST) and does not cover rest or hour limits (client only); a modified client can save an auto-schedule as single shifts (`upsertRosterShift`) uncounted, since the solver runs in the browser (batches are always counted on Gratis since CHG-104); lists page by offset (`fetchAllPages` drops repeated rows, a row can still be skipped until the next load).
16. Plans: checkout built but switched off until Pablo's Paddle steps are done (`docs/manual-setup/SETUP_PADDLE.md`); not run against the Paddle sandbox yet; no button for changing only the billing period or the number of paid locations (the proxy supports it); no email before a plan ends, no invite codes, a new Clerk organization gets a new trial. Gated features that do not exist yet (swaps, PIN clock, hours export) are only names in `FEATURE_GATES`; days off exist (CHG-098) but are not gated.
15. Device-only state with no table: invite code, hidden Home cards, first-schedule milestone and timing (days off moved to the server in CHG-098). Invite codes do not join anyone to a team; shift messages are stored as `pending` and never delivered (no channel).
14. ~~`e2e/` Playwright specs are stale~~ — rewritten and in CI (CHG-098).
9. ~~Sample shift dates hardcoded to December 2024~~ — no sample data in production code; the tour adds none since CHG-155. Tests still use 2024 dates.
10. ~~No rate limiting on the secure proxy~~ — per-user limit in `server/rateLimit.ts` (CHG-098), counted per server instance. CHG-126 adds a limit shared by every instance for the writes that create shifts, message staff or reach Paddle (`server/sharedRateLimit.ts`, SQL `consume_rate_limit`, migration 20261211000123): 120 / 60 / 10 a minute per user, the bucket is a pseudonym of the user, idle rows are purged after a day by the counter itself, a refusal writes and locks nothing, and it fails open (logged as `config.migration_missing` or `ratelimit.shared_unavailable`). Reads and other writes still have only the per-instance limit; an IP-level flood before sign-in needs the host's firewall.
11. ~~`businessTimezoneOffsetMinutes`~~ removed (CHG-077). The assigner takes an IANA `timeZone`; callers pass `getBusinessTimeZone(location)` (`utils/businessTimeZone.ts`), which returns the location's `time_zone` when valid, else a same-clock older zone for a zone newer than the runtime's tz data (`NEW_ZONE_FALLBACKS`, CHG-103), else the device zone (CHG-082). With several locations the roster step's `LocationPicker` chooses one (CHG-098). `timezoneOffsetMinutes` on `AssignmentInput` is a deprecated fixed-offset fallback (no DST).
18. Complexity (CHG-103): 194 functions are above the ceiling (10 since CHG-166, was 15) and baselined in `complexity-baseline.json` (worst: proxy `dispatch` 50, `checkMinors` 49, `LocationSetupCard` 48, `checkWeekly` 44). They may only shrink.
23. Release process (CHG-146 red team): `main` has no branch protection or ruleset (owner's setting, steps in `docs/manual-setup/DEPLOY_PRODUCTION.md`). Every action is pinned to a commit SHA (Dependabot proposes updates). Clerk 3.7.8 on React 19.0.0: `@clerk/react` declares React `~19.0.3` as its peer (so did the 3.1.5 it replaced), React Native 0.79 needs React to match its renderer, so React moves with the next Expo SDK. Guards: `scripts/__tests__/releaseSafety.test.ts`, the CSP check in `deployment.js check-env`, `server/__tests__/proxyFuzz.test.ts`.
19. Labor sources (CHG-103): every high-confidence cite links to its primary source since CHG-120 (`packIntegrity.test.ts` fails on a new one without a link); ISAP (Poland) answers 403 to scripts, reported as blocked. Brazil 42 h week and 2 weekly rest days from 2026-12-16 and Mexico 46 h week from 2027-01-01 confirmed on 2026-12-11 (`PHASE_CONFIRMATIONS`, `docs/labor/phase-confirmations-2026-12-11.md`); CHG-139: Brazil's daily ordinary limit is 8 h 24 min from 2026-12-16 to 2027-12-15 (STF injunction, ADIs 8041 / 8042); numeric dated daily limits are resolved per working day by both auto-assign engines. CHG-145: the plenary kept all three Brazil changes 7 to 3 on 2026-12-15 (`docs/labor/phase-confirmations-2026-12-16.md`). E2E proxy waits (`proxyResponse`) fail after 30 s with the proxy answers that did arrive.
21. Forecast and planning quality (CHG-113, CHG-114, measured): small teams are over-staffed by about 1.0 person a day (was 1.5; an oracle needs 0.8 at the same 80 % level). After a sudden level shift the plan covers 75 % of days over the whole series (CHG-116 change-point check): 80 % or more from 2 weeks after the jump, about 50 % in the first week, which no forecaster can see. The simulated processes are ours; the only real series is bike rentals scaled to staff. Production telemetry since CHG-123: app events (funnel, `solver_run`, `forecast_checked`) are stored in `app_events`; no error tracker or alerts yet.
22. Forecast evaluation (CHG-143, bootstrap over seeds): the pipeline is significantly behind Theta on poisson-trend 365 (+0.029 MASE) and level-shift 365 (+0.036); on real bike demand a single model beats per-role selection on MASE (−0.03 to −0.06), the forecast-combination puzzle (PR 85's equal-weight combination is the candidate). Weekday interval quantiles lower pinball loss only on bike-casual; re-check on real history.
12. ~~The roster never reached the forecast history~~ — the forecast reads `forecast_shift_history`, which includes Published roster shifts (CHG-098).

---

## 12. Phase Execution Rules

- Always read `CLAUDE.md` + `Claude_changes.md` + `AGENTS.md` in parallel at the start of every session.
- Never write code without reading the relevant files first.
- Append a new `CHG-###` entry to `Claude_changes.md` before every commit.
- Tests must pass (`npm test`) before committing any code change.
- Lint must pass (`npm run lint` and `npm run lint:complexity`) before committing.
- All changes must be committed with the CHG-### ID in the commit message.

---

## 13. Context Compression Protocol (MANDATORY)

**Proactive context compression is required** — do not wait until context is full.

### When to compress
- Before starting any new phase or multi-file change when the conversation has grown large.
- Whenever the context feels heavy (many files read, long reasoning chains, many tool calls accumulated).
- When switching focus area (e.g., from backend work to UI work).
- At the end of a session before summarizing results to the user.

### How to compress

**[SUMMARY] entry** — append to `Claude_changes.md` before making changes in a new session or phase:
```markdown
### [SUMMARY] — YYYY-MM-DD HH:MM UTC
**Last CHG completed:** CHG-###
**Current state:** one-paragraph snapshot of where the project stands right now
**Active decisions:** key architectural/design decisions made that are still in force
**Next action:** the exact next step to be taken
**Watch out for:** specific gotchas, stale data, or incomplete items to keep in mind
```

**[TEMP] entry** — append mid-session when context is getting heavy but work is not yet at a commit point:
```markdown
### [TEMP] — YYYY-MM-DD HH:MM UTC
**Context dump:** brief bullet list of what has been read/decided so far in this session
**Files in flight:** list of files being actively changed
**Resumption point:** where to pick up if context resets
```

### Rules
- Write the [SUMMARY] or [TEMP] entry **before** the next tool call that would add more context.
- Never skip compression when starting a Phase 2+ execution block.
- [TEMP] and [SUMMARY] entries do NOT get a CHG-### ID — they are navigation aids only.
- After writing a [SUMMARY], re-read only `CLAUDE.md` + `Claude_changes.md` (not the whole codebase) to re-ground.
