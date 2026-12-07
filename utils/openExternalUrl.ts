/**
 * Opens an outside link (WhatsApp, a law's source, the billing portal).
 *
 * In a Claude artifact (CHG-112) `window.open` returns null for most viewers,
 * and react-native-web's `Linking.openURL` is `window.open`, so the press did
 * nothing. A real `<a href target="_blank">` is what the artifact frame lets
 * through (artifact page contract, read 2026-12-01): the link is clicked from
 * the same press. Only https: links leave this way; any other scheme
 * (whatsapp:, mailto:) is refused in an artifact, where it does not work
 * reliably, so callers keep showing the text to copy.
 */
import { Linking } from 'react-native';

import { isArtifactRuntime } from '@/services/runtime';

export async function openExternalUrl(url: string): Promise<boolean> {
  if (!isArtifactRuntime()) {
    await Linking.openURL(url);
    return true;
  }
  if (typeof document === 'undefined' || !/^https:\/\//i.test(url)) return false;
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  try {
    link.click();
    return true;
  } finally {
    link.remove();
  }
}
