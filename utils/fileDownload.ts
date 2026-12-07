/**
 * Hands a text file to the user (CHG-111). Web: a download of the file. Native:
 * the share sheet with the text, since an Expo app has no Downloads folder of
 * its own (expo-file-system + expo-sharing would add two native modules for one
 * button; the share sheet saves to Files / Drive / mail).
 */
import { Platform, Share } from 'react-native';

import { artifactCapability, isArtifactRuntime } from '@/services/runtime';

export type DownloadOutcome = 'downloaded' | 'shared' | 'cancelled' | 'failed';

type Downloads = { save: (request: { filename: string; data: string | Blob }) => Promise<unknown> };

/**
 * In a Claude artifact (CHG-112) the frame blocks `<a download>`; the
 * `downloads` capability asks the viewer and saves the file. The viewer saying
 * no is 'cancelled'; anything else (no capability here, a host that cannot
 * save, such as some Android apps) is 'failed', and the caller says so.
 */
async function saveFromArtifact(fileName: string, text: string, mimeType: string): Promise<DownloadOutcome> {
  const downloads = await artifactCapability<Downloads>('downloads');
  if (!downloads || typeof downloads.save !== 'function') return 'failed';
  try {
    await downloads.save({ filename: fileName, data: new Blob([text], { type: mimeType }) });
    return 'downloaded';
  } catch (error) {
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
    return code === 'declined' ? 'cancelled' : 'failed';
  }
}

export async function downloadTextFile(fileName: string, text: string, mimeType: string): Promise<DownloadOutcome> {
  if (isArtifactRuntime()) return saveFromArtifact(fileName, text, mimeType);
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
