/**
 * One gap count in every place (CHG-159, UX walkthrough 2026-12-20 problem 5): Home's
 * sentence when nothing is open, and the calendar's labelled "N open" under a day.
 * Home's team card (CHG-161).
 */
import { noGapsKey, teamCardText } from '@/app/(tabs)/index';
import { en } from '@/locales/en';
import { es } from '@/locales/es';
import { openPositionsOn } from '@/components/scheduler/WeekCalendar';

describe('Home: what the gaps card says when nothing is open', () => {
  it('calls the two weeks filled only when demand is stored for them', () => {
    expect(noGapsKey(3, 3)).toBe('home.staffingGaps.allStaffed');
    // The walkthrough's case: demand stored, none in this week or next.
    expect(noGapsKey(0, 21)).toBe('home.staffingGaps.noTargetsInWindow');
    expect(noGapsKey(0, 0)).toBe('home.staffingGaps.noTargets');
  });
});

describe("Home: the team card's title and button", () => {
  it('asks an empty team for people and shows a stored team its size', () => {
    expect(teamCardText(0)).toEqual({ title: 'home.invite.title', button: 'home.invite.addPeople' });
    // It kept saying "Build your team: add people" with six people on the team.
    expect(teamCardText(6)).toEqual({ title: 'home.invite.people', button: 'home.invite.openTeam' });
    expect(teamCardText(1).title).toBe('home.invite.onePerson');
  });
  it('claims neither while the team is loading or could not be read', () => {
    expect(teamCardText(null)).toEqual({ title: 'home.invite.yourTeam', button: 'home.invite.openTeam' });
  });
  it.each([null, 0, 1, 6])('has its texts in English and Spanish (%s people)', (people) => {
    for (const key of Object.values(teamCardText(people))) {
      const name = key.replace('home.invite.', '');
      expect([en, es].map((l) => typeof (l.home.invite as Record<string, string>)[name])).toEqual(['string', 'string']);
    }
  });
});

describe('calendar: open positions under a day', () => {
  it('is what the short roles still miss', () => {
    // Cocina needs 2 with 1 published, Barra needs 3 with 1: the day's gaps add up to 5 needed, 2 published.
    expect(openPositionsOn({ required: 5, scheduled: 2 })).toBe(3);
  });
  it('is 0 with no gap that day, never negative', () => {
    expect(openPositionsOn(undefined)).toBe(0);
    expect(openPositionsOn({ required: 1, scheduled: 4 })).toBe(0);
  });
});
