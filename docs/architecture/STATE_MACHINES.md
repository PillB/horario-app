# State machines in Horario

Audit of 2026-11-25 (CHG-109). Most of the app's state machines are implicit: a mix of booleans, nullable fields, refs, database columns and triggers that together encode a mode. Each section below names the machine, says where its state lives, draws it, and lists what was wrong and what changed. "Open" items are known and not fixed yet.

Map:

| # | Machine | Lives in | Kind |
|---|---|---|---|
| 1 | Stored list (load, refresh, optimistic write) | `hooks/usePersistedList.ts` | client |
| 2 | Auto-assign run, suggestions, apply | `hooks/useSchedulerHandlers.ts`, `components/scheduler/ShiftTemplateSection.tsx` | client |
| 3 | Solver worker | `services/optimizer/autoAssignClient.ts` | client |
| 4 | Demand targets and forecast | `hooks/useDemandForecast.ts` | client |
| 5 | Screen freshness (what reloads what) | `hooks/useRefreshOnFocus.ts` and each screen | client |
| 6 | Edit forms (`ifUpdatedAt`) | `useSchedulerHandlers`, `useWorkers`, `useShiftTemplates`, proxy `updateOrInsert` | client + server |
| 7 | Onboarding checklist | `useSchedulerHandlers`, trigger `onboarding_progress_keep_done` | client + database |
| 8 | Guided tour | `contexts/WelcomeTourContext.tsx` | client |
| 9 | Roster row (Draft, Published, told) | `roster` table, triggers, proxy roster actions | database |
| 10 | Account plan (trial, grants, subscription) | `server/plans.ts`, `account_entitlements`, `subscriptions` | server + database |
| 11 | Paddle events | `paddle_events`, `apply_paddle_subscription`, `record_paddle_event` | database |
| 12 | Monthly auto-assign counter | `usage_limits`, `consume_auto_assign`, `apply_auto_assign` | database |
| 13 | Demand target model vs override | trigger `demand_targets_keep_override` | database |
| 14 | Messages to staff (outbox) | `message_outbox`, roster triggers, `mark_outbox_sent`, `claim_outbox` / `complete_outbox`, `components/scheduler/MessagesToSend.tsx` | database + server + client |
| 15 | Checkout and billing actions | `server/billing.ts`, `app/pay.tsx` | server + client |
| 16 | Removing a person (team, former staff) | `useSchedulerHandlers`, `WorkerRemovalConfirm`, `FormerStaffList`, proxy `deleteWorker` / `restoreWorker`, `remove_worker()`, `restore_worker()`, `workers.archived_at` | client + server + database |
| 17 | Adding availability | `useSchedulerHandlers.handleAvailabilitySubmit`, `useWorkers.addAvailabilityDays`, proxy `addAvailabilitySlots` | client + server |
| 18 | "This is me" claim | `worker_claims`, `workers.user_id`, `claim_worker()` / `decide_worker_claim()` | database (diagram: [features/staff-requests.md](features/staff-requests.md)) |
| 19 | Time-off request | `time_off_requests`, `request_time_off()` / `decide_time_off_request()` | database (same file) |
| 20 | Shift swap | `shift_swap_requests`, `offer_shift()` / `respond_to_swap()` / `decide_swap()` | database (same file) |
| 21 | Attendance entry | `attendance`, `attendance_clock_in()` / `attendance_clock_out()` / `attendance_correct()`, `purge_attendance()` | database (diagram: [features/attendance-and-hours.md](features/attendance-and-hours.md)) |

---

## 1. Stored list

`usePersistedList` backs workers, templates, roster and days off. Each list has one load state and, per row, a write state.

```mermaid
stateDiagram-v2
  [*] --> Loading: mount or tenant change
  Loading --> Ready: load ok
  Loading --> LoadError: load fails
  Ready --> Refreshing: refresh or a write's follow-up reload
  LoadError --> Refreshing: retry
  Refreshing --> Ready: ok
  Refreshing --> LoadError: fails
  state "Write of one row" as W {
    [*] --> Applied: optimistic apply
    Applied --> Reconciled: server ok, row unchanged meanwhile
    Applied --> RolledBack: server refuses, then reload
    Applied --> Stale: row replaced meanwhile, reload after the last write
    Applied --> Dropped: tenant changed (epoch)
  }
```

Fixed (CHG-109): in the render where the tenant changes, the hook returned the previous tenant's rows with `loaded = true`, so an effect in that render (the tour's sample-data seeding) could act on the wrong account. It now returns no rows and `loaded = false` until the new tenant's load ends. `getItems()` reads the current rows without a stale closure.

Open: the error message is not cleared when a retry starts; a hung request has no timeout.

## 2. Auto-assign run, suggestions, apply

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Blocked: monthly limit used (banner)
  Idle --> ReadingDaysOff: press "Auto-assign the week" (old suggestions cleared)
  ReadingDaysOff --> Idle: days off unreadable (banner, nothing runs)
  ReadingDaysOff --> Solving
  Solving --> Idle: aborted or nothing to assign
  Solving --> Suggested: suggestions for {tenant, location, week}
  Suggested --> Idle: Dismiss, or tenant or location changes
  Suggested --> Applying: Apply (Auto-assign and Dismiss disabled)
  Applying --> Suggested: refused, not 409 (suggestions kept, same ids for the retry)
  Applying --> ReadingDaysOff: 409 (roster reloaded, suggestions dropped, run again for the same date)
  Applying --> Idle: saved, or already saved by a lost first answer
```

Fixed (CHG-109): suggestions were applied under whatever location was picked at apply time, not the one the run used for its law and time zone; they could not be dismissed; Auto-assign stayed clickable during Apply, and a retry after a lost answer minted new ids. Suggestions now carry their tenant and location, keep their ids until saved, and the server recognises a retried batch (machine 12).

Fixed (CHG-109, F-6): after a 409 on Apply (another tab saved a shift that a suggestion repeats or overlaps) the old suggestions stayed on screen and could be applied again, refused the same way; a run started after it also read the roster of the last render, so it could suggest the taken slot again. Now every run clears the suggestions before it starts and reads the roster when it runs (`getRoster`), and a 409 reloads the roster and runs again for the same date, saying so in the banner. The manager checks the new suggestions and applies them. A refused batch is not counted, so the rerun costs no free week.

## 3. Solver worker

```mermaid
stateDiagram-v2
  [*] --> NoWorker
  NoWorker --> Live: first run creates the Web Worker
  NoWorker --> InlineGreedy: no Worker or WASM failure
  Live --> Live: run answered
  Live --> NoWorker: error, timeout or abort (terminate, pending runs fall back to the greedy)
```

No defect found. A timeout runs the greedy on the main thread (brief UI pause).

## 4. Demand targets and forecast

```mermaid
stateDiagram-v2
  [*] --> Loading: mount or tenant change (old targets hidden at once)
  Loading --> Loaded: overrides read
  Loading --> LoadError
  Loaded --> Forecasting: run forecast (request id + tenant guard)
  Forecasting --> Loaded: model rows merged in memory, or dropped if the tenant changed
```

Fixed (CHG-109): the hook had no tenant key, so after switching organisation the Scheduler kept the previous organisation's targets and forecast.

## 5. Screen freshness

Each screen loads its own copy of the data (no shared cache, no realtime). What keeps them aligned is reloading when a screen comes back into view.

| Screen | Reloads on |
|---|---|
| Home | mount, tenant, focus: roster summary, posting habit, **locations** |
| Scheduler | mount, tenant, retry, its own writes, focus: **locations, usage count, plan banner** |
| Analytics | mount, tenant, period, focus: **all data and insights** |
| Profile | mount, tenant, focus: **plan and locations** |

Fixed (CHG-109): only Home reloaded on focus. After adding a location on Profile, Home still offered the "set up your location" card (and saving it made a second location or a 402); after a plan change only the plans dialog refreshed; Analytics showed old numbers until reload. `useRefreshOnFocus` skips the first focus so nothing loads twice on mount.

Also fixed: the same gap figure was computed three ways. The Scheduler added each template's coverage per shift and counted drafts and unsaved forecast rows; Home and Analytics counted one per published shift against stored targets. `utils/staffingGaps.ts` is now the only rule: stored targets, published shifts, one per shift, per date and role.

Also fixed (F-3, F-10): a write refused by the plan (402) now makes every mounted plan reader (`useSubscription`) read the plan again at once (`services/planSignal.ts`), so a trial that ends mid-session shows on Profile and the banners without a reload. Over the people limit, the Scheduler says the schedule is read-only before any write is refused (`PlanLimitNotice`, numbers from the server).

Also fixed (F-12): Home's "This week" counted today to today + 7 (eight days, into next week), while Analytics' "This week" is Monday to Sunday. Home now counts the Monday–Sunday week; its staffing gaps run from today to Sunday (past days cannot be filled) and its upcoming list shows the next 7 days (`homeWindows`).

Also fixed (F-1): tabs stay mounted, and `<Head>` writes the title only on mount, so going back to an open tab kept the last mounted tab's title. `PageTitle` also writes it on each focus.

Also fixed: Analytics and the capacity outlook read through functions that return an empty list on failure, so a failed load showed 0% coverage as a fact. They now show the error, and a notice when a list was cut short.

## 6. Edit forms

```mermaid
stateDiagram-v2
  [*] --> Adding
  Adding --> Editing: Edit row (id and updatedAt captured)
  Editing --> Adding: saved, cancelled, or row removed
  Editing --> Editing: 409 (someone changed it) or 404 (deleted)
```

Fixed (CHG-109): the save read `updatedAt` from the list at save time. If the list reloaded in between (after any failed write or a retry), another device's change was silently overwritten. The value captured at Edit is sent now; the server compares it inside the UPDATE.

Open: without `ifUpdatedAt` the server still re-inserts a row deleted meanwhile (workers, templates); a retried single add can create a duplicate worker (no natural key).

## 7. Onboarding checklist

A step goes from not done to done and never back (database trigger). Fixed (CHG-109): "done" was derived from optimistic rows and unsaved forecast rows, so a refused add was stored as done for good. Only rows the server confirmed, and stored targets, count now.

## 8. Guided tour

```mermaid
stateDiagram-v2
  [*] --> Inactive
  Inactive --> Picker: start or first launch
  Picker --> Step: guide chosen
  Step --> Step: next, back, or the step's action (checked by mode and index)
  Step --> Finished: last step
  Step --> Inactive: skip
  Finished --> Inactive: sample data offer taken or declined
```

Sample rows are seeded only after the workers list loaded empty, without error and not truncated (CHG-109 added the truncated check).

## 9. Roster row

```mermaid
stateDiagram-v2
  [*] --> Draft: add
  [*] --> Published: add as published (published_at = now)
  Draft --> Published: publish (published_at = now)
  Published --> Draft: unpublish (told cleared, published_at cleared)
  Published --> Told: mark as told (only when published)
  Told --> Published: moved to another date, worker or template (told cleared, published_at = now)
  Told --> Draft: unpublish
  Draft --> [*]: delete
  Published --> [*]: delete
  Told --> [*]: delete
```

Guards: one row per (account, date, worker, template) (409); no overlapping shifts for one worker, per-account lock (409); worker and template must exist.

Publish / unpublish a week (CHG-110): the same Draft ⇄ Published transitions for a list of shifts in one transaction (`set_roster_status()`, proxy `setShiftsStatus`, migration `20261130000114`). All or none: an id that is not one of the account's shifts refuses the whole list (404) and nothing changes; shifts that already have the status are left as they are (a retry keeps "told" and the first publish time). The plan gate judges every listed shift by its stored location. In the app, Publish week first runs the single Publish's readiness check on each draft (one failure stops the week), then asks before publishing when the week's labor-rule check found violations or could not check some shifts; the single Publish asks the same for its own shift. Both warn and confirm, never block.

Fixed (CHG-109): a published shift moved to another day kept its first publish time, so a late change looked posted early; it now gets a new one, and the trigger clears "told" for every writer, since the person was told about the old shift. A CHECK constraint makes "told" impossible on a draft for every writer, not only the proxy.

Open: the overlap check uses wall-clock times (no time zone or daylight saving); rest and hour limits are checked only in the browser; a shift on a stored day off is allowed when added by hand.

## 10. Account plan

```mermaid
stateDiagram-v2
  [*] --> NoRows
  NoRows --> TrialPro: the account's own first request
  TrialPro --> Gratis: 14 days pass, or revoked
  Gratis --> Granted: admin grant (tester, comp)
  Granted --> Gratis: grant ends or is revoked
  Gratis --> Paid: Paddle subscription active or trialing
  Paid --> Grace: past due (14 days)
  Grace --> Paid: paid
  Grace --> Gratis: 14 days pass
  Paid --> Gratis: paused or cancelled
  state "Over the people limit (read-only)" as Over
  Gratis --> Over: more people than the plan covers
  Over --> Gratis: delete until under the limit, or upgrade
  state "Extra locations locked" as ExtraLoc
  Gratis --> ExtraLoc: more locations than the plan covers
  ExtraLoc --> Gratis: delete a location, or add it to the plan
```

Fixed (CHG-109): more locations than the plan covers (after a trial, a grant or a downgrade) was never enforced, so per-location pricing could be bypassed for good; now only the locations beyond the plan are locked. The oldest locations up to the plan's count (by `created_at`, then `id`) stay fully usable; an extra location cannot be edited and its shifts cannot be added, edited, moved, published or marked as told (402, "{name} is not covered by your {plan} plan…"). Workers, templates, time off, demand and every delete stay open. A roster edit is judged by both the new and the stored location, so a shift cannot be moved out of a locked location either. A plan that cannot be read now refuses gated actions with 503 instead of letting them through without limits; deletes need no plan read and stay open. An admin looking up an account id no longer starts that account's one trial.

Up front (CHG-110): `getSubscription` returns `usage.lockedLocationIds` by the same rule, so the location picker and Profile mark those locations before a write is refused; the Pro-only forecast and sales upload are disabled with the reason on lower plans. Both only display the server's answer.

Open: the location lock is checked in the proxy only (a read, then the write). A roster location must be '' or one of the account's locations (an edit may keep a value stored before that check), so a made-up value no longer passes the lock. The owner cannot choose which locations stay covered. An active subscription whose period ended long ago still counts if Paddle's cancel webhook was lost for good (needs a daily reconcile job, which Paddle recommends); a new Clerk organisation gets a new trial.

## 11. Paddle events

```mermaid
stateDiagram-v2
  [*] --> Duplicate: event id seen before
  [*] --> Stored
  Stored --> Unmatched: no account known yet
  Stored --> Stale: a newer event of this subscription exists
  Stored --> SecondSubscription: account already has another live subscription
  Stored --> Applied
  Unmatched --> Applied: a later event names the account
  Unmatched --> Stale: superseded
```

Per subscription one delivery at a time (lock), then the account lock (CHG-107). Order is decided by Paddle's `occurred_at`, as Paddle's docs require, because delivery order is not guaranteed.

Open: a `second_subscription` is never promoted when the first one ends; an event whose price id is unknown is stored with 200 and cannot be replayed; two quick checkouts can create two subscriptions. These matter once checkout is switched on.

## 12. Monthly auto-assign counter

```mermaid
stateDiagram-v2
  [*] --> Under
  Under --> Under: run saved (count + 1)
  Under --> UsedUp: run saved, count reaches the limit
  Under --> Under: run refused by the roster (not counted)
  Under --> Under: batch spans two weeks (400, not counted)
  Under --> Under: retry of a saved run (replayed, not counted)
  UsedUp --> UsedUp: new run (402, nothing saved)
  UsedUp --> UsedUp: retry of a saved run (replayed, 200)
  UsedUp --> Under: UTC month changes
```

Fixed (CHG-109): a retry after a lost answer was counted again or refused with "already used, nothing was added" although the first attempt had saved the week. A batch is a replay only when every row is already stored with the same id, date, worker and template; reused ids for other shifts fail with 409 (ids are fresh per run, so this only guards against a future change). A member could use up the manager's monthly run through `incrementAutoAssign`; it is manager-only now. Removed (CHG-110): `incrementAutoAssign` itself, a count in its own request with no caller; a run is now counted only by `apply_auto_assign` with its shifts.

Open: the month boundary is UTC, not the business's time zone.

## 13. Demand target model vs override

A stored override is never replaced by a forecast row (trigger). Removing an override leaves no target for that date until the next forecast. No defect.

## 14. Messages to staff (outbox, CHG-111)

```mermaid
stateDiagram-v2
  [*] --> queued: roster trigger / enqueue_note (same transaction as the change)
  queued --> sent: mark_outbox_sent (wa.me confirmed or told in person) / complete_outbox ok
  queued --> cancelled: superseded, person archived, note dismissed
  queued --> sending: claim_outbox (automatic channels, lease)
  sending --> sent: complete_outbox ok
  sending --> queued: retryable failure (backoff)
  sending --> failed: not retryable, or max attempts
  failed --> sent: sent by hand
  failed --> cancelled: superseded
```

Before CHG-111 `shift_messages` stayed `pending` forever and "Mark as told" sent nothing. Now every message is a `message_outbox` row written by statement-level triggers on `roster` in the transaction that publishes, moves, unpublishes or removes the shift: one message per person per ISO week, deduplicated by a key over the shifts and their publish time, a change message with what the person was told, and a cancellation for a told shift. Sending it (`mark_outbox_sent`) marks the message sent and the shifts told in one transaction. The trigger `message_outbox_guard` enforces the moves above for every writer. Automatic channels are claimed with `FOR UPDATE SKIP LOCKED` and a lease, retried with exponential backoff and stop at a maximum of attempts; the row id is the idempotency key. `shift_messages` is read-only (its pending notes were copied in as notes). Details, types and trade-offs: `docs/architecture/features/message-outbox.md`.

Open: no dispatcher caller and no per-account channel choice (every row is `whatsapp_link`); a template time edit queues no change message; a wa.me "Yes, sent" is the manager's word, not a delivery receipt.

## 15. Checkout and billing actions

The proxy never writes the database when it calls Paddle; the webhook is the only writer of paid plans. That is why no outbox is needed there: there is no half-done "database written, API not called" state. `/pay` moves loading → open → paid, closed or failed.

Open: if Paddle.js loads but never opens, `/pay` stays on loading with no way back; after paying, Profile shows the old plan until the webhook lands and the screen regains focus.

---

## 16. Removing a person

A person is on the team (`workers.archived_at` null), former staff (`archived_at` set: removed after they had worked, kept for their past shifts), or gone.

```mermaid
stateDiagram-v2
  [*] --> OnTeam: add (insert_within_limit counts the team only)
  OnTeam --> Armed: first tap on Remove
  Armed --> OnTeam: tap elsewhere
  Armed --> Gone: second tap, no shifts known (plain delete)
  Armed --> Asking: second tap, shifts known (past and upcoming counted at today in the business zone)
  Gone --> Asking: 409 (a shift was added elsewhere), the roster reloads
  Asking --> OnTeam: Keep
  Asking --> Removing: Confirm (deleteWorker withShifts)
  state Removing {
    [*] --> Locked: roster lock (the one roster_no_overlap takes), then staff_requests lock
    Locked --> RequestsClosed: open swaps, claims, time-off requests of the person closed
    RequestsClosed --> UpcomingRemoved: delete shifts dated today or later without clock-ins (today in the shift location's zone)
    UpcomingRemoved --> [*]
  }
  Removing --> Former: past shifts remain (archived_at set, user_id cleared, availability deleted, days off kept)
  Removing --> Gone: no shift remains (deleted; availability and days off by cascade)
  Former --> OnTeam: Restore (restore_worker under the people-limit lock)
  Former --> Former: Restore refused, 402 (the team is full)
  Former --> Gone: Remove again after its past shifts were deleted one by one
  Gone --> [*]
```

While former, a person is not in the people limit (`insert_within_limit`, the gate's count, Profile's usage), not in the team list, the pickers or auto-assign, and trigger `roster_worker_active` refuses a new shift for them, or moving a shift onto them or to another date or template (23514, 409 in the proxy), under the same roster lock. Their past shifts stay on the roster (named "(former)"), in Analytics hours (`listWorkers` with `includeFormer`), in `forecast_shift_history` and in the posting habit.

Fixed (CHG-109, F-11): a person with shifts could not be removed: the delete hit the roster's foreign key and the owner read "Record is still referenced". The proxy answers a foreign-key refusal with a plain 409 (`IN_USE_MESSAGES`) and asks first.

Fixed (CHG-110): the confirm used to delete the person and every shift of theirs, past ones too (`delete_worker_with_shifts()`, now dropped). That erased the record of who worked (Peru, DS 004-2006-TR: attendance records are kept five years), rewrote the forecast history and the posting habit. `remove_worker()` keeps past shifts and archives the person; only a person without any past shift is deleted.

Trade-offs: "today" on the server is per shift, in the zone of the shift's location, else the account's oldest location, else UTC; the question on screen counts with the screen's zone (the only location, else the device), so the counts can differ for a shift without a location in an account with several locations near midnight; the banner shows the server's counts. A shift dated today counts as upcoming and is removed even when it already started. Availability is deleted on archive (it has no use while former, and is personal data with no record-keeping purpose); a restored person needs it entered again, and the banner says so. Days off are kept with the history.

Fixed (CHG-111 red team, migration `20261130000120`): removing a person who had taken an open swap failed with 500 (the taker CHECK broke when ON DELETE SET NULL cleared the taker), and their open swaps, claims and time-off requests stayed open. Now `private.close_worker_requests` runs first (from `remove_worker` and, for a plain delete, trigger `workers_close_requests`): an open offer they had accepted is open again; any other open swap they are in expires with `person_left`; pending time-off requests are cancelled; pending claims rejected, a confirmed one revoked; on archive `workers.user_id` is cleared, so a former person's account no longer acts as them. Shifts with clock-ins are kept even from today on.

Open: Analytics fairness still includes former staff who worked part of the period. Compliance names a former person "(former)" on their past shifts but does not say they left. There is no time-boxed purge of former staff after the retention period; attendance has one (`purge_attendance`, at least 5 years, section 21) but nothing runs it yet.

## 17. Adding availability

```mermaid
stateDiagram-v2
  [*] --> Picking: worker and days selected
  Picking --> Saving: Add (one request for all days)
  Saving --> Picking: refused (days kept, error shown, nothing saved)
  Saving --> Saved: ok (days cleared only if the form still shows the same worker and days)
```

Fixed (CHG-109, F-5): one request per day, so a failure in the middle left some days saved and some not, and the end of the loop cleared the days the manager had already picked for the next person. All the days are one request now (`addAvailabilitySlots`, up to 7, all or nothing, ids from the client so a retry is the same rows).

Also fixed (F-9): the roster form and the publish check required one availability slot to hold the whole shift, while the assigner joins slots that touch across midnight; a night shift auto-fill made could not be published, and a person available all day could not get a night shift by hand. Both now use the assigner's rule (`availabilityCoversShift`), and a refused publish says why next to the shift.

## 18–20. Staff requests: fixes of the CHG-111 red team

Diagrams and guards: [features/staff-requests.md](features/staff-requests.md). Fixed in migration `20261130000120` and the proxy:

- **Lock order.** `roster:<account>` advisory lock, then `staff_requests:<account>`, then rows, then the outbox lock. `offer_shift`, `respond_to_swap` and `decide_worker_claim` locked a request row and then waited on the worker row (foreign key) while `remove_worker` held the worker row and wanted the request row, a cycle that could end in a deadlock (40P01, a 500 before). They now take the roster lock first; `expire_shift_swaps` skips locked rows. A remaining 40P01 answers 409 `RETRY_CONFLICT`. Proof: `server/__tests__/staffRequestLocks.integration.test.ts` (the second connection waits on the advisory lock, not a row).
- **Time off "remove".** Deleted past and attended shifts (or failed on the attendance foreign key). Now only shifts from today on without clock-ins; the others are named as kept. An existing day off keeps the manager's reason.
- **Reused client ids.** A retry answers the stored row only while it is the same open request; otherwise `REQUEST_ID_USED`. The hooks drop a kept id once a reload lists the row, and on a tenant switch.
- **Two offers of one shift at once** answer `SWAP_ACTIVE` (the unique index's 23505), not a generic conflict.
- **Plan gate.** `decideSwap` goes through the location lock (`shift_location`); over the people limit a decline passes.
- **Swap approval** runs the labor-rule engine in the app and asks "Approve anyway?" (the server still checks only the row rules).
- **Unlink** is offered for every current link, not only claims confirmed in the last 30 days.

## 21. Attendance entry

Diagram: [features/attendance-and-hours.md](features/attendance-and-hours.md) ("State of an entry"). Fixed by the CHG-111 red team: a clock in against a shift is refused unless the shift is dated yesterday or today in its zone (409 `ATTENDANCE_SHIFT_NOT_NOW`; a shift 40 days ahead was accepted and then frozen); a client id whose entry is already clocked out answers 409 `ATTENDANCE_ID_CLOSED` instead of the old entry (the person's next clock in after a lost answer); the shift's planned times and zone are copied onto the entry at clock in and never change, so a template edit does not rewrite past plans; `clockIn` is no longer under the people limit; a member's `listAttendance` returns only their own entries and the Hours card is for managers. `purge_attendance(interval)` deletes closed entries older than at least 5 years with their history (service role only); nothing schedules it.

## Patterns used and why

- **Optimistic locking**: edits send the row's `updated_at` exactly as read and the UPDATE compares it (409 on change, 404 on delete). Chosen over a version column because every edited table already has a trigger-maintained `updated_at`.
- **Pessimistic advisory locks** (`pg_advisory_xact_lock`) where a rule depends on other rows: plan limits, overlap, auto-assign count, Paddle deliveries. Always transaction-scoped, always in a fixed order.
- **Idempotency by client id**: a create keeps its id until saved; a retried auto-assign batch is recognised by its ids; Paddle events by event id.
- **Event ordering by source time** (`occurred_at`), never by arrival.
- **Connection pooling**: not needed in the app server (it talks HTTPS to PostgREST, which pools). See `STACK.md`.
- **Transactional outbox** (CHG-111): messages to staff are written by roster triggers in the transaction of the change, claimed with `FOR UPDATE SKIP LOCKED`, retried with backoff, idempotent by row id (section 14).
