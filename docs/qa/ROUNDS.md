# Six-hourly QA rounds (CHG-153)

Pablo asked on 2026-12-25 for a round at least every six hours that uses the app like a real user, tries to break it, fixes what breaks, and keeps track of predictions against reality for the app's statistical parts (the demand forecaster and the auto-assign solver; the app has no pose detection or other trained model). This file is the protocol the scheduled task follows, and the record of how it was designed.

## What one round does

1. **Update.** Fetch `main`; `npm ci` only when the lockfile changed; start dockerd detached (`sudo setsid nohup dockerd &`; a plain background start died with the shell in round 2), the local Supabase and the dev server with the local auth bypass, on a fresh tenant (`HORARIO_DEV_ACCOUNT_ID=qa-<round>-<time>`).
2. **Gates, only when the code changed** since the last round that ran them (AGENTS.md §7: no re-run without a change): `npx tsc --noEmit`, `npm run lint`, `npm run lint:complexity`, `npx jest --ci`. On a change to dates, zones, packs or plans, `npm run test:drift` too. `npm run labor:drift` every round (the law changes without a commit).
3. **Forecaster and solver on fresh seeds:** `npm run qa:ml-round` with `QA_LEDGER=/mnt/project-files/qa/rounds/ledger.jsonl` and the gate results in `QA_CHECKS` as booleans, for example `{"tsc":true,"lint":true,"complexity":true,"jest":true,"explorer":false}` (known names: tsc, lint, complexity, jest, explorer, drift; anything else is refused, CHG-156). Run the explorer first so its outcome goes in. It takes the next unused seed block, scores every simulated business on 24 new series and the solver on 4 new instances, appends one record, and rewrites `ledger.md` and `ledger.html` beside the ledger.
4. **Explorer:** `HORARIO_EXPLORE=1 npx playwright test e2e/explore.spec.ts --trace off` with `EXPLORE_SEED=<round number>`, `EXPLORE_MINUTES=12`, `EXPLORE_COVERAGE=/mnt/project-files/qa/rounds/explore-coverage.json`. Desk (1280 px) and phone (390 px) widths alternate.
5. **Triage.** A finding counts only after it reproduces once more (same page, same steps from the trail); one that does not is written down as a flake, with the count of flakes per round, so the flake rate is tracked too.
6. **Fix.** A clear defect gets a failing test first, then the fix, on the thread branch (AGENTS.md §2, §3). Fixes from the rounds of one day go into one pull request, unless one is about security or lost data, which gets its own at once.
7. **Report.** `/mnt/project-files/qa/rounds/YYYY-MM-DDTHH.md`: commit, what ran with its numbers, findings with their seed and trail, what was fixed, and the predictions-vs-reality table from `ledger.md`. A message to Pablo only for a failed gate, a contradicted claim, a PR that needs him, or a finding worth his attention.

## Predictions vs reality

The claims are written in `scripts/qa/ledger.ts` (`CLAIMS`) from CLAUDE.md as it stood before the first round, so no round can move the target after seeing its data:

| Claim | Band | Source |
|---|---|---|
| 80 % intervals cover, stable demand | 83–88 % | CLAUDE.md §4 |
| 80 % intervals cover, after a level shift | 75–78 % | CLAUDE.md §4 (76–77 %, ± 1 point for rounding) |
| The plan meets demand, stable demand | ≥ 80 % of days | service level 80 % |
| Skill against seasonal naive | > 0 | AGENTS.md §1 |

- **Unit: one series.** Days inside a series overlap and are correlated; intervals resample whole series (percentile bootstrap). A Wilson interval over days would be far too narrow.
- **Pooling.** Each round adds 24 series per row; the pooled interval narrows as rounds go by. Because the data are looked at after every round, an alarm needs the pooled interval at a Bonferroni level over all the round's checks to lie wholly outside the claimed band, and at least 12 series.
- **Seeds never repeat.** Rounds start at seed 100 000 in blocks of 1 000; development used 0–999. `nextRound` refuses a ledger with a reused block.
- **Solver properties, zero tolerance:** on every fresh instance the exact engine fills at least what the greedy fills, never more than its own proven bound or the positions, the independent re-check drops nothing, and a week answers within 10 s + 5 s.
- **Calibrating the process itself.** Before each check, the round's chance that it passes comes from its history (rule of succession); the Brier score over all rounds says whether the rounds know where the app is fragile.

## Design, reviewed in six passes

Each pass asked how the best practitioner (a test lead, a forecasting statistician, an SRE) would reject the previous version.

1. **Run the daily checklist four times a day.** Rejected: with no commit between rounds every gate gives the same answer; four times the compute for no new evidence.
2. **Every round adds new evidence:** a new explorer seed, new forecast series, new solver instances, a different hour of the day (date boundaries in Lima, Madrid and Kiritimati move). Rejected as incomplete: nothing was predicted before the run, so "prediction vs reality" could only be judged after the fact.
3. **Preregister:** the claims are fixed in code before round 1; the pass chance of each check is written before it runs and scored with Brier. Rejected as stated: pooling days of one series treats correlated days as independent, and checking ten rows every round at 95 % raises a false alarm about every second day.
4. **Fix the statistics:** series as the unit, bootstrap over series, Bonferroni over the round's checks, a minimum of 12 series. Measured while designing: 6 fresh series made the level-shift coverage look like 72.5 % against a claim of 76–77 %; 36 fresh series gave 76.3 % [75.0, 77.6]. The claim held; one small round would have raised a false alarm. Rejected as incomplete: random clicking finds crashes, not wrong numbers.
5. **Oracles in the browser:** after every step the page is checked for leaked values (NaN, undefined, a raw translation key, Invalid Date), horizontal overflow at phone width, the error boundary, console errors and 5xx; hostile inputs (DST-gap times, 24:00, impossible dates, 300 characters, markup, SQL text, right-to-left override, emoji) go into every field; a browser dialog is a finding, which catches script injection. Choices are weighted towards controls no round has touched, so coverage grows. Rejected as stated: a dev server's first compile and timing noise would file flakes as defects, and a pull request every six hours would flood the reviewer.
6. **Triage and cadence:** a finding must reproduce before it is filed and flakes are counted; fixes are batched per day; messages go out only when something needs Pablo. Reports are one file per round plus a dashboard rebuilt from the ledger.

## Limits, on purpose

- **No real reality yet.** No business uses the app (no production deployment exists), so "reality" is simulated series and the public bike-sharing data. Once a deployment has real history, the round should score each stored forecast against the shifts that were then worked (`forecast_checked` events already store the forecast); that is the first thing to add.
- **The 80 % interval covers 85–86 % on stable demand.** That is inside the stated claim. Measured in round 2 on 24 fresh 365-day series per process: an actual falls exactly on a bound on 0.0–0.1 % of days for the Poisson, negative-binomial, trend and level-shift processes, so integer demand does not explain the excess. The excess comes from the split-conformal order statistic, which keeps coverage at or above nominal and overshoots by up to about 1/(n + 1) per tail on short backtests. It was chosen on purpose in CHG-114, over the interpolated quantile that pulls the tails in on small samples. Bounds are display-only; the plan uses the service-level quantile, which meets demand on 80–86 % of days. The two exceptions are closed-sunday (14 % of days on a bound, because a closed day's 0–0 interval always covers) and small-team (18 %, counts of 0–3); a randomized PIT puts them at 81 % and 78 %.
- **The explorer runs on the web build only,** in Chromium, on a dev server. No device, no Safari, no slow network.
- **Twelve minutes of exploration** reaches a few hundred steps per round; the full click sweep (`HORARIO_SWEEP=1`) still exists for depth.
