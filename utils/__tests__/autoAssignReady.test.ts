import { autoAssignNotReady } from '../autoAssignReady';

const ready = { loading: false, loaded: true, error: null };

describe('autoAssignNotReady (CHG-110)', () => {
  it('lets a run start only when the team, templates and roster have all loaded without error', () => {
    expect(autoAssignNotReady([ready, ready, ready])).toBeNull();
  });

  it('waits while any list is still loading or has never loaded', () => {
    expect(autoAssignNotReady([ready, { loading: true, loaded: false, error: null }, ready])).toBe('scheduler.msg.autoAssignLoading');
    expect(autoAssignNotReady([ready, ready, { loading: false, loaded: false, error: null }])).toBe('scheduler.msg.autoAssignLoading');
    // A reload after a first load: the old list is still on screen but may be stale.
    expect(autoAssignNotReady([{ loading: true, loaded: true, error: null }, ready, ready])).toBe('scheduler.msg.autoAssignLoading');
  });

  it('refuses when a list failed to load, so a partial team is never scheduled', () => {
    expect(autoAssignNotReady([{ loading: false, loaded: true, error: 'Database request failed' }, ready, ready])).toBe('scheduler.msg.autoAssignLoadFailed');
  });
});
