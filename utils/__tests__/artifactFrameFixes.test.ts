/**
 * @jest-environment jsdom
 *
 * What the Claude artifact frame refuses, and the way around each (CHG-112):
 * `window.open` returns null, so links are real anchors; `<a download>` is
 * inert, so files go through the `downloads` capability.
 */
import { Linking } from 'react-native';

import { downloadTextFile } from '@/utils/fileDownload';
import { openExternalUrl } from '@/utils/openExternalUrl';

type Use = (name: string) => Promise<unknown>;
const g = globalThis as { claude?: { use: Use } };

const asArtifact = () => {
  process.env.EXPO_PUBLIC_RUNTIME = 'artifact';
};

afterEach(() => {
  delete process.env.EXPO_PUBLIC_RUNTIME;
  delete g.claude;
  jest.restoreAllMocks();
});

describe('openExternalUrl', () => {
  it('uses Linking outside an artifact (unchanged web and native behaviour)', async () => {
    const spy = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await openExternalUrl('https://wa.me/?text=hi');
    expect(spy).toHaveBeenCalledWith('https://wa.me/?text=hi');
  });

  it('in an artifact clicks a new-tab anchor with noopener instead of window.open', async () => {
    asArtifact();
    const linking = jest.spyOn(Linking, 'openURL');
    linking.mockClear();
    const clicked: HTMLAnchorElement[] = [];
    jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(this);
    });
    expect(await openExternalUrl('https://wa.me/51999?text=Turno')).toBe(true);
    expect(linking).not.toHaveBeenCalled();
    expect(clicked.map((a) => [a.href, a.target, a.rel])).toEqual([['https://wa.me/51999?text=Turno', '_blank', 'noopener noreferrer']]);
    // The anchor does not stay in the page.
    expect(document.querySelectorAll('a').length).toBe(0);
  });

  it.each(['whatsapp://send?text=x', 'mailto:a@b.test', 'javascript:alert(1)', 'http://example.test'])(
    'in an artifact refuses %s (only https leaves the frame reliably)',
    async (url) => {
      asArtifact();
      const click = jest.spyOn(HTMLAnchorElement.prototype, 'click');
      expect(await openExternalUrl(url)).toBe(false);
      expect(click).not.toHaveBeenCalled();
    },
  );
});

describe('downloadTextFile in an artifact', () => {
  const withDownloads = (save: jest.Mock | null) => {
    g.claude = { use: jest.fn(async (name: string) => (name === 'downloads' && save ? { save } : null)) };
  };

  it('saves through the downloads capability with the file name and a typed Blob, never an <a download>', async () => {
    asArtifact();
    const save = jest.fn().mockResolvedValue({ saved: true });
    withDownloads(save);
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click');
    expect(await downloadTextFile('horario-hours.csv', 'a,b\n1,2\n', 'text/csv;charset=utf-8')).toBe('downloaded');
    expect(click).not.toHaveBeenCalled();
    const request = save.mock.calls[0][0] as { filename: string; data: Blob };
    expect(request.filename).toBe('horario-hours.csv');
    expect(request.data.type).toBe('text/csv;charset=utf-8');
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(request.data);
    });
    expect(text).toBe('a,b\n1,2\n');
  });

  it("reports 'cancelled' when the viewer declines", async () => {
    asArtifact();
    withDownloads(jest.fn().mockRejectedValue({ code: 'declined', message: 'no' }));
    expect(await downloadTextFile('x.csv', 'a', 'text/csv')).toBe('cancelled');
  });

  it.each(['host_unavailable', 'unavailable', 'rejected_extension'])("reports 'failed' on %s", async (code) => {
    asArtifact();
    withDownloads(jest.fn().mockRejectedValue({ code, message: 'm' }));
    expect(await downloadTextFile('x.csv', 'a', 'text/csv')).toBe('failed');
  });

  it("reports 'failed' when the view has no downloads capability", async () => {
    asArtifact();
    withDownloads(null);
    expect(await downloadTextFile('x.csv', 'a', 'text/csv')).toBe('failed');
  });
});
