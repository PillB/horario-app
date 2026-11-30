import { Link, Stack } from 'expo-router';
import { StyleSheet } from 'react-native';

import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { PageTitle } from '@/components/PageTitle';
import { useT } from '@/contexts/LocaleContext';

export default function NotFoundScreen() {
  const { t } = useT();
  return (
    <>
      <Stack.Screen options={{ title: t('notFound.title') }} />
      <PageTitle title={t('notFound.title')} />
      <ThemedView style={styles.container}>
        <ThemedText type="title">{t('notFound.body')}</ThemedText>
        <Link href="/" style={styles.link} accessibilityHint={t('notFound.homeHint')}>
          <ThemedText type="link">{t('notFound.home')}</ThemedText>
        </Link>
      </ThemedView>
    </>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  link: {
    marginTop: 15,
    paddingVertical: 15,
  },
});
