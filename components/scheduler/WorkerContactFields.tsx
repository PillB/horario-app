/**
 * Contact in the worker form (CHG-111): the phone the "Send on WhatsApp"
 * button opens a chat with, and an email kept for a later email channel. Both
 * optional; checked with utils/workerContactValidation.ts when the form is saved.
 * Hourly pay (CHG-124, utils/workerPay.ts) feeds the week's labor cost on the
 * roster step; only managers see it.
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';

import { useT } from '@/contexts/LocaleContext';
import type { WorkerFormState } from '@/hooks/useSchedulerHandlers';
import { InputField } from './InputField';

type Props = {
  workerForm: WorkerFormState;
  updateWorkerField: <K extends keyof WorkerFormState>(key: K) => (value: WorkerFormState[K]) => void;
};

const styles = StyleSheet.create({ group: { gap: 4 } });

export const WorkerContactFields = ({ workerForm, updateWorkerField }: Props) => {
  const { t } = useT();
  return (
    <View style={styles.group} testID="worker-contact-fields">
      <InputField
        label={t('workerContact.phoneLabel')}
        value={workerForm.phone}
        placeholder={t('workerContact.phonePlaceholder')}
        onChangeText={updateWorkerField('phone')}
        keyboardType="phone-pad"
        accessibilityLabel={t('workerContact.phoneLabel')}
        accessibilityHint={t('workerContact.phoneHint')}
        testID="worker-phone-input"
      />
      <InputField
        label={t('workerContact.emailLabel')}
        value={workerForm.email}
        placeholder={t('workerContact.emailPlaceholder')}
        onChangeText={updateWorkerField('email')}
        keyboardType="email-address"
        accessibilityLabel={t('workerContact.emailLabel')}
        accessibilityHint={t('workerContact.emailHint')}
        testID="worker-email-input"
      />
      <InputField
        label={t('workerPay.rateLabel')}
        value={workerForm.hourlyRate}
        placeholder={t('workerPay.ratePlaceholder')}
        onChangeText={updateWorkerField('hourlyRate')}
        keyboardType="numeric"
        accessibilityLabel={t('workerPay.rateLabel')}
        accessibilityHint={t('workerPay.rateHint')}
        testID="worker-rate-input"
      />
    </View>
  );
};
