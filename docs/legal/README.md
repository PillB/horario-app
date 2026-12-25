# Terms of Service and Privacy Policy

Pages: `/terms` (`app/terms.tsx`) and `/privacy` (`app/privacy.tsx`), English and Spanish, rendered by `components/legal/LegalDocument.tsx` from `legal.*` in `locales/en.ts` and `locales/es.ts`. Linked from the landing page footer, sign-in, sign-up, the plans screen (`components/PricingModal.tsx`) and Profile (`components/legal/LegalLinks.tsx`). Both are public: they sit at the app root, outside the `(tabs)` group whose layout sends signed-out visitors to `/welcome`.

**Status: draft, not reviewed by a lawyer.** Both pages show "Draft: pending legal review" until `LEGAL_REVIEWED` in `constants/legal.ts` is `true`. Written 2026-11-30 (CHG-111) from the code on `main` at 0e25d71 and the sources below. It is not legal advice.

## Placeholders to fill (one place: `constants/legal.ts`, `LEGAL_FACTS`)

Every `null` renders as "[Pending: …]" / "[Pendiente: …]" on both pages. Paddle requires the same exact legal name in the Terms and the Privacy Policy.

| Key | What | Who |
|---|---|---|
| `entityName` | Registered legal name (razón social) of the company that runs Horario | Owner |
| `ruc` | RUC (11 digits), or the company number where it is registered | Owner |
| `address` | Registered address (domicilio legal) | Owner |
| `contactEmail` | Email for questions, complaints and privacy (ARCO) requests | Owner |
| `governingCity` | City whose courts hear disputes (Lima is the usual choice; lawyer to confirm) | Lawyer |
| `refundDays` | Refund window in days. Paddle accepts 14 to 90; `SETUP_PADDLE.md` suggests 14 | Owner + lawyer |
| `noticeDays` | Notice before a price change or a material change of the terms | Owner + lawyer |
| `deletionDays` | Days after closing an account until its data, backups included, is deleted. Must fit Supabase's backup retention, and the Regulation's 2-year maximum for a processor (art. 31.2) | Owner (after Supabase is set up) |
| `anpdRegistration` | Code of Horario's data banks (and the cross-border flow notice) in the Registro Nacional de Protección de Datos Personales | Owner, after registering |
| `hosting` | Web host and server country (Vercel is planned, `docs/architecture/STACK.md`) | Owner |
| `databaseRegion` | Supabase project region (projects not created yet) | Owner |
| `liabilityCap` | Liability cap, if any (e.g. fees paid in the last 12 months) | Lawyer |

Then: update `LEGAL_LAST_UPDATED` on every text change, and set `LEGAL_REVIEWED = true` only after the review. `app/__tests__/legal.test.tsx` fails while a fact is filled but the "nothing is invented" test still expects `null` — update that test in the same change, on purpose.

## What the text says Horario does, and where that was checked

| Claim | Code |
|---|---|
| Staff data: name, role, skills, birth date, night worker, weekly-limit opt-out, no fixed hours, former staff | `supabase/migrations/20260327000001_core_tables.sql`, `20261020000002_worker_labor_attributes.sql`, `20261130000115` (`archived_at`) |
| Contact details "if the business adds them" | Being added in another thread; worded generically on purpose |
| Availability, days off with reason | `worker_availability`, `worker_time_off` |
| Roster incl. published time and "marked as told" | `roster`, `roster.published_at`, `notified` |
| Shift notes stored, never sent | `shift_messages` (status `pending`, no sender exists, STACK.md) |
| Locations, detected hint, change history with actor | `locations.detected_hint`, `location_history` |
| Sales uploads without customer names | `pos_sales` (date, revenue, covers, notes) |
| Billing: Paddle ids, plan, quantity, status, dates, full webhook payloads | `subscriptions`, `paddle_events.payload` (`app/api/paddle-webhook+api.ts`) |
| Plan history (who granted, why) | `account_entitlements` |
| Device-only items | `@horario:language`, `horario.tour`, `horario.tourSeen`, `horario:hiddenCard:*`, `horario.inviteCode`, `horario:activation`, `horario:ttfs`, `@horario:shiftNotes:*`, `horario:syncQueue`, `horario:analytics:events` (max 200; `services/analyticsTransport.ts` has no endpoint configured, so nothing is sent), `streak::*`, legacy days-off keys |
| IP country hint not stored as an IP | `app/api/geo-hint+api.ts` echoes `x-equipara-ip-*` (set by the Worker from Cloudflare's geolocation, CHG-165); only the derived country/region/city/zone is saved, inside `detected_hint`, when the user saves a location |
| Logs | `console.error` in `app/api/*` and `server/*`: error codes and messages, can contain ids and dates |
| Former staff keep past shifts and days off; availability and upcoming shifts deleted | `remove_worker()`, migration `20261130000115` (CHG-110) |
| Location history kept at least 2 years | `purge_location_history()` refuses younger rows (`20261021000091`) |
| Admins write, members read | `MANAGER_ACTIONS` in `app/api/secure-proxy+api.ts` |
| Trial 14 days Pro, then Gratis; read-only over limits | `constants/pricing.ts`, `server/plans.ts` |

The test `privacy inventory covers every table` scans `supabase/migrations` for `CREATE TABLE` and fails when a table has no entry in `TABLE_PRIVACY` (or an entry names a table that no longer exists), and when a table marked "no personal data" has a column that points at a person. **A new table must get an entry, and the Privacy Policy text a sentence, in the same PR.** The device-storage list above is not guarded by a test (keys are built in several ways); review it when a new storage key is added.

## Sources (read 2026-11-30)

Peru:
- Ley 29733, Ley de Protección de Datos Personales: arts. 13.5 (consent prior, informed, express, unequivocal), 14.5 (no consent needed for data necessary for a contract), 15 (cross-border flows), 18 (right to information), 19–22 (access, rectification/deletion, prevent supply, objection), 24 (complaint to the Authority), 30 (processing services), 34 (Registro Nacional). Text: https://diariooficial.elperuano.pe/Normas/obtenerDocumento?idNorma=23
- Reglamento, Decreto Supremo 016-2024-JUS (replaces DS 003-2013-JUS; in force 2025-03-31): art. 6.1 (minimum contents of the information duty: controller identity and address, purposes, recipients, data bank, transfers, automated decisions and profiling, retention, how to exercise rights), art. 7 (a privacy policy does not replace consent), art. 22 and 25 (minors: 14–17 can consent; under 14 parents), art. 29 and 31–32 (processor contract, no transfer, max 2 years retention after the service, sub-processors need authorization), art. 34 (breach notice to the ANPD and to data subjects within 48 hours), art. 36 (processor informs the controller immediately), art. 37 (data protection officer when required), art. 42–45 (registration of data banks, free, automatic approval), art. 13, 18–21 (transfers, adequacy, model clauses; art. 21.2 cross-border flows notified and registered), art. 69–71 (answer times in business days: 8 information, 20 access, 10 rectification/cancellation/objection; one extension). Text: https://www.congreso.gob.pe/Docs/DGP/DIDP/files/ds_016-2024-jus.pdf ; entry into force: https://www.elperuano.pe/noticia/266995-minjusdh-el-lunes-31-regira-nuevo-reglamento-de-ley ; summary of changes: https://www.elperuano.pe/noticia/259141--peru-fortalece-la-proteccion-de-datos-estos-son-los-principales-cambios-del-nuevo-reglamento
- Ley 29571, Código de Protección y Defensa del Consumidor: art. IV.1 (consumer; 1.2 micro-entrepreneurs with information asymmetry), art. 2 (information truthful, sufficient, easy to understand), art. 49 (abusive clauses), art. 50.a (clauses excluding liability for intent or negligence are void). Text: https://diariooficial.elperuano.pe/Normas/obtenerDocumento?idNorma=17
- Work-time records kept 5 years: DS 004-2006-TR art. 6 and DL 1310 art. 3.4; the Supreme Court (Cas. 6773-2023-La Libertad) held that the 5-year limit does not end the employer's duty to cooperate with evidence. https://elperuano.pe/noticia/296836-horas-extras-corte-suprema-fija-doctrina-obligatoria-sobre-registros-laborales
- Libro de Reclamaciones: DS 011-2011-PCM (not yet decided whether it applies, see below). https://www.inei.gob.pe/media/libro_reclamaciones/DS011_2011_PCM.pdf

Paddle:
- What Paddle requires in the seller's Terms, Privacy and Refund pages (merchant-of-record sentence, exact legal name, Paddle named as recipient, refund window 14–90 days, no "no refunds"): https://developer.paddle.com/embedded-billing-partner-skills/.well-known/skills/draft-seller-policies/SKILL.md
- Buyer terms (reseller entity by buyer location: Paddle.com Inc. US, Paddle.com (Canada) Ltd, Paddle.com Market Limited elsewhere): https://www.paddle.com/legal/checkout-buyer-terms
- Refund policy (discretionary within 14 days; statutory withdrawal by country; requests via paddle.net): https://www.paddle.com/legal/refund-policy
- Privacy notice: https://www.paddle.com/legal/privacy

EU (from memory, not re-checked this session): GDPR (Regulation (EU) 2016/679) art. 3(2) territorial scope, 6(1)(b) contract basis, 13 information, 15–22 rights, 28 processor terms, 33–34 breach notice, 44–49 transfers. https://eur-lex.europa.eu/eli/reg/2016/679/oj

## What a lawyer must still check

1. **Controller / processor split.** The text makes the employer the controller of staff data and Horario its processor (Ley 29733 art. 30; Reglamento art. III.10, 29–32; GDPR art. 28), and Horario the controller of account, billing and site data. Confirm, and whether a signed data processing agreement is needed (the Privacy Policy section 12 only summarizes it and offers the full one "on request" — it does not exist yet).
2. **Registration with the ANPD.** Horario's own data banks (account holders, billing contacts) likely need registration (Reglamento art. 42–45), and the cross-border flows to Clerk (US), Supabase, Paddle and the host need notice (art. 21.2). The policy says they are registered "under code [Pending]": do it before launch or change the sentence.
3. **International transfers.** The text relies on the providers' data processing terms with contract clauses. Check that Clerk, Supabase, Paddle and the host each offer them, and whether consent is also needed (Reglamento art. 13.1 says every transfer needs consent unless an exception of art. 14 of the Law applies).
4. **Consent at sign-up.** Sign-up shows "By creating an account you accept the Terms of Service. The Privacy Policy explains what we store and why." with links; there is no checkbox. Processing for the contract needs no consent (Ley 29733 art. 14.5); confirm that nothing else Horario does needs separate consent (art. 7 of the Reglamento: a privacy policy is not consent).
5. **Deletion.** There is no "close account" button and no self-service erasure; requests go to the contact email. Former staff who worked shifts are archived, not erased, and there is no path to erase them fully (CHG-110 decision, for the employer's 5-year records). `account_entitlements` and `paddle_events` cannot be deleted by the service role at all. A lawyer should set retention periods for these, and the engineering follow-up is an erasure path that still respects them.
6. **Data protection officer.** Reglamento art. 37 requires one in some cases (large volume, sensitive data). Probably not required at launch; confirm.
7. **Minors.** Workers can be 13+ (`MIN_WORKER_AGE`). The text puts the consent and protections on the employer. Confirm for Peru (Reglamento art. 22, 25) and for the EU packs.
8. **Free-text sensitive data.** Day-off reasons and notes could contain health data (sensitive under Ley 29733 art. 2). The Terms ask customers not to enter it; there is no technical filter.
9. **Consumer law.** Horario is B2B, but a micro-entrepreneur may be a consumer (Ley 29571 art. IV.1.2). Decide whether a virtual Libro de Reclamaciones is required on the site, and whether Paddle (as merchant of record and seller of the subscription) or Horario carries that duty for paid plans.
10. **Liability clause.** The cap is a placeholder; the exclusions are worded to respect Ley 29571 art. 50.a and Civil Code art. 1328 (no exclusion for dolo or culpa inexcusable). Confirm wording and enforceability in an adhesion contract.
11. **Refund window and notice periods.** Owner choice within Paddle's 14–90 day range; confirm against Peruvian consumer rules for any consumer buyers.
12. **Governing law and courts.** Peru and a city placeholder; check what happens for EU customers (GDPR and consumer rules of their country) and whether Paddle's terms already govern the purchase.
13. **Language.** Spanish and English versions must say the same; decide which one prevails (usually Spanish for Peru) and add a sentence.
14. **Automated decisions.** Section 5 describes auto-assign as a suggestion a manager applies. Confirm this is enough for Reglamento art. 6.1 (automated decisions and profiling) and GDPR art. 22.
15. **Security incident wording.** The text promises to tell the business "right away" (art. 36) and to notify within 48 hours for data Horario controls (art. 34). Confirm and set up the internal procedure (there is none yet).

## Engineering follow-ups (not done in CHG-111)

- Close-account and data-export actions in the app (today: email request; the team CSV export exists).
- A retention job for `paddle_events` / `account_entitlements` once periods are decided.
- A test that guards the device-storage list above.
- Other locales (de, fr, it, zh, sw, tl, hi) fall back to English for `legal.*`.
