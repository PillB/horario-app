/**
 * React Native 0.88 exports Pressable wrapped in React.memo. react-test-renderer gives each
 * node the inner component as `type`, so `findAllByType(Pressable)` and `n.type === Pressable`
 * find nothing. Tests match against `PressableType` instead (SDK 58 upgrade, CHG-154).
 */
import type React from 'react';
import { Pressable } from 'react-native';

const unwrapMemo = (component: unknown): React.ElementType =>
  ((component as { type?: React.ElementType }).type ?? component) as React.ElementType;

export const PressableType = unwrapMemo(Pressable);
