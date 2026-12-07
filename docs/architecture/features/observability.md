# Observability (CHG-123)

What the server and the app record about how Horario runs in production, where it goes, and how to read it.

## Server logs

Every API route line is one JSON object written by `serverLog` (`server/observability.ts`). Vercel's log view and any log drain index the fields.

| Field | Meaning |
|---|---|
| `ts`, `level`, `event` | Time (ISO), `info` / `warn` / `error`, dotted event name |
| `requestId` | Request id. It is also returned in the `X-Request-Id` header and in every 5xx body |
| `action` | The proxy action (`listRoster`, `addRosterShifts`, …) |
| `account`, `user` | 12-character pseudonyms (SHA-256 of the id). The same id always gives the same pseudonym, and the id cannot be read back from it |
| `status`, `durationMs` | On `proxy.request`, one line per request |
| `context`, `code`, `detail` | On failures: what was being done, the Postgres or Paddle code, and the message (cut at 300 characters) |

Event names:

- `proxy.request`: one per request.
- `proxy.unhandled`: an exception. Includes the first 4 stack lines.
- `db.failure`: a database error answered with 500.
- `db.refused`: a database rule refused the request, answered with 409 or 400.
- `config.missing` and `config.migration_missing`: the deployment is incomplete.
- `forecast.*`, `billing.paddle_refused`, `plans.read_failed`.
- `paddle_webhook` and `referrals`: lines from those routes.

A line never contains a request body, a name, a phone number, an email or a token.

**Finding one user's error:** the 5xx body shows `requestId`. Filter the logs by that id to see every line of that request.

## App events

The app's analytics events (`services/analytics.ts`) are queued on the device and sent in batches of up to 25, every 15 s, to the proxy action `logEvents` (`services/eventSink.ts` → `server/appEvents.ts`). They are stored in `app_events` (migration `20261207000121`).

How the data is protected:

- The account comes from the session, and the user is stored as a pseudonym. Any `account_id` or `user_id` the client sends is dropped.
- The event id is the primary key, so a retried batch is stored once.
- A batch waits on the device while the user is signed out.
- Tenant RLS lets a business read only its own events.
- `purge_app_events()` deletes events after 13 months. It is not scheduled yet.

Events that measure quality on real use:

- `solver_run`: `engine`, `fallback_reason`, `optimal`, `solve_ms`, `wall_ms`, `positions`, `coverage_bound`. Sent for every auto-schedule.
- `forecast_checked`: one per role per forecast. Fields: `model`, `history_days`, `weeks`, `mean_abs_error`, `mase`, `naive_mase`, `planned_hit`, `coverage`, `interval_level`. These are the numbers from the 8-week check on the Demand step.
- The funnel: `signup_submitted`, `onboarding_step_completed`, `first_schedule_published`, `schedule_published`, `auto_assign_used`, `upgrade_cta_tapped`, …

## Queries (Supabase SQL editor, service role)

```sql
-- Solver fallbacks and times, last 30 days
select props->>'engine' as engine, props->>'fallback_reason' as fallback, count(*),
       percentile_cont(0.5) within group (order by (props->>'wall_ms')::numeric) as p50_wall_ms,
       percentile_cont(0.95) within group (order by (props->>'wall_ms')::numeric) as p95_wall_ms
from app_events where event = 'solver_run' and received_at > now() - interval '30 days'
group by 1, 2 order by 3 desc;

-- Forecast quality on real businesses (latest check per account), against the 80 % target
select count(distinct account_id) as businesses,
       avg((props->>'planned_hit')::numeric) as plan_covers_days,
       avg((props->>'mase')::numeric) as mase, avg((props->>'naive_mase')::numeric) as naive_mase,
       avg(nullif((props->>'coverage')::numeric, -1)) as range_coverage
from (select distinct on (account_id, props->>'model', props->>'history_days') * from app_events
      where event = 'forecast_checked' order by account_id, props->>'model', props->>'history_days', received_at desc) latest;

-- Activation funnel, accounts per step in the last 30 days
select event, count(distinct account_id) from app_events
where received_at > now() - interval '30 days'
  and event in ('signup_submitted', 'onboarding_step_completed', 'first_schedule_published', 'schedule_published', 'upgrade_cta_tapped')
group by 1 order by 2 desc;
```

## Not yet built

- **An error tracker** (Sentry or similar) for client crashes and grouped server exceptions with alerts. It needs an account. Once one is chosen, the place to report from is `serverLog('error', …)` and the app's `ErrorBoundary`.
- **Alerts.** Vercel log alerts, or a scheduled query on `app_events`. Suggested thresholds: a solver fallback rate above 5 %, `planned_hit` below 0.75 on a business with 8 weeks of history, any `config.*` line.
- **Scheduling `purge_app_events`.**
