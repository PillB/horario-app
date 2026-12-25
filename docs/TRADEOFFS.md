# Trade-off ledger

Every trade-off taken gets a row here and a line in its pull request (AGENTS.md §1.4). Newest last; never renumber. Earlier ones are in `Claude_changes.md`, under "Trade-offs" of each entry.

| Id | Date | Trade-off | What it costs | When to look again |
|---|---|---|---|---|
| T1 | 2026-12-25 | Eight active review roles for a product with one owner; a small fix takes a single reviewer run instead of the full set | a defect outside that reviewer's subject can pass on a small fix | after ten recorded reviews |
| T2 | 2026-12-25 | Specialists decide the gates their expertise tests | a specialist can hold a change until one escalation to Pablo | when an escalation takes longer than a day |
| T3 | 2026-12-25 | Pablo decides every merge while a merge can become a release | merges wait when he is away | when deploys start from a release tag |
| T4 | 2026-12-25 | Reviewers are sessions of one model family | shared blind spots; they count as one vote | when a human or another family reviews |
| T5 | 2026-12-25 | Privacy beyond the legal minimum ranks below friction | a lawful but broader use of data can win over a stricter one | at the first privacy complaint |
| T6 | 2026-12-25 | Three reviewer runs only at the listed gates | one run can miss what three would find | when a missed defect traces to a single run |
| T7 | 2026-12-25 | Complexity ceiling lowered from 15 to 10 with today's functions baselined instead of split | 194 functions stay above the ceiling until touched; open branches may need a split | every quarter: the count must fall |
| T8 | 2026-12-25 | `AGENTS.md` holds what the setup prompt calls `AGENT.md` | a tool that looks for `AGENT.md` by name does not find it | if such a tool is adopted |
