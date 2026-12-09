// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, assert } from 'vitest';
import type { AnalyticsOptions } from '../../src';
import { LocalStorageStorage } from '../../src/connection/offline-store';
import { resetTests, tick } from '../helpers/core';
import { setupAnalytics } from '../helpers/providers';

const stored = () => new LocalStorageStorage().load();

async function setupOffline(opts: Partial<AnalyticsOptions> = {}) {
  const { facade, provider } = await setupAnalytics({
    autoTrack: false,
    trackLocalhost: true,
    dispatcher: { connection: { monitor: true, offlineStorage: true } },
    ...opts,
    consent: { disablePersistence: true, ...(opts.consent ?? {}) },
  }, { mode: 'factory' });
  assert(facade && provider);
  await facade.waitForReady?.({ timeoutMs: 200, mode: 'provider' });
  window.dispatchEvent(new Event('offline'));
  return { facade, calls: provider.diagnostics };
}

describe('offline store respects the policy gate', () => {
  beforeEach(() => { resetTests(); localStorage.clear(); });
  afterEach(() => { window.dispatchEvent(new Event('online')); resetTests(); localStorage.clear(); });

  it('persists allowed events while offline and replays them on reconnect', async () => {
    const { facade, calls } = await setupOffline({ consent: { initialStatus: 'granted' } });

    facade.track('while_offline', { a: 1 });
    await tick(10);
    expect((await stored()).map(e => e.args?.[0])).toEqual(['while_offline']);
    expect(calls.eventCalls).toHaveLength(0);

    window.dispatchEvent(new Event('online'));
    await tick(20);
    expect(calls.eventCalls.map(e => e.name)).toEqual(['while_offline']);
    expect(await stored()).toEqual([]);
  });

  it('does not persist events when consent is denied', async () => {
    const { facade } = await setupOffline({ consent: { initialStatus: 'denied' } });

    facade.identify('user-123');
    facade.track('blocked', { email: 'a@example.com' });
    await tick(10);

    expect(await stored()).toEqual([]);
    expect(localStorage.getItem('trackkit_offline_events')).toBeNull();
  });

  it('does not persist events while consent is pending; keeps them in memory instead', async () => {
    const { facade, calls } = await setupOffline({ consent: { initialStatus: 'pending', requireExplicit: true } });

    facade.track('pending_evt');
    await tick(10);

    expect(await stored()).toEqual([]);
    expect(facade.getDiagnostics().queue.totalBuffered).toBe(1);

    window.dispatchEvent(new Event('online'));
    facade.grantConsent();
    await tick(20);
    expect(calls.eventCalls.map(e => e.name)).toEqual(['pending_evt']);
  });

  it('does not persist events blocked by Do Not Track', async () => {
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
    try {
      const { facade } = await setupOffline({ doNotTrack: true, consent: { initialStatus: 'granted' } });
      facade.track('dnt_blocked');
      await tick(10);
      expect(await stored()).toEqual([]);
    } finally {
      Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
    }
  });

  it('purges stored analytics events when consent is later denied', async () => {
    const { facade, calls } = await setupOffline({ consent: { initialStatus: 'granted' } });

    facade.track('stored_then_denied');
    await tick(10);
    expect(await stored()).toHaveLength(1);

    facade.denyConsent();
    await tick(10);
    expect(await stored()).toEqual([]);

    window.dispatchEvent(new Event('online'));
    await tick(20);
    expect(calls.eventCalls).toHaveLength(0);
  });

  it('keeps stored essential events on denial when allowEssentialOnDenied is set', async () => {
    const { facade } = await setupOffline({ consent: { initialStatus: 'granted', allowEssentialOnDenied: true } });

    facade.track('analytics_evt');
    facade.track('essential_evt', {}, 'essential');
    await tick(10);

    facade.denyConsent();
    await tick(10);
    expect((await stored()).map(e => e.args?.[0])).toEqual(['essential_evt']);
  });

  it('works with connection monitoring on and offline storage off', async () => {
    const { facade } = await setupOffline({
      consent: { initialStatus: 'granted' },
      dispatcher: { connection: { monitor: true, offlineStorage: false } },
    });
    expect(() => facade.track('no_store')).not.toThrow();
    await tick(10);
    expect(await stored()).toEqual([]);
  });
});
