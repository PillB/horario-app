import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from './ThemedText';
import { ThemedView } from './ThemedView';
import type { RankedFeedItem } from '@/hooks/usePersonalizedFeed';
import { Colors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';
import type { ThemeColors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';

type PersonalizedFeedProps = {
  items: RankedFeedItem[];
  onSelectItem?: (item: RankedFeedItem) => void;
};

export function PersonalizedFeed({ items, onSelectItem }: PersonalizedFeedProps) {
  const colorScheme = useColorScheme();
  const colors = Colors[colorScheme ?? 'light'];
  const styles = makeStyles(colors);
  const { t } = useT();

  if (!items.length) return null;

  return (
    <ThemedView style={styles.container}>
      <ThemedText type="subtitle">{t('home.personalizedActions.title')}</ThemedText>
      <View style={styles.list}>
        {items.map((item) => (
          <Pressable
            key={item.id}
            onPress={() => onSelectItem?.(item)}
            style={({ pressed }) => [
              styles.card,
              pressed && { backgroundColor: colors.background, borderColor: colors.borderFocus },
            ]}
            accessibilityRole="button"
            // The name is the visible title and summary (WCAG 2.5.3 Label in Name, CHG-155).
          >
            {/* The ranking score orders the list; shown as a percentage it read as progress. */}
            <ThemedText type="defaultSemiBold">{item.title}</ThemedText>
            <ThemedText style={styles.helperText}>{item.summary}</ThemedText>
          </Pressable>
        ))}
      </View>
    </ThemedView>
  );
}

const makeStyles = (colors: ThemeColors) =>
  StyleSheet.create({
    container: {
      gap: 10,
      padding: 16,
      borderRadius: 12,
      backgroundColor: colors.surfaceRaised,
    },
    list: {
      gap: 10,
    },
    card: {
      gap: 6,
      padding: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    helperText: {
      color: colors.textSecondary,
      lineHeight: 22,
    },
  });

export default PersonalizedFeed;