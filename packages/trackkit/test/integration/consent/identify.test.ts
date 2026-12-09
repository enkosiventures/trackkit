// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, assert } from 'vitest';
import type { AnalyticsOptions } from '../../../src';
import { resetTests, tick } from '../../helpers/core';
import { setupAnalytics } from '../../helpers/providers';

async function setup(consent: NonNullable<AnalyticsOptions['consent']>) {
  const { facade, provider } = await setupAnalytics({
    autoTrack: false,
    trackLocalhost: true,
    consent: { disablePersistence: true, ...consent },
  }, { mode: 'factory' });
  assert(facade && provider);
  await facade.waitForReady?.({ timeoutMs: 200, mode: 'provider' });
  return { facade, calls: provider.diagnostics };
}

describe('identify() and consent', () => {
  beforeEach(() => resetTests());
  afterEach(() => resetTests());

  it('is queued, not sent, while consent is pending', async () => {
    const { facade, calls } = await setup({ initialStatus: 'pending', requireExplicit: true });

    facade.identify('user-123');
    await tick(10);

    expect(calls.identifyCalls).toHaveLength(0);
    expect(facade.getDiagnostics().queue.totalBuffered).toBe(1);
  });

  it('is sent once consent is granted', async () => {
    const { facade, calls } = await setup({ initialStatus: 'pending', requireExplicit: true });

    facade.identify('user-123');
    facade.grantConsent();
    await tick(10);

    expect(calls.identifyCalls).toEqual(['user-123']);
    expect(facade.getDiagnostics().queue.totalBuffered).toBe(0);
  });

  it('is dropped when consent is denied, even with allowEssentialOnDenied', async () => {
    const { facade, calls } = await setup({ initialStatus: 'denied', allowEssentialOnDenied: true });

    facade.identify('user-123');
    await tick(10);

    expect(calls.identifyCalls).toHaveLength(0);
    expect(facade.getDiagnostics().queue.totalBuffered).toBe(0);
  });

  it('does not attach the user ID to essential events sent without analytics consent', async () => {
    const { facade, calls } = await setup({ initialStatus: 'denied', allowEssentialOnDenied: true });

    facade.identify('user-123');
    facade.track('checkout_error', { code: 'E1' }, 'essential');
    await tick(10);

    expect(calls.eventCalls).toHaveLength(1);
    expect(calls.eventCalls[0].pageContext?.userId).toBeUndefined();
  });

  it('attaches the user ID to events once analytics consent is granted', async () => {
    const { facade, calls } = await setup({ initialStatus: 'granted' });

    facade.identify('user-123');
    facade.track('signup');
    await tick(10);

    expect(calls.identifyCalls).toEqual(['user-123']);
    expect(calls.eventCalls[0].pageContext?.userId).toBe('user-123');
  });
});
