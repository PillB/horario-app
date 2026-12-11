# Labor-law phase confirmations, 2026-12-11 (CHG-130)

The weekly labor-drift workflow (`labor-drift.yml`) failed on 2026-11-23, 2026-11-30 and
2026-12-07 because three dated phases start within 60 days and had no confirmation in
`PHASE_CONFIRMATIONS` (`services/labor/sourceReview.ts`). Each was checked against the primary
text on 2026-12-11. The values encoded in `services/labor/packs/americas.ts` already match; no
rule value changed.

## Brazil (pack `BR`)

Source: Emenda Constitucional nº 141, published in the Diário Oficial da União of 16.10.2026
(extra edition), consolidated text on planalto.gov.br (`Constituicao/Emendas/Emc/emc141.htm`),
read 2026-12-11.

| Path | Encoded | Text |
|---|---|---|
| `weeklyOrdinaryMax.hours` | 42 from 2026-12-16, 40 from 2027-12-16 | Art. 6 I: two months after publication the normal workweek "não excederá a 42 (quarenta e duas) horas semanais"; art. 6 II: 40 hours one year later |
| `weeklyRestDays.days` | 2 from 2026-12-16 | Art. 7 XV as amended: "repouso semanal remunerado de 2 (dois) dias, um dos quais preferencialmente aos domingos"; art. 10 I: in force two months after publication |

Not seen in a primary source (secondary reports only, so not relied on for the values): the
Supreme Court (STF) refused on 12.11.2026 to postpone the change in ADIs 8041 and 8042, and the
virtual plenary on those and ADIs 8051 / 8052 restarts on 14.12.2026. **Re-check this phase after
the 14 December judgment**: a ruling between 14 and 16 December would not be flagged by the
monitor once this confirmation is recorded.

## Mexico (pack `MX`)

Source: decree amending the Ley Federal del Trabajo, Diario Oficial de la Federación of
01.05.2026 (evening edition), SIDOF document 5786537 (sidof.segob.gob.mx), read 2026-12-11.
dof.gob.mx refuses automated reads (robots.txt), so the SIDOF copy of the same publication was
used.

| Path | Encoded | Text |
|---|---|---|
| `weeklyOrdinaryMax.hours` | 46 from 2027-01-01 (44 in 2028, 42 in 2029, 40 in 2030) | Art. 59: 40 hours; Transitorio Segundo phases it as 2026 48, 2027 46, 2028 44, 2029 42, 2030 40 |

No suspension or amendment was found.
