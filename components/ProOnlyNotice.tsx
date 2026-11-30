/**
 * ProOnlyNotice — says up front that a control is part of the Pro plan, with a
 * button to the plans (CHG-110). The plan is the server's (useProLocks).
 */
import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { PricingModal } from '@/components/PricingModal';
import { ThemedText } from '@/components/ThemedText';
import { Colors } from '@/constants/Colors';
import { useT } from '@/contexts/LocaleContext';
import { useColorScheme } from '@/hooks/useColorScheme';

type Props = {
  /** The sentence to show, already translated. */
  text: string;
  testID?: string;
};

export function ProOnlyNotice({ text, testID }: Props) {
  const { t } = useT();
  const colors = Colors[useColorScheme() ?? 'light'];
  const [pricingVisible, setPricingVisible] = useState(false);
  return (
    <View style={[styles.box, { backgroundColor: colors.warningSurface, borderColor: colors.warning }]} testID={testID}>
      {pricingVisible ? <PricingModal visible onClose={() => setPricingVisible(false)} /> : null}
      <ThemedText style={[styles.body, { color: colors.text }]}>{text}</ThemedText>
      <Pressable
        onPress={() => setPricingVisible(true)}
        accessibilityRole="button"
        accessibilityLabel={t('upgrade.buttonA11y')}
        accessibilityHint={t('upgrade.buttonHint')}
        style={({ pressed }) => [styles.button, { borderColor: colors.text }, pressed && styles.pressed]}
      >
        <ThemedText style={[styles.buttonText, { color: colors.text }]}>{t('upgrade.buttonA11y')}</ThemedText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 10, padding: 10, gap: 6, marginVertical: 6 },
  body: { fontSize: 13, lineHeight: 19 },
  button: { alignSelf: 'flex-start', borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' },
  buttonText: { fontSize: 13, fontWeight: '600' },
  pressed: { opacity: 0.85 },
});
