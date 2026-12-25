/* eslint-disable import/first */
// QA U5: the language options are radios; on web only aria-checked reaches the
// DOM (react-native-web 0.20 ignores accessibilityState.checked).

jest.mock('@/hooks/useColorScheme', () => ({ useColorScheme: () => 'light' }));

import React from 'react';

import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import { LanguageSelector } from '@/components/LanguageSelector';
import { en } from '@/locales/en';
import { PressableType } from '@/hooks/testUtils/hostTypes';

function renderOpen(): ReactTestRenderer {
  let tree: ReactTestRenderer | undefined;
  act(() => {
    tree = renderer.create(
      <LanguageSelector currentLang="es" onSelect={jest.fn().mockResolvedValue(undefined)} locale={en} />,
    );
  });
  const root = tree as ReactTestRenderer;
  const trigger = root.root
    .findAllByType(PressableType)
    .find((node) => String(node.props.accessibilityLabel).endsWith(en.language.selectorA11y));
  act(() => {
    trigger?.props.onPress();
  });
  return root;
}

describe('LanguageSelector', () => {
  it('marks exactly the current language as checked', () => {
    const tree = renderOpen();
    const radios = tree.root
      .findAllByType(PressableType)
      .filter((node) => node.props.accessibilityRole === 'radio');
    expect(radios.length).toBe(9);
    for (const radio of radios) {
      expect(typeof radio.props['aria-checked']).toBe('boolean');
      expect(radio.props.accessibilityHint).toBeTruthy();
    }
    // Each option is named by the names it shows (no separate label since CHG-156).
    const shownText = (r: (typeof radios)[number]) => r.findAll((n) => typeof n.children?.[0] === 'string').map((n) => n.children[0]).join(' ');
    const checked = radios.filter((r) => r.props['aria-checked']).map(shownText);
    expect(checked).toHaveLength(1);
    expect(checked[0]).toContain('Español');
    expect(checked[0]).toContain('Spanish');
  });

  it('wraps the options in a labelled radiogroup', () => {
    const tree = renderOpen();
    const groups = tree.root.findAll(
      (node) => node.props.accessibilityRole === 'radiogroup' && typeof node.type === 'string',
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].props.accessibilityLabel).toBe(en.language.selectorLabel);
  });
});

describe('LanguageSelector sheet structure (QA round 5, CHG-156)', () => {
  it('the backdrop close button contains no other control', () => {
    const tree = renderOpen();
    const close = tree.root.findAllByType(PressableType).find((n) => n.props.accessibilityLabel === en.ui.closeLanguageA11y)!;
    expect(close).toBeDefined();
    expect(close.findAll((n) => n !== close && n.type === PressableType)).toHaveLength(0);
  });
});
