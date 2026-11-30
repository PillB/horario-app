# Attendance clock and hours report (CHG-111)

A manager clocks people in and out on the Roster step. The Analytics screen shows, per person and period, the hours planned on published shifts, the hours clocked, the difference and late arrivals, and downloads them as CSV.

## Legal basis (Peru, read 2026-11-30)

DS 004-2006-TR, text as amended by DS 011-2006-TR ([copy of the decree](https://www.contadoresyempresas.com.pe/laley/DECRETO%20SUPREMO%20N%C2%BA004-2006-TR_LALEY.pdf); lead: [El Peruano on the SUNAFIL scope of the obligation](https://elperuano.pe/noticia/227861-sunafil-desarrollan-alcances-de-obligacion-de-contar-con-registro-de-asistencia)):

| Article | Rule | What Horario does |
|---|---|---|
| 1 | Permanent attendance record; workers record their own time | Record kept in `attendance`; today the **manager** presses the button (`source = 'manager'`), see Trade-offs |
| 2 | Date, hour and minutes of entry and exit | `clock_in`, `clock_out` (timestamptz, database clock); the entries CSV prints date and local time |
| 3 | Physical or digital, protected against alteration, damage or loss; tolerances posted | No delete (trigger + no grant), only times change, every change in `attendance_history`; the late-arrival grace is a parameter (5 min), shown under the table |
| 4 | Exit recorded when work ends | Clock out is never blocked by the plan |
| 6 | Kept five years | No delete in the app; `purge_attendance(p_older_than)` (CHG-111 fix, migration `20261130000120`) deletes only closed entries older than at least 5 years, service role only, **not scheduled**: nothing calls it yet |

## Data

### Tables (migration `20261130000117_attendance.sql`)

`public.attendance`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | client id (retry-safe) |
| `account_id` | text | tenant |
| `worker_id` | uuid → `workers` ON DELETE RESTRICT | |
| `roster_id` | uuid → `roster` ON DELETE RESTRICT, null | null = entry without a shift |
| `clock_in` | timestamptz | `now()` in `attendance_clock_in`, or a correction |
| `clock_out` | timestamptz null | null = on the clock; `> clock_in` (check) |
| `source` | text | `'manager'` only (check) |
| `corrected_at` | timestamptz null | set by a correction, never cleared |
| `created_by`, `updated_by` | text | Clerk user ids |
| `created_at`, `updated_at` | timestamptz | `updated_at` is the optimistic-lock version |
| `planned_start`, `planned_end`, `planned_time_zone` | text null | CHG-111 fix (migration `20261130000120`): the linked shift's template start / end (`HH:MM`) and the business zone, copied at clock in; a trigger keeps them once set. Rows before the migration were backfilled from the template as it was then |

Partial unique index `attendance_one_open_per_worker (worker_id) where clock_out is null`.

`public.attendance_history`: one row per clock in, clock out and correction (`action`), with `changed_by`, `changed_at`, `reason`, old and new `clock_in` / `clock_out`. Written only by the trigger `attendance_history`; a trigger refuses update and delete.

Access: tenant RLS SELECT on both; the service role has SELECT only. Writes go through three `SECURITY DEFINER` functions that only the service role may execute:

| Function | In | Out | Refusals (SQLSTATE: text → proxy) |
|---|---|---|---|
| `attendance_clock_in(account, id, worker, roster?, actor)` | ids | the row as jsonb | `22023` bad input → 400; `P0002` no such worker / shift → 404; `23514` former staff → 409 `WORKER_ARCHIVED_CLOCK`; `23514` the shift is not dated yesterday or today in the business zone → 409 `ATTENDANCE_SHIFT_NOT_NOW`; `23505` already clocked in → 409 `ALREADY_CLOCKED_IN`; `23505` id reused for another person → 409 `CONFLICT`; `23505` the id's entry is already clocked out → 409 `ATTENDANCE_ID_CLOSED`. Same id again while open = the stored row |
| `attendance_clock_out(account, id, actor)` | id | the row | `P0002` → 404. Already closed = the stored row |
| `attendance_correct(account, id, in, out?, if_updated_at, reason, actor)` | times, version, reason | the row, or `{"conflict": true}` → 409 `EDIT_CONFLICT` | `22023` no reason / reopening a closed entry → 400; `23514` future → `ATTENDANCE_FUTURE`, out ≤ in → `ATTENDANCE_ORDER`; `23P01` overlaps another entry of the person → `ATTENDANCE_OVERLAP` |

All three take the account's roster advisory lock (`roster:<account>`, the one `roster_no_overlap` and `remove_worker` take), so a clock in, a clock out, a correction and an archive of the same account run one after the other.

Changed existing objects:

- trigger `roster_attended_fixed`: a shift with entries keeps its date, person and template (`23514` → 409 `SHIFT_HAS_ATTENDANCE`); deleting it is `23503` → 409 `IN_USE_SHIFT`.
- `remove_worker()`: a shift from today on that has entries is kept; a person with entries is archived, never deleted.
- CHG-111 fix: `public.purge_attendance(interval)` refuses anything under 5 years (`22023`), deletes entries closed and last updated before the cutoff together with their history (the guard triggers allow it only under the transaction setting `horario.purge = 'attendance'`), service role only. Not called by any job or action: running it is a manual, deliberate step.

### Proxy actions (`app/api/secure-proxy+api.ts`)

| Action | Who | Plan gate | Body | Answer |
|---|---|---|---|---|
| `listAttendance` | members too (read); a member gets only the entries of the person linked to their account, an empty page when unlinked (CHG-111 fix) | none | `fromDate`, `toDate` (YYYY-MM-DD, ≤ 400 days), `page` | `{ entries: AttendanceEntry[], page, pageSize, hasMore }`: clock in in [from − 1 day, to + 2 days) UTC, plus every open entry |
| `clockIn` | manager (`MANAGER_ACTIONS`) | none (CHG-111 fix: recording work done is never blocked by the people limit) | `entry: { id, workerId, rosterId? }` | `{ success, entry }` |
| `clockOut` | manager (`MANAGER_ACTIONS`) | none | `id` | `{ success, entry }` |
| `correctAttendance` | manager (`MANAGER_ACTIONS`) | none | `correction: { id, clockIn, clockOut?, reason }`, `ifUpdatedAt` | `{ success, entry }` |

`AttendanceEntry` (`utils/attendanceValidation.ts`): `{ id, accountId, workerId, rosterId: string | null, clockIn: ISO, clockOut: ISO | null, source: 'manager', correctedAt: ISO | null, createdBy, updatedBy, createdAt, updatedAt, plannedStart?, plannedEnd?, plannedTimeZone? }`. A client time sent with `clockIn` / `clockOut` is ignored (not read).

### Client

| Module | Function | In → out |
|---|---|---|
| `utils/attendanceValidation.ts` | `validateClockIn(unknown)` | → `{ ok, value: { id, workerId, rosterId } }` or message |
| | `validateCorrection(unknown, nowMs)` | → `{ ok, value: { id, clockIn, clockOut, reason } }` or `{ message, problem: 'format' \| 'reason' \| 'future' \| 'order' }` |
| | `isInstant(unknown)` | ISO 8601 with Z / offset on a real date |
| `utils/attendanceTime.ts` | `localClock(ms, zone)` / `localDateTime(ms, zone)` | → `"HH:MM"` / `"YYYY-MM-DD HH:MM"` in the business zone |
| | `parseLocalDateTime(text, zone)` | `"YYYY-MM-DD HH:MM"` → ISO `…Z` or null (gap → after it, repeated hour → earlier) |
| `services/rosterService.ts` | `fetchAttendance({fromDate,toDate})` | → `ListResult<AttendanceEntry>` (all pages) |
| | `clockIn({id,workerId,rosterId})`, `clockOut(id)`, `correctAttendance(correction, ifUpdatedAt)` | → `AttendanceWriteResult` (`{ success, entry }` or `{ success: false, error, status? }`) |
| `hooks/useAttendance.ts` | `useAttendance(accountId, range)` | `usePersistedList` keyed by tenant + range: `entries` (with `pending: 'in' \| 'out' \| 'correct'` while a write runs), `clockIn`, `clockOut`, `correct`, `refresh`. A kept clock-in id is dropped once a reload lists the entry, and on a tenant switch (CHG-111 fix) |
| | `useRosterAttendance(accountId, locations)` | yesterday + today in the business zone → `{ attendance, timeZone }` |
| `utils/hoursReport.ts` | `buildHoursReport(input)` | `{ from, to, shifts: HoursShift[], entries: HoursEntry[], workers, defaultTimeZone, lateGraceMinutes }` → `{ rows: HoursReportRow[], totals }` in minutes |
| | `hoursReportTable(report, labels)`, `attendanceEntriesTable(input, labels)` | → rows of `string \| number` for the CSV |
| | `hoursPeriodRange(period, today, custom)` | `'week' \| 'last4' \| 'custom'` → `{ from, to }` or null |
| `utils/csv.ts` | `csvDialectFor(locale)`, `csvCell`, `csvNumber`, `toCsv(rows, dialect)` | BOM + CRLF, `,`/`.` or `;`/`,` |
| `utils/fileDownload.ts` | `downloadTextFile(name, text, mime)` | web download / native share sheet → outcome |
| `hooks/useHoursReport.ts` | `loadHoursData(range)`, `useHoursReport(accountId, range, reloadSignal)` | roster (±1 day), templates, people incl. former, locations, attendance → `HoursData`; a failed list is an error |
| `components/scheduler/AttendancePanel.tsx` | `ShiftClock`, `AttendancePanel` | Roster step |
| `components/analytics/HoursReport.tsx` | `HoursReport` | Analytics screen |

Definitions used by the report: planned = Published shifts dated in the period, elapsed time in the shift location's zone (`zonedShiftSpan`, overnight and DST aware), with the times stored on the shift's first entry when it has one (CHG-111 fix: a later template edit does not change the plan of attended shifts); clocked = closed entries whose clock in falls on a period date in its zone (the linked shift's location, else the account's); late = a shift in the period whose first entry came more than 5 min after its start; open entries are counted, not added to the hours.

CSV: UTF-8 with a byte order mark (Excel on Windows needs it to read "José"), CRLF lines, no `sep=` line (with it Excel ignores the BOM). Separator from the location country's decimal mark via `Intl` (CLDR): **Peru (es-PE) uses a decimal point, so Excel's list separator there is the comma** and the file is `,` + `1.50`; Spain, Argentina, Chile, Colombia, Brazil get `;` + `1,50`. Text cells starting with `=`, `+`, `-`, `@`, tab or CR get a leading apostrophe (OWASP CSV injection); numbers are written by the module as numbers, so `-0.17` stays a number.

## Dependencies

```mermaid
flowchart LR
  subgraph DB[Supabase]
    W[(workers)]
    R[(roster)]
    A[(attendance)]
    H[(attendance_history)]
    L[(locations)]
    T[(shift_templates)]
    FIN[attendance_clock_in]
    FOUT[attendance_clock_out]
    FCOR[attendance_correct]
    RW[remove_worker]
    TRG[roster_attended_fixed]
  end
  FIN --> A
  FOUT --> A
  FCOR --> A
  A -- trigger --> H
  A -. RESTRICT .-> W
  A -. RESTRICT .-> R
  TRG -- guards --> R
  RW -- counts --> A

  subgraph Proxy[app/api/secure-proxy+api.ts]
    LA[listAttendance]
    CI[clockIn]
    CO[clockOut]
    CA[correctAttendance]
    DR[deleteRosterShift]
  end
  CI --> FIN
  CO --> FOUT
  CA --> FCOR
  LA --> A
  DR -- 23503 IN_USE_SHIFT --> R

  subgraph Services[services/rosterService.ts]
    sF[fetchAttendance]
    sI[clockIn]
    sO[clockOut]
    sC[correctAttendance]
  end
  sF --> LA
  sI --> CI
  sO --> CO
  sC --> CA

  subgraph Hooks
    UA[useAttendance / useRosterAttendance]
    UH[useHoursReport / loadHoursData]
    PL[usePersistedList]
  end
  UA --> PL
  UA --> sF & sI & sO & sC
  UH --> sF
  UH --> R2[fetchRoster / fetchShiftTemplates / fetchWorkers / listLocations]

  subgraph Utils
    HR[hoursReport.ts]
    CSV[csv.ts]
    AT[attendanceTime.ts]
    AV[attendanceValidation.ts]
    ZT[zonedTime.ts]
  end
  HR --> ZT
  HR --> AT
  AT --> ZT
  CA --> AV
  CI --> AV

  subgraph UI
    SC[ShiftClock in RosterSection rows]
    AP[AttendancePanel - Roster step]
    HRC[HoursReport - Analytics]
  end
  SC --> UA
  AP --> UA
  AP --> AV
  AP --> AT
  HRC --> UH
  HRC --> HR
  HRC --> CSV
  HRC --> FD[fileDownload.ts]
```

## State of an entry

```mermaid
stateDiagram-v2
  [*] --> None
  None --> Pending_in: manager presses Clock in (client id kept)
  Pending_in --> Open: server stamps clock_in = now()
  Pending_in --> None: refused (former staff, already clocked in, shift not dated today or yesterday) - rolled back
  Open --> Pending_out: Clock out
  Pending_out --> Closed: server stamps clock_out = now()
  Pending_out --> Open: refused - rolled back
  Open --> Open: correction of clock_in (reason, ifUpdatedAt)
  Closed --> Corrected: correction (reason, ifUpdatedAt) - corrected_at set, history row
  Corrected --> Corrected: another correction
  Closed --> Closed: clock out again (retry) - stored row answered
  note right of Closed
    never deleted in the app, never reopened (clock_out cannot become null); purge_attendance only, after 5 years
  end note
```

The roster shift an entry points at gets a state too: once it has an entry it can change status but not date, person or template, and cannot be deleted.

## What else reads or is affected

| Module | Effect |
|---|---|
| Roster step (`scheduler.tsx`, `RosterSection`) | Rows of today's and yesterday's shifts get Clock in / Clock out (`renderShiftExtra`); the Attendance card sits under the roster. Removing a clocked shift now answers 409 `IN_USE_SHIFT`; moving it, 409 `SHIFT_HAS_ATTENDANCE` |
| Team (`remove_worker`, Former staff) | A person with entries is archived, never deleted; their shifts with entries stay even from today on. Former staff cannot clock in (409); an entry open when they were archived can be clocked out |
| Plans (`server/plans.ts`) | None of `clockIn`, `clockOut`, `correctAttendance` is gated (record of work done; `clockIn` was under the people limit until the CHG-111 fix). `FEATURE_GATES['export.hours']` is documented as not enforced; the PIN self-clock stays planned. Pricing and landing copy updated (no longer lists the hours export as missing) |
| Analytics (`explore.tsx`) | New Hours card under the insights, shown to managers only (`useViewer`, CHG-111 fix); reloads on focus with the rest. The existing "hours per worker" bars still use template clock length (not DST-exact); the new report uses elapsed time, so the two can differ by an hour on a DST night |
| Home | Not changed: it shows nothing about attendance yet |
| Forecast | Not changed: it reads published roster shifts, not clocked time |

## Trade-offs (stated)

- **Who records it.** DS 004-2006-TR art. 1 says workers record their own time. Members are not linked to worker rows yet, so the manager presses the button. Recorded as `source = 'manager'` and `created_by`; an inspector can see it was not self-recorded. A self clock (PIN or member login) is the next step and a new `source` value.
- **Server time is the transaction start** (`now()`), within milliseconds of the request; a device offline cannot clock in (no offline queue). Chosen over a device time, which a manager could set.
- **Corrections are typed as text** "YYYY-MM-DD HH:MM" in the business zone (no date picker exists in the app yet). A time inside a spring-forward gap reads as just after it; a repeated fall-back time as the earlier one. An untouched entry time keeps its stored seconds.
- **Late = 5 min grace**, not configurable per location yet; Peru has no legal default, the employer posts its own tolerance.
- **One business zone for the panel**: the Roster step shows times in the account's only (or first) location's zone. The report reads each shift in its own location's zone.
- **The purge after 5 years exists but is not scheduled** (`purge_attendance`); no history viewer in the app; the history is in the database and in Supabase's table viewer.
- **Planned times are a snapshot** (CHG-111 fix). An attended shift's plan is the template's times at clock in, stored on the entry; a shift without entries still reads the template's current times, as the existing analytics do. Chosen over refusing template edits: a refusal would block legitimate changes to future shifts and still leave older records reading the new times. Rows that existed before the migration were backfilled from the template as it was at migration time, which may already differ from the time of the shift.
- **"Today" on the Analytics hours card** is the device's date (as the rest of Analytics); the zone of each entry is the business's.
- **Native download** opens the share sheet with the CSV text (no file module added).
- **No DNI / RUC** in the entries file: Horario does not store them; art. 2 lists them, so the employer adds them for an inspection.
