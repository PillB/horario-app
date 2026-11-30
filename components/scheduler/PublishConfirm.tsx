/**
 * An inline question before a publish the labor-rule check has doubts about
 * (CHG-110): the message names the counts, one button goes ahead, the other
 * closes the question. Inline rather than Alert.alert, which does nothing on web.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { Colors } from '@/constants/Colors';
import { useColorScheme } from '@/hooks/useColorScheme';
import { TextActionButton } from './TextActionButton';

type Props = {
  message: string;
  confirmLabel: string;
  confirmHint: string;
  cancelLabel: string;
  cancelHint: string;
  onConfirm: () => void;
  onCancel: () => void;
  testID: string;
};

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 8, padding: 10, gap: 8, marginTop: 6 },
  text: { fontSize: 13, lineHeight: 19 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});

export const PublishConfirm = ({ message, confirmLabel, confirmHint, cancelLabel, cancelHint, onConfirm, onCancel, testID }: Props) => {
  const colors = Colors[useColorScheme() ?? 'light'];
  return (
    <View style={[styles.box, { borderColor: colors.warning }]} testID={testID}>
      <ThemedText accessibilityRole="alert" accessibilityLiveRegion="polite" style={[styles.text, { color: colors.text }]}>
        {message}
      </ThemedText>
      <View style={styles.row}>
        <TextActionButton
          label={confirmLabel}
          onPress={onConfirm}
          accessibilityLabel={confirmLabel}
          accessibilityHint={confirmHint}
          testID={`${testID}-yes`}
        />
        <TextActionButton
          label={cancelLabel}
          onPress={onCancel}
          accessibilityLabel={cancelLabel}
          accessibilityHint={cancelHint}
          testID={`${testID}-no`}
        />
      </View>
    </View>
  );
};
