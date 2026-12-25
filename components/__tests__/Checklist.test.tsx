import React from 'react';
import { StyleSheet } from 'react-native';
import renderer, { act } from 'react-test-renderer';


import { Checklist } from '../scheduler/Checklist';
import { PressableType } from '@/hooks/testUtils/hostTypes';

jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));
jest.mock('@/contexts/LocaleContext', () => ({
  useT: () => ({ t: (key: string, p?: Record<string, string>) => (key === 'scheduler.onboarding.completedA11y' ? `${p?.step} completed` : key) }),
}));

describe('Checklist (QA 2026-10-28)', () => {
  it('only announces finished steps as completed', () => {
    const step = (key: 'workers' | 'forecast', completed: boolean) => ({
      key, title: key === 'workers' ? 'Add workers' : 'Run forecast', description: '', completed, actionLabel: 'Go', onPress: jest.fn(),
    });
    let tree: renderer.ReactTestRenderer | null = null;
    act(() => { tree = renderer.create(<Checklist steps={[step('workers', true), step('forecast', false)]} progress={0.5} />); });
    const labels = tree!.root.findAllByType(PressableType).map((p) => p.props.accessibilityLabel);
    expect(labels).toContain('Add workers completed');
    expect(labels).toContain('Run forecast');
    expect(labels).not.toContain('Run forecast completed');
  });

  // CHG-161: beside the badge the text kept its full width and ran past the card on desktop.
  // The browser test UX-2 measures it; this keeps the style that makes it wrap.
  it('lets the introduction shrink and wrap beside the progress badge', () => {
    let tree: renderer.ReactTestRenderer | null = null;
    act(() => { tree = renderer.create(<Checklist steps={[]} progress={0} />); });
    const intro = tree!.root.findAll((n) => n.props.testID === 'setup-intro')[0];
    expect(StyleSheet.flatten(intro.props.style)).toMatchObject({ flex: 1, minWidth: 0 });
  });
});
