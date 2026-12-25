/**
 * WorkerLaborFields switches (CHG-110): react-native-web drops accessibilityState
 * and the label on Switch, so a screen reader heard an unnamed switch with no
 * state (found by the click sweep).
 */
import React from 'react';
import { Switch } from 'react-native';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { WorkerLaborFields } from '../scheduler/WorkerLaborFields';

jest.mock('@/contexts/LocaleContext', () => {
  const { en } = jest.requireActual('@/locales/en');
  const resolve = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], en);
  return { useT: () => ({ t: (path: string) => (typeof resolve(path) === 'string' ? (resolve(path) as string) : path) }) };
});

const form = { name: '', role: '', skills: '', birthDate: '', nightWorker: true, weeklyLimitOptOut: false, noFixedHours: false };

// The web semantics (one switch, its name and state on the input react-native-web renders) are
// checked with axe-core in webA11y.test.tsx (CHG-155); here the native props.
it('gives every switch its value and its name', () => {
  let tree: ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <WorkerLaborFields workerForm={form as any} updateWorkerField={() => () => undefined} />,
    );
  });
  const switches = tree!.root.findAllByType(Switch);
  expect(switches.map((s) => [s.props.testID, s.props.value, s.props.accessibilityLabel])).toEqual([
    ['worker-nightWorker-switch', true, 'Night worker'],
    ['worker-weeklyLimitOptOut-switch', false, 'Opted out of the weekly limit'],
    ['worker-noFixedHours-switch', false, 'No fixed hours'],
  ]);
});
