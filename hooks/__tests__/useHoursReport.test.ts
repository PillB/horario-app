/**
 * What the hours report loads (CHG-111): a failed list is an error, never a
 * table of zeros; each shift is read in its location's zone; the roster is
 * read a day either side of the period (shifts that entries near midnight
 * point at); former staff come too.
 */
import { listLocations } from '@/services/locationService';
import { fetchAttendance, fetchRoster, fetchShiftTemplates, fetchWorkers } from '@/services/rosterService';
import { loadHoursData } from '../useHoursReport';

jest.mock('@/services/locationService', () => ({ listLocations: jest.fn() }));
jest.mock('@/services/rosterService', () => ({
  fetchAttendance: jest.fn(),
  fetchRoster: jest.fn(),
  fetchShiftTemplates: jest.fn(),
  fetchWorkers: jest.fn(),
}));

const L1 = '55555555-5555-4555-8555-555555555555';
const L2 = '66666666-6666-4666-8666-666666666666';
const location = (id: string, countryCode: string, timeZone: string) => ({ id, name: id, countryCode, timeZone });
const ok = <T>(data: T[]) => ({ ok: true, data, truncated: false });

beforeEach(() => {
  jest.clearAllMocks();
  (fetchRoster as jest.Mock).mockResolvedValue(ok([
    { id: 's1', workerId: 'w1', templateId: 't1', date: '2026-11-02', status: 'Published', location: L2 },
    { id: 's2', workerId: 'w1', templateId: 'gone', date: '2026-11-02', status: 'Published', location: '' },
  ]));
  (fetchShiftTemplates as jest.Mock).mockResolvedValue(ok([{ id: 't1', name: 'AM', role: 'Cook', startTime: '08:00', endTime: '16:00', coverage: 1 }]));
  (fetchWorkers as jest.Mock).mockResolvedValue(ok([{ id: 'w1', name: 'Ana', archivedAt: '2026-11-20T00:00:00Z' }]));
  (listLocations as jest.Mock).mockResolvedValue({ ok: true, data: [location(L1, 'PE', 'America/Lima'), location(L2, 'MX', 'America/Mexico_City')] });
  (fetchAttendance as jest.Mock).mockResolvedValue(ok([]));
});

describe('loadHoursData', () => {
  it('reads the roster a day either side, former staff included, each shift in its location\'s zone', async () => {
    const result = await loadHoursData({ from: '2026-11-02', to: '2026-11-08' });
    expect(fetchRoster).toHaveBeenCalledWith({ fromDate: '2026-11-01', toDate: '2026-11-09' });
    expect(fetchWorkers).toHaveBeenCalledWith({ includeFormer: true });
    expect(fetchAttendance).toHaveBeenCalledWith({ fromDate: '2026-11-02', toDate: '2026-11-08' });
    expect(result).toMatchObject({
      ok: true,
      data: {
        // s2's template is gone: it is left out rather than counted with made-up times.
        shifts: [{ id: 's1', timeZone: 'America/Mexico_City', name: 'AM', startTime: '08:00', endTime: '16:00' }],
        workers: [{ id: 'w1', name: 'Ana', former: true }],
        // Two locations and none chosen: the first listed is the account's.
        defaultTimeZone: 'America/Lima',
        countryCode: 'PE',
      },
    });
  });

  it.each([
    ['the roster', () => (fetchRoster as jest.Mock).mockResolvedValue({ ok: false, error: 'roster down' }), 'roster down'],
    ['the attendance', () => (fetchAttendance as jest.Mock).mockResolvedValue({ ok: false, error: 'attendance down' }), 'attendance down'],
    ['the locations', () => (listLocations as jest.Mock).mockResolvedValue({ ok: false, error: 'locations down' }), 'locations down'],
  ])('is an error when %s cannot be read', async (_name, fail, error) => {
    fail();
    expect(await loadHoursData({ from: '2026-11-02', to: '2026-11-08' })).toEqual({ ok: false, error });
  });
});
