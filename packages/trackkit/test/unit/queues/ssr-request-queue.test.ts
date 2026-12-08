/**
 * @vitest-environment node
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { resetSSRGlobalQueueWarning } from '../../../src/queues/ssr';
import {
  createSSRQueue,
  serializeSSRQueue,
  getSSRQueue,
  getSSRQueueLength,
  ssrTrack,
  ssrPageview,
  ssrIdentify,
} from '../../../src/ssr';

/** Extract the event array from a serialized `<script>` tag. */
function parseSerialized(html: string) {
  const json = html
    .replace(/^<script>window\.__TRACKKIT_SSR_QUEUE__=/, '')
    .replace(/;<\/script>$/, '');
  return JSON.parse(json);
}

describe('createSSRQueue (request-scoped)', () => {
  it('keeps events from different requests separate', () => {
    const requestA = createSSRQueue();
    const requestB = createSSRQueue();

    requestA.identify('alice@example.com');
    requestA.track('viewed_invoice', { invoice: 'A-1' });
    requestB.track('viewed_home');

    expect(requestA.size).toBe(2);
    expect(requestB.size).toBe(1);
    expect(requestB.serialize()).not.toContain('alice@example.com');
    expect(requestB.serialize()).not.toContain('viewed_invoice');
  });

  it('never touches the process-wide queue', () => {
    const q = createSSRQueue();
    q.pageview('/a');
    q.track('evt');
    expect(globalThis.__TRACKKIT_SSR_QUEUE__).toBeUndefined();
  });

  it('records pageviews with the URL in pageContext and empty args', () => {
    const q = createSSRQueue();
    q.pageview('/pricing?plan=pro');
    q.pageview();

    const [withUrl, withoutUrl] = q.events;
    expect(withUrl).toMatchObject({ type: 'pageview', args: [], category: 'analytics' });
    expect(withUrl.pageContext?.url).toBe('/pricing?plan=pro');
    expect(withoutUrl.pageContext).toBeUndefined();
  });

  it('records track and identify with their categories', () => {
    const q = createSSRQueue();
    q.track('signup', { plan: 'pro' });
    q.track('consent_shown', undefined, 'essential');
    q.identify('u1');

    expect(q.events.map(e => [e.type, e.args, e.category])).toEqual([
      ['track', ['signup', { plan: 'pro' }], 'analytics'],
      ['track', ['consent_shown'], 'essential'],
      ['identify', ['u1'], 'essential'],
    ]);
  });

  it('snapshots props so later mutation does not change recorded events', () => {
    const q = createSSRQueue();
    const props = { step: 1 };
    q.track('wizard', props);
    props.step = 2;
    expect(q.events[0].args[1]).toEqual({ step: 1 });
  });

  it('returns a copy from events', () => {
    const q = createSSRQueue();
    q.track('a');
    q.events.length = 0;
    expect(q.size).toBe(1);
  });

  it('caps the queue at 100 events, dropping the oldest', () => {
    const q = createSSRQueue();
    for (let i = 0; i < 150; i++) q.track(`e${i}`);
    expect(q.size).toBe(100);
    expect(q.events[0].args[0]).toBe('e50');
    expect(q.events[99].args[0]).toBe('e149');
  });

  it('serializes to a script tag the client can hydrate, escaping HTML', () => {
    const q = createSSRQueue();
    q.track('xss', { t: '</script><img onerror=1>' });
    const html = q.serialize();

    expect(html.startsWith('<script>window.__TRACKKIT_SSR_QUEUE__=')).toBe(true);
    expect(html).not.toContain('</script><img');
    expect(parseSerialized(html)[0].args[1].t).toBe('</script><img onerror=1>');
  });

  it('clear() drops recorded events', () => {
    const q = createSSRQueue();
    q.track('a');
    q.clear();
    expect(q.size).toBe(0);
    expect(parseSerialized(q.serialize())).toEqual([]);
  });
});

describe('process-wide SSR queue (deprecated helpers)', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    delete globalThis.__TRACKKIT_SSR_QUEUE__;
    resetSSRGlobalQueueWarning();
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    delete globalThis.__TRACKKIT_SSR_QUEUE__;
    warn.mockRestore();
  });

  it('serializeSSRQueue() with no argument drains the queue, so the next response does not repeat it', () => {
    // Request A
    ssrIdentify('alice@example.com');
    ssrTrack('viewed_invoice', { invoice: 'A-1' });
    const htmlA = serializeSSRQueue();

    // Request B
    ssrTrack('viewed_home');
    const htmlB = serializeSSRQueue();

    expect(htmlA).toContain('alice@example.com');
    expect(htmlB).not.toContain('alice@example.com');
    expect(parseSerialized(htmlB)).toHaveLength(1);
    expect(getSSRQueueLength()).toBe(0);
  });

  it('serializeSSRQueue(array) serializes the given events without draining', () => {
    ssrTrack('a');
    serializeSSRQueue(getSSRQueue());
    expect(getSSRQueueLength()).toBe(1);
  });

  it('caps the global queue at 100 events', () => {
    for (let i = 0; i < 150; i++) ssrTrack('x');
    expect(getSSRQueueLength()).toBe(100);
  });

  it('stores ssrPageview URLs in pageContext', () => {
    ssrPageview('/server-url');
    const [event] = getSSRQueue();
    expect(event.args).toEqual([]);
    expect(event.pageContext?.url).toBe('/server-url');
  });

  it('warns once, on first server-side use, pointing to createSSRQueue', () => {
    ssrTrack('a');
    ssrTrack('b');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('createSSRQueue');
  });
});
