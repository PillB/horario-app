/**
 * The plain-text schedule of one week that a manager sends to staff (CHG-110):
 * WhatsApp, SMS, a printed sheet. Customer research names "publish the week and
 * send it to staff the same day" as the top need (research-voc-jtbd §3, §5;
 * competitor audit §5.5).
 *
 * Only Published shifts are included: a draft is not a promise to anyone, and
 * the text says how many drafts were left out. Times are the templates'
 * wall-clock times, which are times in the location's IANA zone (CLAUDE.md §8),
 * so they are printed as stored and the zone is named once. A shift that ends at
 * or before its start ends the next day and is marked so. Days without a
 * published shift are left out. Pure: no clock, no device zone.
 */
import type { Worker } from '@/types/scheduler';
import { addDaysToKey } from '@/utils/dateKeys';
import type { BusinessLocation } from '@/utils/locationValidation';
import { resolveShiftLocation } from '@/utils/scheduleLocation';
import type { Shift, ShiftTemplate } from '@/utils/schedulerMetrics';

export type ShareShift = Shift & { template?: ShiftTemplate; worker?: Worker };

export type WeekShareInput = {
  /** First day of the week, 'YYYY-MM-DD'. */
  weekStart: string;
  shifts: readonly ShareShift[];
  locations: readonly BusinessLocation[];
  t: (key: string, params?: Record<string, string>) => string;
  /** BCP 47 language for day names (e.g. 'es'). */
  langCode: string;
  /** Days in the week (default 7). */
  days?: number;
};

export type WeekShare = {
  text: string;
  /** Published shifts in the text. */
  shared: number;
  /** Drafts of the week, not in the text. */
  draftsLeftOut: number;
};

/** "lunes, 2 de marzo" / "Monday, March 2": the date key read as a calendar day (UTC, never the device zone). */
export const dayLabel = (key: string, langCode: string): string => {
  const [y, m, d] = key.split('-').map(Number);
  try {
    return new Intl.DateTimeFormat(langCode, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
  } catch {
    return key;
  }
};

/** The location name a shift is shown with: the stored location it names, else its own text unless that is an id. */
const locationName = (locations: readonly BusinessLocation[], shift: ShareShift): string => {
  const stored = resolveShiftLocation(locations, shift.location);
  if (stored) return stored.name;
  const raw = shift.location?.trim() ?? '';
  return /^[0-9a-f-]{36}$/i.test(raw) ? '' : raw;
};

const byStartThenName = (a: ShareShift, b: ShareShift): number =>
  (a.template?.start ?? '').localeCompare(b.template?.start ?? '') || (a.worker?.name ?? '').localeCompare(b.worker?.name ?? '');

const shiftLine = (shift: ShareShift, place: string, t: WeekShareInput['t']): string => {
  const who = shift.worker?.name ?? t('weekActions.share.unknownWorker');
  const template = shift.template;
  const times = template ? `${template.start}–${template.end}${template.end <= template.start ? ` ${t('weekActions.share.nextDay')}` : ''}` : '';
  return ['•', [who, template?.name, times, place].filter(Boolean).join(' · ')].join(' ');
};

/** The zone line: one zone named, or "local to each location" when the week spans zones. */
const zoneLine = (zones: Set<string>, t: WeekShareInput['t']): string | null => {
  if (zones.size === 0) return null;
  return zones.size === 1 ? t('weekActions.share.timesIn', { zone: Array.from(zones)[0] }) : t('weekActions.share.timesLocal');
};

export function buildWeekShareText({ weekStart, shifts, locations, t, langCode, days = 7 }: WeekShareInput): WeekShare {
  const lastDay = addDaysToKey(weekStart, days - 1);
  const inWeek = shifts.filter((s) => s.date >= weekStart && s.date <= lastDay);
  const published = inWeek.filter((s) => s.status === 'Published');
  const places = new Map(published.map((s) => [s.id, locationName(locations, s)]));
  const distinctPlaces = new Set(places.values());
  // With one place for the whole week it is said once in the header, not on every line.
  const onePlace = distinctPlaces.size === 1 ? Array.from(distinctPlaces)[0] : '';
  const zones = new Set(
    published.map((s) => resolveShiftLocation(locations, s.location)?.timeZone).filter((z): z is string => Boolean(z)),
  );

  const lines = [t('weekActions.share.title', { date: dayLabel(weekStart, langCode) })];
  if (onePlace) lines.push(onePlace);
  const zone = zoneLine(zones, t);
  if (zone) lines.push(zone);

  for (let i = 0; i < days; i += 1) {
    const key = addDaysToKey(weekStart, i);
    const today = published.filter((s) => s.date === key).sort(byStartThenName);
    if (today.length === 0) continue;
    lines.push('', dayLabel(key, langCode));
    for (const shift of today) lines.push(shiftLine(shift, onePlace ? '' : places.get(shift.id) ?? '', t));
  }
  if (published.length === 0) lines.push('', t('weekActions.share.none'));
  return { text: lines.join('\n'), shared: published.length, draftsLeftOut: inWeek.length - published.length };
}

/** WhatsApp's click-to-chat link with no number: WhatsApp asks whom to send the filled-in text to. */
export const whatsAppLink = (text: string): string => `https://wa.me/?text=${encodeURIComponent(text)}`;
