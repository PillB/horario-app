/**
 * Shift templates, loaded from and saved through the secure proxy. Writes are
 * optimistic and roll back, returning the server's error, when the proxy
 * refuses them (CHG-088).
 */
import { useCallback, useRef } from 'react';

import { log } from '@/services/logger';
import {
  addShiftTemplates as addShiftTemplatesRequest,
  deleteShiftTemplate,
  fetchShiftTemplates,
  upsertShiftTemplate,
  type DbShiftTemplate,
  type MutationResult,
  type TemplateBatchOutcome,
  type UpsertTemplateResult,
} from '@/services/rosterService';
import type { ShiftTemplate } from '@/utils/schedulerMetrics';
import { newUuid, validateShiftTemplateInput, type ShiftTemplateInput } from '@/utils/schedulingValidation';
import { breakFields } from '@/utils/shiftBreak';
import { judgeRefusedEdit, removeById, restoreAt, upsertById, usePersistedList, type LoadResult } from './usePersistedList';

type TemplateFields = Pick<DbShiftTemplate, 'id' | 'name' | 'role' | 'startTime' | 'endTime' | 'coverage' | 'updatedAt' | 'breakMinutes' | 'breakStart' | 'breakPaid'>;

const dbToTemplate = (db: TemplateFields): ShiftTemplate => ({
  id: db.id,
  name: db.name,
  role: db.role,
  start: db.startTime,
  end: db.endTime,
  coverage: db.coverage,
  // CHG-128: a break only when it has minutes and a start (0 or an older proxy = none).
  ...(db.breakMinutes && db.breakStart ? { breakMinutes: db.breakMinutes, breakStart: db.breakStart, breakPaid: db.breakPaid === true } : {}),
  ...(db.updatedAt ? { updatedAt: db.updatedAt } : {}),
});

/** A validated template as the request's fields, its break included when it was sent. */
const toRequest = ({ break: plannedBreak, ...rest }: ShiftTemplateInput) => ({ ...rest, ...breakFields(plannedBreak) });

const loadTemplates = async (): Promise<LoadResult<ShiftTemplate>> => {
  const result = await fetchShiftTemplates();
  if (!result.ok) return result;
  log.debug('TEMPLATE', 'Templates loaded', { count: result.data.length });
  return { ok: true, data: result.data.map(dbToTemplate), truncated: result.truncated };
};

export type ShiftTemplateChanges = {
  name: string;
  role: string;
  startTime: string;
  endTime: string;
  coverage: number;
  /** CHG-128: 0 = no break; absent = keep the stored break (an edit) or none (a new template). */
  breakMinutes?: number;
  breakStart?: string | null;
  breakPaid?: boolean;
};

/** An edit's outcome; see UpdateWorkerResult in useWorkers. */
export type UpdateTemplateResult =
  | { success: true; alreadySaved?: boolean; error?: never }
  | { success: false; error: string; conflictUpdatedAt?: string };

/** `accountId` only names the tenant (a new one reloads); the proxy takes it from the session. */
export const useShiftTemplates = (accountId: string) => {
  const list = usePersistedList<ShiftTemplate>(accountId, loadTemplates);
  const { items, write, refresh, getItems } = list;

  const saveTemplate = useCallback(
    async (id: string, changes: ShiftTemplateChanges, isNew: boolean, ifUpdatedAt?: string): Promise<UpsertTemplateResult> => {
      const checked = validateShiftTemplateInput({ ...changes, id });
      if (!checked.ok) return { success: false, error: checked.error };
      const input = { ...toRequest(checked.value), id, accountId };
      const index = items.findIndex((t) => t.id === id);
      const previous = index === -1 ? null : items[index];
      const result = await write({
        id,
        apply: (prev) => upsertById(prev, dbToTemplate({ ...input, updatedAt: previous?.updatedAt })),
        // An edit saves only while the stored row is still the one this list read.
        commit: () => upsertShiftTemplate(input, ifUpdatedAt ?? previous?.updatedAt),
        rollback: (prev) => (previous ? prev.map((t) => (t.id === id ? previous : t)) : removeById(prev, id)),
        reconcile: (prev, r) => (r.success ? upsertById(prev, dbToTemplate(r.template)) : prev),
        // An edit reloads below, awaited, to judge the refusal; a new template reloads as usual.
        reloadOnFailure: isNew,
      });
      if (result.success) log.info('TEMPLATE', isNew ? 'Template added' : 'Template updated', { templateId: id });
      else log.warn('TEMPLATE', 'Template save rolled back', { templateId: id, reason: result.error });
      return result;
    },
    [accountId, items, write],
  );

  const addShiftTemplate = useCallback(
    (
      name: string, role: string, startTime: string, endTime: string, coverage: number,
      plannedBreak?: Pick<ShiftTemplateChanges, 'breakMinutes' | 'breakStart' | 'breakPaid'>,
    ): Promise<UpsertTemplateResult> =>
      saveTemplate(newUuid(), { name, role, startTime, endTime, coverage, ...plannedBreak }, true),
    [saveTemplate],
  );

  /** `ifUpdatedAt`: the row's `updatedAt` as the edit form read it (see useWorkers.updateWorker). */
  const updateShiftTemplate = useCallback(
    async (id: string, changes: ShiftTemplateChanges, ifUpdatedAt?: string): Promise<UpdateTemplateResult> => {
      const previous = items.find((t) => t.id === id);
      if (!previous) return { success: false, error: 'Template not found' };
      const result = await saveTemplate(id, changes, false, ifUpdatedAt);
      if (result.success) return { success: true };
      // Compare what the server stores (the validated, normalised values), not the raw form input.
      const checked = validateShiftTemplateInput({ ...changes, id });
      const { id: _id, ...wanted } = dbToTemplate(checked.ok ? { ...toRequest(checked.value), id } : { ...changes, id });
      // "No break" must be compared too: a stored row without a break has these fields absent (read as null).
      const noBreak = checked.ok && checked.value.break === null ? { breakMinutes: null, breakStart: null, breakPaid: null } : {};
      const outcome = judgeRefusedEdit(
        await refresh(), getItems(), id, { ...wanted, ...noBreak } as Partial<ShiftTemplate>, result.status, ifUpdatedAt ?? previous.updatedAt,
      );
      if (outcome.kind === 'saved') return { success: true, alreadySaved: true };
      if (outcome.kind === 'conflict') return { success: false, error: result.error, conflictUpdatedAt: outcome.row.updatedAt };
      return { success: false, error: result.error };
    },
    [getItems, items, refresh, saveTemplate],
  );

  /** Client ids of a batch not saved yet, by its content: sending the same set again reuses them. */
  const batchIdsRef = useRef(new Map<string, string[]>());

  /**
   * Adds several templates (a playbook) in one request, all or none (CHG-110).
   * The ids stay the same until the save succeeds, so a retry after a lost
   * answer is the same rows; the server skips a template equal to a stored one.
   * The list reloads afterwards either way: it shows what the server holds.
   */
  const addShiftTemplates = useCallback(
    async (templates: ShiftTemplateChanges[]): Promise<{ success: true; results: TemplateBatchOutcome[] } | { success: false; error: string }> => {
      const values: ShiftTemplateChanges[] = [];
      for (const template of templates) {
        const checked = validateShiftTemplateInput(template);
        if (!checked.ok) return { success: false, error: checked.error };
        const { id: _id, ...value } = toRequest(checked.value);
        values.push(value);
      }
      if (values.length === 0) return { success: false, error: 'Choose at least one template' };
      const key = JSON.stringify(values);
      const ids = batchIdsRef.current.get(key) ?? values.map(() => newUuid());
      batchIdsRef.current.set(key, ids);
      const result = await addShiftTemplatesRequest(values.map((v, i) => ({ ...v, id: ids[i] as string })));
      if (result.success) {
        batchIdsRef.current.delete(key);
        log.info('TEMPLATE', 'Templates added', { added: result.results.filter((r) => r.outcome === 'added').length });
      } else {
        log.warn('TEMPLATE', 'Template batch refused', { reason: result.error });
      }
      await refresh();
      return result.success ? result : { success: false, error: result.error };
    },
    [refresh],
  );

  /** The proxy refuses (409) while roster shifts use the template. */
  const removeShiftTemplate = useCallback(
    async (id: string): Promise<MutationResult> => {
      const index = items.findIndex((t) => t.id === id);
      if (index === -1) return { success: false, error: 'Template not found' };
      const previous = items[index];
      const result = await write({
        id,
        apply: (prev) => removeById(prev, id),
        commit: () => deleteShiftTemplate(id),
        rollback: (prev) => restoreAt(prev, previous, index),
      });
      if (!result.success) log.warn('TEMPLATE', 'Template delete rolled back', { templateId: id, reason: result.error });
      return result;
    },
    [items, write],
  );

  return {
    shiftTemplates: items,
    loading: list.loading,
    loaded: list.loaded,
    error: list.error,
    truncated: list.truncated,
    addShiftTemplate,
    addShiftTemplates,
    updateShiftTemplate,
    removeShiftTemplate,
    refresh: list.refresh,
  };
};
