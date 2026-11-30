/**
 * Hands a text file to the user (CHG-111). Web: a download of the file. Native:
 * the share sheet with the text, since an Expo app has no Downloads folder of
 * its own (expo-file-system + expo-sharing would add two native modules for one
 * button; the share sheet saves to Files / Drive / mail).
 */
import { Platform, Share } from 'react-native';

export type DownloadOutcome = 'downloaded' | 'shared' | 'cancelled' | 'failed';

export async function downloadTextFile(fileName: string, text: string, mimeType: string): Promise<DownloadOutcome> {
  if (Platform.OS === 'web') {
    if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof Blob === 'undefined') return 'failed';
    try {
      const url = URL.createObjectURL(new Blob([text], { type: mimeType }));
      const link = document.createElement('a');
      link.href = url;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      // Revoked after the click has been handled.
      setTimeout(() => URL.revokeObjectURL(url), 0);
      return 'downloaded';
    } catch {
      return 'failed';
    }
  }
  try {
    const result = await Share.share({ title: fileName, message: text });
    return result.action === Share.dismissedAction ? 'cancelled' : 'shared';
  } catch {
    return 'failed';
  }
}
