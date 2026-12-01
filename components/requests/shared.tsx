/**
 * Pieces shared by the staff-request screens (CHG-111): name lookups and the
 * small boxes they are drawn in.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';

export type Person = { id: string; name: string; role: string; archivedAt?: string | null };
export type TemplateInfo = { id: string; name: string; role: string; startTime: string; endTime: string };

export type Lookup = {
  personName: (id: string | null) => string;
  template: (id: string) => TemplateInfo | undefined;
};

/** Names for ids; an unknown id (deleted meanwhile) shows as "?". */
export function makeLookup(people: readonly Person[], templates: readonly TemplateInfo[]): Lookup {
  const names = new Map(people.map((p) => [p.id, p.name]));
  const byId = new Map(templates.map((t) => [t.id, t]));
  return {
    personName: (id) => (id ? names.get(id) ?? '?' : '?'),
    template: (id) => byId.get(id),
  };
}

export function RequestRow({ children, testID }: { children: React.ReactNode; testID?: string }) {
  const colors = Colors[useColorScheme() ?? 'light'];
  return (
    <View style={[styles.row, { borderBottomColor: colors.border }]} testID={testID}>
      {children}
    </View>
  );
}

export function Muted({ children }: { children: React.ReactNode }) {
  const colors = Colors[useColorScheme() ?? 'light'];
  return <ThemedText style={[styles.muted, { color: colors.textSecondary }]}>{children}</ThemedText>;
}

export function ErrorText({ children }: { children: React.ReactNode }) {
  const colors = Colors[useColorScheme() ?? 'light'];
  return (
    <ThemedText accessibilityRole="alert" style={[styles.muted, { color: colors.error }]}>
      {children}
    </ThemedText>
  );
}

export const Buttons = ({ children }: { children: React.ReactNode }) => <View style={styles.buttons}>{children}</View>;

const styles = StyleSheet.create({
  row: { gap: 6, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  muted: { fontSize: 13, lineHeight: 18 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
