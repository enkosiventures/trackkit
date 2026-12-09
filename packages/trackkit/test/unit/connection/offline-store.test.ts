import { describe, it, expect, beforeEach } from 'vitest';
import { OfflineStore, LocalStorageStorage, type OfflineEvent } from '../../../src/connection/offline-store';

describe('OfflineStore', () => {
  beforeEach(() => { try { localStorage.clear(); } catch {} });

  it('saves, loads, and drains events', async () => {
    const q = new OfflineStore(new LocalStorageStorage());
    const evts: OfflineEvent[] = [
      { type: 'pageview', url: '/', timestamp: 1 },
      { type: 'track', args: ['signup', { plan: 'pro' }], timestamp: 2 },
    ];

    await q.saveOffline(evts);

    const loaded = await new LocalStorageStorage().load();
    expect(loaded.length).toBe(2);

    const drained = await q.drainOffline();
    expect(drained.length).toBe(2);

    const after = await new LocalStorageStorage().load();
    expect(after.length).toBe(0);
  });

  it('caps stored events to last 1000', async () => {
    const q = new OfflineStore();
    await q.saveOffline(new Array(1100).fill(0).map((_, i) => ({ type: 'pageview', timestamp: i } as OfflineEvent)));
    const stored = await new LocalStorageStorage().load();
    expect(stored.length).toBe(1000);
    expect(stored[0].timestamp).toBeGreaterThan(0);
  });

  it('removeOffline() deletes matching events and keeps the rest', async () => {
    const q = new OfflineStore();
    await q.saveOffline([
      { type: 'track', args: ['a'], category: 'analytics', timestamp: 1 },
      { type: 'track', args: ['b'], category: 'essential', timestamp: 2 },
      { type: 'track', args: ['c'], category: 'analytics', timestamp: 3 },
    ]);

    expect(await q.removeOffline(e => e.category !== 'essential')).toBe(2);
    expect((await new LocalStorageStorage().load()).map(e => e.args?.[0])).toEqual(['b']);

    expect(await q.removeOffline(() => false)).toBe(0);
    expect(await q.removeOffline(() => true)).toBe(1);
    expect(localStorage.getItem('trackkit_offline_events')).toBeNull();
  });
});
