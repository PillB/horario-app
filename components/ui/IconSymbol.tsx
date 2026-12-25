// Fallback for using MaterialIcons on Android and web.

import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { SymbolWeight, SymbolViewProps } from 'expo-symbols';
import { ComponentProps } from 'react';
import { type ColorValue, type OpaqueColorValue, type StyleProp, type TextStyle } from 'react-native';

type IconMapping = Partial<
  Record<Extract<SymbolViewProps['name'], string>, ComponentProps<typeof MaterialIcons>['name']>
>;
/**
 * Only names that have a Material mapping. `satisfies` (not `as`) keeps the
 * literal keys, so passing an unmapped SF Symbol name is a type error instead
 * of an empty icon on Android and web.
 */
export type IconSymbolName = keyof typeof MAPPING;

/**
 * Add your SF Symbols to Material Icons mappings here.
 * - see Material Icons in the [Icons Directory](https://icons.expo.fyi).
 * - see SF Symbols in the [SF Symbols](https://developer.apple.com/sf-symbols/) app.
 */
export const MAPPING = {
  'house.fill': 'home',
  'paperplane.fill': 'send',
  'chevron.left.forwardslash.chevron.right': 'code',
  calendar: 'calendar-today',
  'chevron.right': 'chevron-right',
  'chart.bar.fill': 'bar-chart',
  'person.crop.circle.fill': 'account-circle',
  'wrench.and.screwdriver.fill': 'build',
  'rectangle.portrait.and.arrow.right': 'logout',
} as const satisfies IconMapping;

/**
 * An icon component that uses native SF Symbols on iOS, and Material Icons on Android and web.
 * This ensures a consistent look across platforms, and optimal resource usage.
 * Icon `name`s are based on SF Symbols and require manual mapping to Material Icons.
 */
export function IconSymbol({
  name,
  size = 24,
  color,
  style,
}: {
  name: IconSymbolName;
  size?: number;
  color: ColorValue;
  style?: StyleProp<TextStyle>;
  weight?: SymbolWeight;
}) {
  // The tab bar passes a ColorValue (React Native 0.88 types include a processed number and null);
  // vector-icons takes a string or a platform colour. Our theme colours are strings.
  const iconColor: string | OpaqueColorValue | undefined =
    typeof color === 'number' || color === null ? undefined : color;
  return <MaterialIcons color={iconColor} size={size} name={MAPPING[name]} style={style} />;
}
