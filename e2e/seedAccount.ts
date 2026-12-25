/**
 * A small account for the click sweep and the explorer (CHG-110, moved here in CHG-153):
 * one location, three people with availability, two templates, three shifts, one
 * override and one day off, all through the real proxy.
 */
import { expect, type APIRequestContext } from '@playwright/test';

import { dateIn } from './helpers';

export const proxy = async (request: APIRequestContext, body: Record<string, unknown>) => {
  const res = await request.post('/api/secure-proxy', { data: body });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  expect(res.status(), `seed ${String(body.action)}: ${JSON.stringify(json).slice(0, 200)}`).toBeLessThan(300);
  return json;
};

/** A small account: one location, three people with availability, two templates, a week of shifts, one override. */
export const seedAccount = async (request: APIRequestContext) => {
  const loc = (await proxy(request, {
    action: 'upsertLocation',
    location: { name: 'Sweep Lima', countryCode: 'PE', jurisdictionCode: 'PE', timeZone: 'America/Lima', industry: 'food_service', employerHeadcount: 3 },
  })).location as { id: string };
  const people: string[] = [];
  for (const name of ['Sweep Ana', 'Sweep Ben', 'Sweep Cris']) {
    const w = (await proxy(request, { action: 'upsertWorker', worker: { id: crypto.randomUUID(), name, role: 'Cook', skills: ['Grill'] } })).worker as { id: string };
    people.push(w.id);
    await proxy(request, {
      action: 'addAvailabilitySlots',
      availability: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => ({ id: crypto.randomUUID(), workerId: w.id, dayOfWeek: day, fromTime: '00:00', toTime: '23:59' })),
    });
  }
  const templates: string[] = [];
  for (const [name, start, end] of [['Sweep AM', '08:00', '16:00'], ['Sweep PM', '16:00', '23:00']]) {
    const t = (await proxy(request, { action: 'upsertShiftTemplate', template: { id: crypto.randomUUID(), name, role: 'Cook', startTime: start, endTime: end, coverage: 1 } })).template as { id: string };
    templates.push(t.id);
  }
  await proxy(request, {
    action: 'addRosterShifts',
    shifts: [1, 2, 3].map((d, i) => ({ id: crypto.randomUUID(), date: dateIn(d), workerId: people[i], templateId: templates[i % 2], location: loc.id, status: 'Draft' })),
  });
  await proxy(request, { action: 'upsertTargets', targets: [{ date: dateIn(1), role: 'Cook', required: 2, source: 'override' }] });
  await proxy(request, { action: 'upsertTimeOff', timeOff: { workerId: people[2], date: dateIn(5), reason: 'Sweep' } });
};

