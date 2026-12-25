/** The Demand step's forms: defaults from stored data, and typed values that stay (CHG-161). */
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import { useDemandForms } from '@/hooks/useDemandForms';
import type { DemandForecast } from '@/services/demandForecast';

type Forms = ReturnType<typeof useDemandForms>;
type Sources = Parameters<typeof useDemandForms>[0];

const EMPTY: Sources = { workers: [], templates: [], roster: [], rosterLoaded: true, targets: [] };
const CAFE: Sources = {
  ...EMPTY,
  workers: [{ role: 'Salón' }],
  templates: [{ role: 'Barra', coverage: 1 }, { role: 'Barra', coverage: 1 }, { role: 'Cocina', coverage: 1 }],
};
const target = (role: string, required: number, notes?: string): DemandForecast =>
  ({ date: '2026-12-22', role, required, notes, source: 'override' }) as DemandForecast;

const onTargetEdit = jest.fn();
const onFallbackEdit = jest.fn();

const mount = (first: Sources) => {
  const state: { forms: Forms | null } = { forms: null };
  const Probe = ({ sources }: { sources: Sources }) => {
    state.forms = useDemandForms(sources, { onTargetEdit, onFallbackEdit });
    return null;
  };
  let root!: renderer.ReactTestRenderer;
  act(() => { root = renderer.create(<Probe sources={first} />); });
  return {
    get target() { return state.forms!.targetForm; },
    get fallback() { return state.forms!.fallbackForm; },
    type: (key: Parameters<Forms['updateTargetField']>[0], value: string) =>
      act(() => state.forms!.updateTargetField(key)(value)),
    typeFallback: (key: Parameters<Forms['updateFallbackField']>[0], value: string) =>
      act(() => state.forms!.updateFallbackField(key)(value)),
    update: (next: Sources) => act(() => root.update(<Probe sources={next} />)),
    unmount: () => act(() => root.unmount()),
  };
};

describe('useDemandForms', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('on an empty account invents no role, number or note (it said "Support", 4 and an English note)', () => {
    const forms = mount(EMPTY);
    expect(forms.fallback).toMatchObject({ role: '', days: '7', homogeneousDemand: '', shiftsPerDay: '', workersPerShift: '', notes: '' });
    expect(forms.target).toMatchObject({ role: '', required: '', notes: '' });
    forms.unmount();
  });

  it("starts on the first template's role with the people its templates plan", () => {
    const forms = mount(CAFE);
    expect(forms.fallback).toMatchObject({ role: 'Barra', homogeneousDemand: '2', notes: '' });
    expect(forms.target.role).toBe('Barra');
    // Another role brings its own number, until a number is typed.
    forms.typeFallback('role', 'Cocina');
    expect(forms.fallback.homogeneousDemand).toBe('1');
    forms.typeFallback('homogeneousDemand', '5');
    forms.typeFallback('role', 'Barra');
    expect(forms.fallback.homogeneousDemand).toBe('5');
    expect(onFallbackEdit).toHaveBeenCalledTimes(3);
    expect(onTargetEdit).not.toHaveBeenCalled();
    forms.unmount();
  });

  it('fills the defaults when the lists arrive, but never over what was typed', () => {
    const forms = mount({ ...EMPTY, rosterLoaded: false });
    forms.typeFallback('role', '');
    forms.type('role', 'Caja');
    forms.update(CAFE);
    // A field the manager emptied stays empty.
    expect(forms.fallback.role).toBe('');
    expect(forms.target.role).toBe('Caja');
    forms.unmount();
  });

  it('shows the stored number for a day and role, and lets it be changed', () => {
    const forms = mount({ ...CAFE, targets: [target('Cocina', 2, 'Feriado')] });
    forms.type('date', '2026-12-22');
    forms.type('role', 'Cocina');
    expect(forms.target).toEqual({ date: '2026-12-22', role: 'Cocina', required: '2', notes: 'Feriado' });
    // Before CHG-161 an effect put the stored 2 back on every keystroke.
    forms.type('required', '4');
    expect(forms.target.required).toBe('4');
    // Another role without demand keeps the typed number; back on the stored one its own shows again.
    forms.type('role', 'Barra');
    expect(forms.target.required).toBe('4');
    forms.type('role', 'Cocina');
    expect(forms.target.required).toBe('2');
    forms.unmount();
  });
});
