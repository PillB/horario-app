# Staff requests: "This is me", time off, shift swaps (CHG-111)

People on the team can act for themselves; a manager decides. Three state machines, all decided in the database (migration `supabase/migrations/20261130000118_staff_requests.sql`), mirrored in the app only to show the buttons that can work (`utils/staffRequests.ts`).

Roles come from the Clerk session (`server/proxyAuth.ts`): **manager** = personal account or org admin (`canManage`), **member** = any other org member. "Linked" = the user's id is stored on one person of the team (`workers.user_id`).

## Why a manager approves every swap

What the market does (help-center pages read 2026-11-30):

- 7shifts: a "Require Approval" setting, "requires manager approval for all shift trades and pickups before they are finalized" ([Shift Pool Settings](https://kb.7shifts.com/hc/en-us/articles/33771308977555)).
- When I Work: "Require Manager Review for Swaps and Drops" setting ([Scheduling settings](https://help.wheniwork.com/articles/scheduling-settings)).
- Deputy: "Manager approval for shift swaps" is a setting; swaps can also go through automatically; shift offers need no approval ([Deputy help](https://help.deputy.com/hc/en-au/articles/4688726501135)).
- Homebase recommends "manager approval for all swaps … to ensure proper coverage and prevent overtime costs" ([Homebase blog](https://joinhomebase.com/blog/shift-swap)).

None of the pages states the default, so "most require approval by default" is not confirmed; every one of them offers approval. Horario always requires it, with no setting, because the server checks only the hard rules that are rows in the database (role, day off, overlap, former staff); rest between shifts, weekly hours, minors' limits and the location's overrides are checked in the app (`services/labor/`), so a person must look before the roster changes. Since the CHG-111 fix the app does that look on Approve: it runs the labor-rule engine on the roster with the shift given to the taker (`swapApprovalCheck` in `utils/weekPublish.ts`, the check the Publish button uses) and asks "Approve anyway?" when it finds a violation or cannot check (no roster loaded, location not set). The server still does not run those rules. Trade-off: a manager taps once per swap; an auto-approve setting can come later once those rules run on the server.

## 1. "This is me" (worker_claims, workers.user_id)

```mermaid
stateDiagram-v2
  [*] --> pending: claimWorker (member, not linked, no other pending claim)
  pending --> confirmed: decideWorkerClaim confirm (manager)
  pending --> rejected: decideWorkerClaim reject (manager), or another claim on the same person confirmed
  pending --> cancelled: cancelWorkerClaim (the claimant)
  confirmed --> revoked: unlinkWorker (manager), or the person is removed (archive or delete)
  pending --> rejected: the person is removed
  rejected --> [*]
  cancelled --> [*]
  revoked --> [*]
```

| Event | Who | Guards (all in `claim_worker` / `decide_worker_claim`, lock `staff_requests:<account>`) |
|---|---|---|
| claim | the signed-in user, for themselves | user not linked in this account (`CLAIM_ALREADY_LINKED`); no pending claim for another person (`CLAIM_PENDING_OTHER`; same person = retry, answers the stored claim); person exists in the account (`REQUEST_NOT_FOUND`), is not former staff (`CLAIM_ARCHIVED`), is not linked (`CLAIM_TAKEN`) |
| confirm | manager | still pending (a repeat of the same decision answers `replayed`); person still on the team and unlinked; user not linked elsewhere; sets `workers.user_id`, rejects other pending claims on the person |
| reject | manager | still pending |
| cancel | the claimant | still pending (`REQUEST_NOT_YOURS`, `REQUEST_NOT_PENDING`) |
| unlink | manager | clears `workers.user_id`; the confirmed claim becomes `revoked`. Every current link is listed for the manager with Remove link (`links` in `listStaffRequests`, from `workers.user_id`), not only links confirmed in the last 30 days (CHG-111 fix) |
| person removed | manager (`remove_worker` or a plain delete, trigger `workers_close_requests`) | pending claims on them rejected, the confirmed one revoked; on archive `workers.user_id` is cleared (CHG-111 fix) |

Database guards beside the function: unique `(account_id, user_id)` on `workers` where linked (a user is one person per account), unique pending claim per `(account_id, user_id)`. A claim id reused for another claim answers `REQUEST_ID_USED` (CHG-111 fix).

## 2. Time-off request (time_off_requests)

```mermaid
stateDiagram-v2
  [*] --> pending: requestTimeOff (linked member)
  pending --> pending: decide approve while the person has shifts in the range and no matching choice (answer needs_choice, nothing changes)
  pending --> approved: decide approve (manager) [no shifts, or keep / remove with the shifts shown]
  pending --> declined: decide decline (manager, optional note)
  pending --> cancelled: cancelTimeOffRequest (the person who asked), or the person is removed
  approved --> [*]
  declined --> [*]
  cancelled --> [*]
```

| Event | Who | Guards |
|---|---|---|
| request | linked member (`REQUEST_NOT_LINKED`, former staff `REQUEST_WORKER_ARCHIVED`) | real dates, end on or after start, at most 62 days (`TIME_OFF_RANGE`, also a CHECK); start on or after the business's today (`TIME_OFF_PAST`); no other pending request of theirs over those days (`TIME_OFF_OVERLAP`, under `staff_requests:<account>`); client id: a retry answers the stored request while it is pending with the same dates, else `REQUEST_ID_USED` (CHG-111 fix) |
| approve | manager | under the roster lock (`roster:<account>`, the lock `roster_no_overlap` takes), so no shift is added meanwhile. Shifts of the person in the range: without `shiftAction` and `shiftIds`, or when the ids differ from the shifts there now (optimistic check), the answer is `needs_choice` with the shifts. Each listed shift carries `removable`: dated from the business's today on (its location's zone) and without clock-ins. Days off are inserted one row per person and date; a date already off keeps its row and its reason (CHG-111 fix: before, the request's reason overwrote the manager's). `remove` deletes the removable shifts among those listed and keeps the others (past work and attended shifts are the record); the answer gives `removedShifts`, `keptShifts`, `keptShiftIds`, and the panel names the kept shifts before and after. All in one transaction |
| decline | manager | pending; note up to 200 characters |
| cancel | the person who asked | pending |

## 3. Shift swap (shift_swap_requests)

```mermaid
stateDiagram-v2
  [*] --> offered: offerShift (linked member, own shift not started) to one coworker or to anyone with the role
  offered --> accepted: respondToSwap accept (the named coworker; or, open offer, the first eligible coworker)
  accepted --> offered: the taker of an open offer is removed (open again for the others)
  offered --> refused: respondToSwap refuse (only the named coworker of a direct offer)
  offered --> cancelled: cancelSwap (who offered)
  accepted --> cancelled: cancelSwap (who offered)
  offered --> declined: decideSwap decline (manager)
  accepted --> declined: decideSwap decline (manager)
  accepted --> approved: decideSwap approve (manager) [shift unchanged, not started, taker eligible] roster.worker_id = taker
  offered --> expired: shift started (expire_shift_swaps, or touched)
  accepted --> expired: shift started, or the shift changed before approval
  offered --> expired: person_left (the owner or the named coworker is removed)
  accepted --> expired: person_left (the owner, or the taker of a direct offer, is removed)
  approved --> [*]
  declined --> [*]
  refused --> [*]
  cancelled --> [*]
  expired --> [*]
```

| Event | Who | Guards |
|---|---|---|
| offer | linked member | the roster row is theirs (`SWAP_NOT_YOUR_SHIFT`); it has not started (template start on its date, in the zone of its location, else the account's oldest location, else UTC: `SWAP_STARTED`); no other open request on it (`SWAP_ACTIVE`, plus a partial unique index; two offers at the same instant: the loser's unique violation on `shift_swap_requests_one_open_per_shift` also answers `SWAP_ACTIVE`, CHG-111 fix); a reused id answers the stored offer only while it is open with the same shift and target, else `REQUEST_ID_USED`; a named coworker must pass the taker check below; snapshot of date, template and location stored |
| accept | named coworker, or for an open offer anyone linked with the template's role | row lock (`FOR UPDATE`): a second taker waits, then gets `SWAP_TAKEN`. Taker check: on the team (`SWAP_TAKER_ARCHIVED`), not the owner (`SWAP_TAKER_SELF`), template role (exact match, as the assigner: `SWAP_TAKER_ROLE`), no day off that date (`SWAP_TAKER_DAY_OFF`), no overlapping shift, same slot included (`SWAP_TAKER_OVERLAP`) |
| refuse | named coworker | an open offer cannot be refused (it stays open for the others) |
| cancel | who offered | offered or accepted |
| approve | manager | under the roster lock: the roster row still belongs to the requester with the same date, template and location (else stored as `expired`, reason `shift_changed`, answer 409 `SWAP_SHIFT_CHANGED`); not started (else `expired`, `started`); the taker check again (refused with its code, the request stays `accepted`). Then `UPDATE roster SET worker_id = taker, notified = false`: `roster_no_overlap` and `roster_worker_active` fire as for any move, `roster_published_at` restarts `published_at` on a published shift |
| decline | manager | offered or accepted |
| expire | any list read (`listStaffRequests` calls `expire_shift_swaps`) or any event on the request | offered or accepted and the shift started |

Chosen against the brief: approval compares date, template and location, not `roster.updated_at`. `updated_at` also changes when the manager publishes the week or marks the shift as told, which does not change what was offered; comparing it would close every swap on a draft the moment the week is published. Covered by pgTAP ("publishing did not expire it").

## Dependencies

```mermaid
flowchart LR
  subgraph tables
    W[workers.user_id]
    C[worker_claims]
    TR[time_off_requests]
    SR[shift_swap_requests]
    R[roster]
    TO[worker_time_off]
  end
  subgraph sql[SQL functions, service role only]
    cw[claim_worker / decide_worker_claim / cancel_worker_claim / unlink_worker]
    rt[request_time_off / cancel_time_off_request / decide_time_off_request]
    sw[offer_shift / respond_to_swap / cancel_swap / decide_swap / expire_shift_swaps]
    ut[upsert_time_off]
    trig[triggers roster_no_overlap, roster_worker_active, roster_published_at]
  end
  subgraph proxy[app/api/secure-proxy+api.ts to server/staffRequests.ts]
    pa[whoAmI, listStaffRequests]
    pm[claimWorker, cancelWorkerClaim, requestTimeOff, cancelTimeOffRequest, offerShift, respondToSwap, cancelSwap]
    pg[decideWorkerClaim, unlinkWorker, decideTimeOffRequest, decideSwap]
  end
  svc[services/staffRequestService.ts]
  hook[hooks/useStaffRequests.ts]
  subgraph screens
    P[Profile: MyRequestsCard]
    S[Scheduler team step: StaffRequestsPanel]
    H[Home: RequestsSummaryCard]
  end
  cw --> W & C
  rt --> TR
  rt --> ut --> TO
  rt -->|remove| R
  sw --> SR
  sw -->|approve| R --> trig
  pa --> W & C & TR & SR
  pm --> cw & rt & sw
  pg --> cw & rt & sw
  svc --> pa & pm & pg
  hook --> svc
  P & S & H --> hook
  S -->|onScheduleChanged: retrySync| R
```

## Functions: inputs and outputs

SQL (all `(p_account_id text, …)`, `security definer`, `search_path = ''`, execute granted to `service_role` only; refusals raise `staff_request:<CODE>` with SQLSTATE P0001, or P0002 for not found):

| Function | Input | Output |
|---|---|---|
| `claim_worker` | user text, id uuid, worker uuid | the claim row (jsonb) |
| `decide_worker_claim` | manager text, id uuid, confirm bool | `{claim, replayed}` |
| `cancel_worker_claim` | user text, id uuid | the claim row |
| `unlink_worker` | manager text, worker uuid | the worker row |
| `request_time_off` | user text, id uuid, start date, end date, reason text | the request row |
| `cancel_time_off_request` | user text, id uuid | the request row |
| `decide_time_off_request` | manager text, id uuid, approve bool, note text, shift_action 'keep' / 'remove' / null, shift_ids uuid[] / null | `{outcome: 'approved', request, daysOff, removedShifts}`, `{outcome: 'declined', request}`, `{outcome: 'needs_choice', request, shifts: [{id, date, templateId, status}]}`, plus `replayed` |
| `offer_shift` | user text, id uuid, roster uuid, target worker uuid / null, note text | the swap row |
| `respond_to_swap` | user text, id uuid, accept bool | `{outcome: 'accepted' / 'refused' / 'expired', swap}` |
| `cancel_swap` | user text, id uuid | the swap row |
| `decide_swap` | manager text, id uuid, approve bool, note text | `{outcome: 'approved', swap, shift}`, `{outcome: 'declined', swap}`, `{outcome: 'expired', swap}`, plus `replayed` |
| `expire_shift_swaps` | — | number expired |

Proxy actions (`server/staffRequests.ts`; the account and user always come from the session):

| Action | Body | 200 answer | Classified as |
|---|---|---|---|
| `whoAmI` | — | `Viewer` `{userId, canManage, worker: {id, name, role, archived} / null, claim / null}` | member read |
| `listStaffRequests` | — | `{claims, timeOff, swaps, links, truncated}` (`links`: every person linked now, managers only) (open, plus decided in the last 30 days, 500 each); a member gets their own claims and time off, and swaps they sent, were offered, took, or open offers for their role | member read |
| `claimWorker` | `id`, `workerId` | `{claim}` | member write |
| `cancelWorkerClaim` | `id` | `{claim}` | member write |
| `requestTimeOff` | `request: {id, startDate, endDate, reason}` | `{request}` | member write |
| `cancelTimeOffRequest` | `id` | `{request}` | member write |
| `offerShift` | `offer: {id, rosterId, targetWorkerId / null, note}` | `{swap}` | member write |
| `respondToSwap` | `id`, `accept` | `{outcome, swap}`; expired is 409 `SWAP_STARTED` / `SWAP_SHIFT_CHANGED` | member write |
| `cancelSwap` | `id` | `{swap}` | member write |
| `decideWorkerClaim` | `id`, `confirm` | `{claim}` | manager (`MANAGER_ACTIONS`, not plan-gated) |
| `unlinkWorker` | `workerId` | `{}` | manager (`MANAGER_ACTIONS`, not plan-gated) |
| `decideTimeOffRequest` | `id`, `approve`, `note`, `shiftAction?`, `shiftIds?` | `{outcome, request, shifts?, daysOff, removedShifts, keptShifts, keptShiftIds}` | manager scheduling write (`SCHEDULING_WRITE_ACTIONS`, plan-gated; a decline is never refused for the plan) |
| `decideSwap` | `id`, `approve`, `note` | `{outcome, swap, shift?}`; expired is 409 | manager scheduling write (plan-gated; a decline passes; the location lock reads the swap's `shift_location`) |

Client: `services/staffRequestService.ts` (one function per action, `{success, …} / {success: false, error, status}`), `hooks/useStaffRequests.ts` (`useStaffRequests({ accountId, onScheduleChanged })`: `viewer`, lists, `pendingCount`, one function per event; client ids kept per slot until saved, dropped once a reload lists the request; reload after every event; a tenant switch clears lists, viewer and kept ids and drops late answers; `onScheduleChanged` after a successful approval, which also reloads the team step's Days off list), `utils/staffRequests.ts` (types, `validate*`, `claimEvents` / `timeOffEvents` / `swapEvents`, `pendingForManager`).

## Existing modules affected, and how each was checked

| Module | Effect | Checked by |
|---|---|---|
| Roster (`roster`, triggers) | an approved swap is an UPDATE of `worker_id`, the same path as a manager's move: overlap, former-staff and published-at triggers apply; "told" is cleared | pgTAP `staff_requests` (S1 moves, `notified` false, `published_at` restarted); integration test (approved swap shows the taker, `notified: false`); existing pgTAP files all pass on the same database |
| Days off and auto-assign `daysOff` | approved time off is inserted into `worker_time_off` (an existing day keeps its reason), which `fetchDaysOffOn` reads; `listTimeOff` blanks `reason` for members; the team step's Days off list reloads after an approval (`reloadSignal`) | pgTAP (3 rows, the existing date keeps its id and reason); integration test (`listTimeOff` returns the approved day, a member sees no reason); `TeamTools.test.tsx` |
| Home staffing gaps, Analytics, posting habit | they read the roster: a swap changes the worker of a shift, a removal on approval removes it; no new code path | no code change; the scheduler reloads (`retrySync`) after an approval; Home and Analytics reload on focus |
| Plan limits | linking adds no person; decisions that change the schedule are plan-gated like other scheduling writes | `memberPermissions.test.ts` classifies all 13 actions |
| Former staff | cannot be claimed; a linked person who becomes former staff cannot send requests and is unlinked; removing a person closes their open requests first (`private.close_worker_requests`, see the diagrams; `person_left`); a former taker blocks approval | pgTAP (`CLAIM_ARCHIVED`, `SWAP_TAKER_ARCHIVED`, `chg111_fixes.test.sql`); integration test (deleting a taker answers 200 and the offer is open again) |
| Locks | order: `roster:<account>` advisory lock, then `staff_requests:<account>`, then rows. `offer_shift`, `respond_to_swap`, `decide_worker_claim`, `request_time_off` and `remove_worker` follow it; `expire_shift_swaps` skips locked rows. A deadlock that still happens (40P01) answers 409 `RETRY_CONFLICT` | `staffRequestLocks.integration.test.ts` (two connections: the second waits on the advisory lock, not on a row) |
| Member permissions | members still cannot change the schedule directly; their writes only touch their own requests | `memberPermissions.test.ts`, integration test (a member deciding gets 403) |

## Trade-offs and limits

- Dates are typed as YYYY-MM-DD, like the rest of the app (no date picker yet).
- Nothing is delivered: the person sees answers in the app when they open it (no push or email channel exists; see STATE_MACHINES.md section 14).
- Rest, weekly hours and minors' rules are not checked by the server on approval. The app checks them on Approve in the scheduler's Requests panel against the roster weeks it has loaded; without a roster it cannot check and asks "Approve anyway?"; a rule that needs shifts outside the loaded weeks sees only what is loaded.
- A time off approved with "keep" leaves the shifts in place; the roster does not refuse a shift on a day off (existing behaviour, STATE_MACHINES.md section 9).
- An approved request cannot be withdrawn by the member; the manager removes the days off on the team step.
- A swap approval at a location beyond the plan is refused by the location lock: the gate reads the swap's `shift_location` (CHG-111 fix).
- Over the plan's people limit, approvals of time off and swaps are refused (402) like every scheduling write; declines pass (CHG-111 fix).
- A swap request is deleted with its roster row (ON DELETE CASCADE), so deleting a shift leaves no trace of the offer.
- The taker's availability is not checked: they volunteered.
- RLS lets every signed-in member of the account read the three tables directly, like every tenant table; the app reads only through the proxy, which shows a member only their own time off, and day-off dates without the reason. Reasons and other people's attendance are visible to a member who queries the database with their own token, if Clerk tokens are accepted by Supabase directly (not tightened in CHG-111).
