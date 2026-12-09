// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createAnalytics } from '../../src';
import { dispatchError, setUserErrorHandler } from '../../src/errors';
import { resetTests } from '../helpers/core';

describe('default error handler (no onError, debug off)', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetTests();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    error = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => resetTests());

  it('prints a warning when the provider config is invalid', () => {
    createAnalytics({ provider: { name: 'ga4' } as any, autoTrack: false });

    const messages = warn.mock.calls.map(c => String(c[0]));
    expect(messages.some(m => m.includes('[trackkit] INVALID_CONFIG'))).toBe(true);
  });

  it('does not print when the app supplies onError', () => {
    const onError = vi.fn();
    createAnalytics({ provider: { name: 'umami' } as any, autoTrack: false, onError });

    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'INVALID_CONFIG' }));
    expect(warn.mock.calls.some(c => String(c[0]).includes('INVALID_CONFIG'))).toBe(false);
  });

  it('prints INIT_FAILED but keeps runtime errors quiet', () => {
    setUserErrorHandler(null);
    dispatchError(new Error('init exploded (unique-1)'), 'INIT_FAILED');
    dispatchError(new Error('network down (unique-2)'), 'NETWORK_ERROR');

    const printed = [...warn.mock.calls, ...error.mock.calls].map(c => c.map(String).join(' '));
    expect(printed.some(m => m.includes('INIT_FAILED') && m.includes('unique-1'))).toBe(true);
    expect(printed.some(m => m.includes('unique-2'))).toBe(false);
  });

  it('prints each distinct problem once', () => {
    setUserErrorHandler(null);
    dispatchError(new Error('same problem (unique-3)'), 'INVALID_CONFIG');
    dispatchError(new Error('same problem (unique-3)'), 'INVALID_CONFIG');
    expect(warn.mock.calls.filter(c => String(c[0]).includes('unique-3'))).toHaveLength(1);
  });
});
