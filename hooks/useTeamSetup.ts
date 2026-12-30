import { useCallback, useRef } from 'react';
import { useOptionalT } from '@/hooks/useOptionalT';

import { log } from '@/services/logger';
import { csvCell, unguardCell, type CsvDialect } from '@/utils/csv';
import { importWorkers, type DbShiftTemplate } from '@/services/rosterService';
import { IMPORT_WORKERS_MAX, labelProblem, NAME_MAX, newUuid, ROLE_MAX, SKILL_MAX, validateWorkerInput } from '@/utils/schedulingValidation';
import { normalizeEmail, normalizePhone } from '@/utils/workerContactValidation';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';
import { useWorkers, type WorkerWithAvailability } from '@/hooks/useWorkers';

// ─── Types ────────────────────────────────────────────────────────────────────

export type BulkImportResult = {
  imported: number;
  errors: string[];
};

export type TeamSetupHook = ReturnType<typeof useTeamSetup>;

// ─── CSV helpers ──────────────────────────────────────────────────────────────

/**
 * Parses a single CSV row into cells, respecting double-quoted fields that may
 * contain commas.  Returns null if the row is blank or a header sentinel.
 */
const parseCSVRow = (
  raw: string,
): string[] | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const cells: string[] = [];
  let current = '';
  let insideQuotes = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];

    if (ch === '"') {
      if (insideQuotes && trimmed[i + 1] === '"') {
        // escaped quote
        current += '"';
        i++;
      } else {
        insideQuotes = !insideQuotes;
      }
    } else if (ch === ',' && !insideQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
};

/** The team file is pasted text, comma-separated in every locale (no byte order mark). */
const TEAM_CSV: CsvDialect = { separator: ',', decimal: '.' };

type TeamRow = { name: string; role: string; skills: string[]; phone?: string | null; email?: string | null };
type Translate = (key: string, params?: Record<string, string>) => string;

type TeamLabel = ['name' | 'role' | 'skills', string, number];
const LABEL_MESSAGE = { tooLong: 'csvErrors.textTooLong', control: 'csvErrors.textControl', invisible: 'csvErrors.textInvisible' } as const;

/**
 * The first name, role or skill the server would refuse, worded in the screen's language with its
 * column (QA round 2026-12-30: the validator's English sentence used to land inside the Spanish row
 * error). Missing values are reported before this, by their own messages.
 */
const teamLabelError = (labels: TeamLabel[], row: number, t: Translate): string | null => {
  for (const [column, value, max] of labels) {
    const problem = labelProblem(value, max);
    if (problem && problem !== 'missing') {
      return t(LABEL_MESSAGE[problem], { row: String(row), field: t(`csvErrors.columns.${column}`), ...(problem === 'tooLong' ? { max: String(max) } : {}) });
    }
  }
  return null;
};

/**
 * One CSV row (name, role, skills, phone, email) as a person to import, or the
 * row's error. Phone and email are optional (CHG-111); a phone without a
 * country code is read as Peru's, like the worker form.
 */
export const readTeamRow = (cells: string[], row: number, t: Translate): { row: TeamRow } | { error: string } => {
  // A cell the export guarded against formulas ("'=…", "'+51…") is read as it was saved (CHG-163).
  const [name = '', role = '', skillsRaw = '', phoneRaw = '', emailRaw = ''] = cells.map(unguardCell);
  if (!name) return { error: t('csvErrors.nameRequired', { row: String(row) }) };
  if (!role) return { error: t('csvErrors.roleRequired', { row: String(row), name }) };
  const phone = normalizePhone(phoneRaw);
  if (!phone.ok) return { error: t('csvErrors.rowError', { row: String(row), error: t(`workerContact.errors.${phone.code}`) }) };
  const email = normalizeEmail(emailRaw);
  if (!email.ok) return { error: t('csvErrors.rowError', { row: String(row), error: t(`workerContact.errors.${email.code}`) }) };
  const skills = skillsRaw.split('|').map((s) => s.trim()).filter(Boolean);
  const labelError = teamLabelError([['name', name, NAME_MAX], ['role', role, ROLE_MAX], ...skills.map((s): TeamLabel => ['skills', s, SKILL_MAX])], row, t);
  if (labelError) return { error: labelError };
  const checked = validateWorkerInput({ name, role, skills, phone: phone.value, email: email.value });
  if (!checked.ok) return { error: t('csvErrors.rowError', { row: String(row), error: checked.error }) };
  const { name: n, role: r, skills: k } = checked.value;
  return { row: { name: n, role: r, skills: k, ...(phone.value ? { phone: phone.value } : {}), ...(email.value ? { email: email.value } : {}) } };
};

// ─── Hook ─────────────────────────────────────────────────────────────────────

/**
 * Reads a whole team file: a header row ("name" in the first cell) is skipped,
 * blank rows are ignored, and every other row is checked. All or nothing: with
 * a bad row no row is returned, so the file is fixed and imported once. More
 * people than the proxy takes in one import (IMPORT_WORKERS_MAX) is an error in
 * the screen's language (QA round 2026-12-28: 201 people showed the proxy's
 * English refusal).
 */
export const readTeamCsv = (csv: string, t: Translate): { rows: TeamRow[]; errors: string[] } => {
  const lines = csv.split(/\r?\n/);
  const errors: string[] = [];
  const rows: TeamRow[] = [];
  const firstRow = parseCSVRow(lines[0] ?? '');
  const startIndex = firstRow && /^name$/i.test(firstRow[0] ?? '') ? 1 : 0;
  for (let i = startIndex; i < lines.length; i++) {
    const cells = parseCSVRow(lines[i] ?? '');
    if (cells === null) continue; // blank row
    const read = readTeamRow(cells, i + 1, t);
    if ('error' in read) errors.push(read.error);
    else rows.push(read.row);
  }
  if (errors.length) return { rows: [], errors };
  if (rows.length > IMPORT_WORKERS_MAX) {
    return { rows: [], errors: [t('csvErrors.tooManyRows', { max: String(IMPORT_WORKERS_MAX) })] };
  }
  return { rows, errors };
};

/**
 * useTeamSetup
 *
 * Wraps `useWorkers` and layers on:
 *  - `bulkImportWorkers`              — CSV → workers
 *  - `validateWorkerAgainstTemplates` — role-guard check
 *  - `exportWorkersCSV`               — dump current workers as CSV
 */
export const useTeamSetup = (accountId: string) => {
  const workersHook = useWorkers(accountId);
  const { workers, refresh } = workersHook;
  const importIdsRef = useRef<{ csv: string; ids: string[] } | null>(null);
  const t = useOptionalT();

  // ── bulkImportWorkers ───────────────────────────────────────────────────────

  /**
   * Parses a CSV string whose columns are: name, role, skills, phone, email
   * (skills is a pipe-separated list, e.g. "opening|closing|barista"; phone
   * and email may be left out).
   *
   * A header row is detected by checking whether the first non-blank row's
   * first cell matches /^name$/i.  If so, it is skipped.
   *
   * Every row is checked first. With a bad row nothing is imported and the row
   * errors are returned; otherwise all people are saved in one request.
   */
  const bulkImportWorkers = useCallback(
    async (csv: string): Promise<BulkImportResult> => {
      const { rows, errors } = readTeamCsv(csv, t);
      if (errors.length || rows.length === 0) return { imported: 0, errors };

      // The ids belong to this exact text: if the answer is lost and the same
      // text is imported again, the server recognises the people it already saved.
      if (importIdsRef.current?.csv !== csv || importIdsRef.current.ids.length !== rows.length) {
        importIdsRef.current = { csv, ids: rows.map(() => newUuid()) };
      }
      const ids = importIdsRef.current.ids;
      const result = await importWorkers(rows.map((row, i) => ({ ...row, id: ids[i] as string })));
      if (!result.success) {
        log.warn('UI', 'Bulk import refused', { reason: result.error });
        return { imported: 0, errors: [result.error] };
      }
      importIdsRef.current = null;
      void refresh();
      log.info('UI', 'Bulk import complete', { imported: result.added });
      return { imported: result.added, errors: [] };
    },
    [refresh, t],
  );

  // ── validateWorkerAgainstTemplates ──────────────────────────────────────────

  /**
   * Returns a human-readable error string when no template in `templates`
   * matches the worker's role, or `null` when the worker is valid.
   *
   * Accepts either `ShiftTemplate` (UI layer) or `DbShiftTemplate` (DB layer)
   * so callers are not forced to convert.
   */
  const validateWorkerAgainstTemplates = useCallback(
    (
      worker: Pick<WorkerWithAvailability, 'name' | 'role'>,
      templates: (ShiftTemplate | DbShiftTemplate)[],
    ): string | null => {
      if (templates.length === 0) {
        // No templates exist yet — warn but do not block
        return null;
      }

      const matchingTemplate = templates.find((t) => {
        const templateRole =
          'role' in t ? t.role : (t as DbShiftTemplate).role;
        return templateRole.trim().toLowerCase() === worker.role.trim().toLowerCase();
      });

      if (!matchingTemplate) {
        const knownRoles = [
          ...new Set(
            templates.map((t) => ('role' in t ? t.role : (t as DbShiftTemplate).role)),
          ),
        ].join(', ');
        return (
          `Worker "${worker.name}" has role "${worker.role}" which does not match ` +
          `any shift template. Known roles: ${knownRoles || 'none'}.`
        );
      }

      return null;
    },
    [],
  );

  // ── exportWorkersCSV ────────────────────────────────────────────────────────

  /**
   * Serialises the current in-memory worker list to a CSV string.
   *
   * Columns: name, role, skills (pipe-separated), phone, email
   *
   * The first row is always the header: name,role,skills,phone,email
   */
  const exportWorkersCSV = useCallback((): string => {
    const header = 'name,role,skills,phone,email';

    const rows = workers.map((w) =>
      // csvCell quotes like before and also guards a cell a spreadsheet would run as a formula
      // (a name starting with "=", a phone starting with "+"; OWASP CSV injection, CHG-163).
      [w.name, w.role, w.skills.join('|'), w.phone ?? '', w.email ?? ''].map((cell) => csvCell(cell, TEAM_CSV)).join(','),
    );

    return [header, ...rows].join('\n');
  }, [workers]);

  // ── Public surface ──────────────────────────────────────────────────────────

  return {
    ...workersHook,
    bulkImportWorkers,
    validateWorkerAgainstTemplates,
    exportWorkersCSV,
  };
};