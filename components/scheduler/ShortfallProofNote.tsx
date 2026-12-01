/**
 * One line under the auto-assign gaps saying what the solver proved about them (CHG-113):
 * that no schedule within the rules fills more, or that it stopped at its time limit.
 */
import { StyleSheet } from 'react-native';
import { ThemedText } from '@/components/ThemedText';
import { useT } from '@/contexts/LocaleContext';
import type { ShortfallProof } from '@/utils/autoAssignProof';

export function ShortfallProofNote({ proof }: { proof: ShortfallProof | null | undefined }) {
  const { t } = useT();
  if (!proof) return null;
  return (
    <ThemedText testID="auto-assign-proof" style={styles.note}>
      {proof.kind === 'proven'
        ? t('scheduler.shifts.shortfallProven')
        : t('scheduler.shifts.shortfallOpen', { n: String(proof.more) })}
    </ThemedText>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: 13, marginTop: 6 },
});
