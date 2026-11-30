/**
 * AdvancedControls (CHG-110).
 * - Headers toggle their section and say so (aria-expanded). A closed section's
 *   body is not rendered: before, it stayed in the page at height 0, clipped, so
 *   its buttons were in the tab order and a click on one hit the card around it
 *   (Playwright sweep: "<div ...> intercepts pointer events").
 * - Only the limits auto-assign uses are offered (rest, weekly hours), and they
 *   are saved for the picked location; a value the law already meets is explained.
 */
import React from 'react';
import renderer, { act, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import { AdvancedControls } from '../scheduler/AdvancedControls';
import type { BusinessLocation } from '@/utils/locationValidation';

jest.mock('@/contexts/LocaleContext', () => {
  const { en } = jest.requireActual('@/locales/en');
  const resolve = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], en);
  return {
    useT: () => ({
      t: (path: string, params?: Record<string, string>) => {
        const value = resolve(path);
        if (typeof value !== 'string') return path;
        return value.replace(/\{(\w+)\}/g, (_: string, k: string) => params?.[k] ?? `{${k}}`);
      },
    }),
  };
});

const berlin: BusinessLocation = {
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Mitte',
  countryCode: 'DE',
  regionCode: null,
  cityCode: null,
  jurisdictionCode: 'DE',
  timeZone: 'Europe/Berlin',
  industry: 'full_service_restaurant',
  employerHeadcount: null,
  locationsCount: null,
  detectedHint: null,
  overrides: [{ rule: 'rest.minHours', value: 12 }],
  confirmedBy: 'user_x',
  confirmedAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00.123456+00:00',
};

const header = (tree: ReactTestRenderer, title: string): ReactTestInstance =>
  tree.root.find((n) => n.props.accessibilityRole === 'button' && typeof n.props.onPress === 'function'
    && typeof n.props.accessibilityLabel === 'string' && n.props.accessibilityLabel.startsWith(title) && 'aria-expanded' in n.props);
const inputs = (tree: ReactTestRenderer) => tree.root.findAll((n) => typeof n.type === 'string' && typeof n.props.onChangeText === 'function' && n.props.keyboardType === 'number-pad');
const labels = (tree: ReactTestRenderer) =>
  tree.root.findAll((n) => typeof n.props.accessibilityLabel === 'string' && typeof n.type === 'string').map((n) => n.props.accessibilityLabel as string);
const notice = (tree: ReactTestRenderer) => tree.root.findAll((n) => n.props.testID === 'advanced-controls-notice' && typeof n.type !== 'string')[0]?.props.children;

const mount = (location: BusinessLocation | null, onSave = jest.fn(async () => ({ ok: true as const }))) => {
  let tree!: ReactTestRenderer;
  act(() => { tree = renderer.create(<AdvancedControls location={location} onSave={onSave} />); });
  return { tree, onSave };
};

describe('AdvancedControls', () => {
  it('opens and closes each section from its header, says so with aria-expanded, and renders nothing hidden', () => {
    const { tree } = mount(berlin);
    const outer = () => header(tree, 'Advanced controls');
    expect(outer().props['aria-expanded']).toBe(false);
    // Closed: no field or preset is in the page (nothing clipped for a click or a Tab to reach).
    expect(inputs(tree)).toEqual([]);
    expect(labels(tree)).not.toContain('Restaurant');

    act(() => outer().props.onPress());
    expect(outer().props['aria-expanded']).toBe(true);
    expect(header(tree, 'Shift constraints').props['aria-expanded']).toBe(true);
    expect(inputs(tree)).toHaveLength(2);

    const presets = () => header(tree, 'Industry presets');
    expect(presets().props['aria-expanded']).toBe(false);
    act(() => presets().props.onPress());
    expect(presets().props['aria-expanded']).toBe(true);
    expect(labels(tree)).toContain('Restaurant');

    act(() => outer().props.onPress());
    expect(inputs(tree)).toEqual([]);
  });

  it('offers only the limits auto-assign uses, filled from the stored location', () => {
    const { tree } = mount(berlin);
    act(() => header(tree, 'Advanced controls').props.onPress());
    expect(inputs(tree).map((i) => i.props.value)).toEqual(['12', '']);
    const all = labels(tree).join(' | ');
    expect(all).not.toMatch(/shift length|per-location|Location names/i);
  });

  it('explains a rest the law already requires instead of saving it', async () => {
    const { tree, onSave } = mount(berlin);
    act(() => header(tree, 'Advanced controls').props.onPress());
    act(() => inputs(tree)[0].props.onChangeText('10'));
    await act(async () => { tree.root.findByProps({ testID: 'advanced-controls-save' }).props.onPress(); });
    expect(onSave).not.toHaveBeenCalled();
    expect(notice(tree)).toBe(
      'The law in Germany already requires at least 11 h of rest between shifts, so 10 h adds nothing and was not saved. Enter more than 11 h, or leave the field empty.',
    );
  });

  it('saves stricter limits as the location\'s overrides and says they are saved', async () => {
    const { tree, onSave } = mount(berlin);
    act(() => header(tree, 'Advanced controls').props.onPress());
    act(() => inputs(tree)[0].props.onChangeText('13'));
    act(() => inputs(tree)[1].props.onChangeText('40'));
    await act(async () => { tree.root.findByProps({ testID: 'advanced-controls-save' }).props.onPress(); });
    expect(onSave).toHaveBeenCalledWith([{ rule: 'rest.minHours', value: 13 }, { rule: 'weekly.maxHours', value: 40 }]);
    expect(notice(tree)).toMatch(/^Saved for Mitte\./);
  });

  it('shows the server refusal when the save fails', async () => {
    const { tree } = mount(berlin, jest.fn(async () => ({ ok: false as const, error: 'Only an admin of this business can change locations' })));
    act(() => header(tree, 'Advanced controls').props.onPress());
    await act(async () => { tree.root.findByProps({ testID: 'advanced-controls-save' }).props.onPress(); });
    expect(notice(tree)).toBe('Not saved: Only an admin of this business can change locations');
  });

  it('asks for a location first when there is none to save the limits to', () => {
    const { tree } = mount(null);
    act(() => header(tree, 'Advanced controls').props.onPress());
    expect(inputs(tree)).toEqual([]);
    expect(tree.root.findAll((n) => n.props.testID === 'advanced-controls-no-location').length).toBeGreaterThan(0);
  });
});
