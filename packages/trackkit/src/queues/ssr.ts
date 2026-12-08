import type { ConsentCategory } from '../consent/types';
import type { AnyEventMap, EventMap, EventType, PageContext, Props } from '../types';
import { deepClone, getDatedId } from '../util';
import { hasDOM, isClient, isServer } from '../util/env';
import type { IQueue, QueuedEventUnion } from './types';

/**
 * Global queue for SSR environments
 */
declare global {
  var __TRACKKIT_SSR_QUEUE__: QueuedEventUnion[] | undefined;
}

/**
 * Upper bound on events held in any SSR queue (global or request-scoped).
 * Oldest events are dropped beyond this, so a misbehaving server cannot
 * grow memory without limit.
 */
const SSR_QUEUE_MAX = 100;

function makeSSREvent(
  type: EventType,
  args: unknown[],
  category: ConsentCategory,
  pageContext?: PageContext,
): QueuedEventUnion {
  return {
    id: `ssr_${getDatedId()}`,
    type,
    timestamp: Date.now(),
    args: deepClone(args),
    category,
    pageContext: pageContext ? deepClone(pageContext) : undefined,
  } as QueuedEventUnion;
}

function pushBounded(queue: QueuedEventUnion[], event: QueuedEventUnion) {
  queue.push(event);
  if (queue.length > SSR_QUEUE_MAX) queue.splice(0, queue.length - SSR_QUEUE_MAX);
}

/** Pageviews carry their URL in pageContext (args stay empty), matching the runtime queue. */
function pageviewContext(url?: string): PageContext | undefined {
  return url ? { url, timestamp: Date.now() } : undefined;
}

let globalQueueWarned = false;

function warnGlobalQueueOnce() {
  if (globalQueueWarned || !isServer() || typeof console === 'undefined') return;
  globalQueueWarned = true;
  console.warn(
    '[trackkit] ssrTrack/ssrPageview/ssrIdentify write to a process-wide queue that is shared ' +
    'by every request handled by this server. Concurrent requests can see each other\'s events. ' +
    'Use createSSRQueue() once per request instead.',
  );
}

/** @internal test-only: re-arm the one-time global-queue warning. */
export function resetSSRGlobalQueueWarning() { globalQueueWarned = false; }

/**
 * A server-side event queue scoped to a single request.
 *
 * Create one per request with {@link createSSRQueue}, record events on it
 * while rendering, then embed {@link SSRRequestQueue.serialize} in the HTML.
 * Nothing is shared between requests.
 *
 * @typeParam E - Optional event map for compile-time checking of `track()`.
 */
export interface SSRRequestQueue<E extends EventMap = AnyEventMap> {
  /** Record a custom event. */
  track<K extends string & keyof E>(
    ...args: {} extends E[K]
      ? [name: K, props?: E[K], category?: ConsentCategory]
      : [name: K, props: E[K], category?: ConsentCategory]
  ): void;
  /** Record a pageview for `url` (or, if omitted, the URL the browser is on when it replays the event). */
  pageview(url?: string): void;
  /** Record a user identification. */
  identify(userId: string | null): void;
  /** A copy of the recorded events, oldest first. */
  readonly events: QueuedEventUnion[];
  /** Number of recorded events. */
  readonly size: number;
  /** `<script>` tag that hands these events to the client SDK. Safe to embed in HTML. */
  serialize(): string;
  /** Drop all recorded events. */
  clear(): void;
}

/**
 * Create a server-side event queue for one request.
 *
 * ```ts
 * import { createSSRQueue } from 'trackkit/ssr';
 *
 * const ssr = createSSRQueue();
 * ssr.pageview(req.url);
 * ssr.track('server_render', { route: req.path });
 * html = html.replace('</head>', ssr.serialize() + '</head>');
 * ```
 */
export function createSSRQueue<E extends EventMap = AnyEventMap>(): SSRRequestQueue<E> {
  let queue: QueuedEventUnion[] = [];
  return {
    track(...args: unknown[]) {
      const [name, props, category = 'analytics'] = args as [string, Props | undefined, ConsentCategory | undefined];
      pushBounded(queue, makeSSREvent('track', props === undefined ? [name] : [name, props], category));
    },
    pageview(url?: string) {
      pushBounded(queue, makeSSREvent('pageview', [], 'analytics', pageviewContext(url)));
    },
    identify(userId: string | null) {
      pushBounded(queue, makeSSREvent('identify', [userId], 'essential'));
    },
    get events() { return queue.slice(); },
    get size() { return queue.length; },
    serialize() { return serializeSSRQueue(queue); },
    clear() { queue = []; },
  } as SSRRequestQueue<E>;
}

/** Return a direct reference if present (browser); on server it may be created already elsewhere. */
function getSSRQueueRef(): QueuedEventUnion[] | undefined {
  return globalThis.__TRACKKIT_SSR_QUEUE__;
}

/** Replace the SSR queue with the provided array, or clear it. */
function setSSRQueueRef(next?: QueuedEventUnion[]) {
  if (next && next.length) {
    globalThis.__TRACKKIT_SSR_QUEUE__ = next;
  } else {
    globalThis.__TRACKKIT_SSR_QUEUE__ = undefined;
  }
}

/**
 * Push a raw event into the process-wide SSR queue.
 *
 * @deprecated The global queue is shared by every request on the server.
 * Use {@link createSSRQueue} once per request instead.
 */
export function enqueueSSREvent(
  type: EventType,
  args: unknown[],
  category: ConsentCategory,
  pageContext?: PageContext,
) {
  if (isClient() && type !== 'identify') return;
  warnGlobalQueueOnce();

  // works on server (global), harmless on client (rarely used there)
  if (!globalThis.__TRACKKIT_SSR_QUEUE__) {
    globalThis.__TRACKKIT_SSR_QUEUE__ = [];
  }

  pushBounded(globalThis.__TRACKKIT_SSR_QUEUE__, makeSSREvent(type, args, category, pageContext));
}

/**
 * Queue a pageview in the process-wide SSR queue.
 * @deprecated Use {@link createSSRQueue} once per request instead.
 */
export function enqueueSSRPageview(url?: string) {
  enqueueSSREvent('pageview', [], 'analytics', pageviewContext(url));
}

/**
 * Get (on the server, create) the process-wide SSR queue.
 * @deprecated Use {@link createSSRQueue} once per request instead.
 */
export function getSSRQueue(): QueuedEventUnion[] {
  if (isServer()) {
    if (!globalThis.__TRACKKIT_SSR_QUEUE__) {
      globalThis.__TRACKKIT_SSR_QUEUE__ = [];
    }
  }
  // Client: may be undefined until server serialized it (or after hydration clears it)
  return globalThis.__TRACKKIT_SSR_QUEUE__ ?? [];
}

export function getSSRQueueLength(): number {
  return getSSRQueue().length;
}


/** Drain everything from the SSR queue (what `hydrateSSRQueue` used to do). */
export function flushSSRAll(): QueuedEventUnion[] {
  if (!hasDOM()) return []; // no-op on server
  const ref = getSSRQueueRef();
  if (!ref?.length) return [];
  setSSRQueueRef(); // clear
  return ref;
}

/** Drain only essential items from the SSR queue, leaving the rest in place. */
export function flushSSREssential(): QueuedEventUnion[] {
  if (!hasDOM()) return []; // no-op on server
  const ref = getSSRQueueRef();
  if (!ref?.length) return [];
  const essentials: QueuedEventUnion[] = [];
  const keep: QueuedEventUnion[] = [];
  for (const ev of ref) {
    if (ev?.category === 'essential') essentials.push(ev);
    else keep.push(ev);
  }
  setSSRQueueRef(keep);
  return essentials;
}

/** Drop everything in the SSR queue, return how many were dropped. */
export function clearSSRAll(): number {
  const ref = getSSRQueueRef();
  const n = ref?.length ?? 0;
  setSSRQueueRef();
  return n;
}

/** Drop only non-essential items in the SSR queue, return how many were dropped. */
export function clearSSRNonEssential(): number {
  const ref = getSSRQueueRef();
  if (!ref?.length) return 0;
  let dropped = 0;
  const keep: QueuedEventUnion[] = [];
  for (const ev of ref) {
    if (ev?.category === 'essential') keep.push(ev);
    else dropped++;
  }
  setSSRQueueRef(keep);
  return dropped;
}

/**
 * Serialize events into a `<script>` tag for HTML injection.
 *
 * - With an array: serializes exactly those events.
 * - With no argument: serializes the process-wide SSR queue **and empties it**,
 *   so events recorded for one response are never sent with the next.
 *
 * Prefer {@link createSSRQueue} and its `serialize()` method.
 */
export function serializeSSRQueue(queue?: QueuedEventUnion[]): string {
  if (queue === undefined) {
    queue = getSSRQueueRef() ?? [];
    setSSRQueueRef(); // drain the global queue
  }
  const json = JSON.stringify(queue)
    .replace(/</g, '\\u003C') // prevent </script> break-out
    .replace(/>/g, '\\u003E')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `<script>window.__TRACKKIT_SSR_QUEUE__=${json};</script>`;
}

// Thin wrapper to satisfy IQueue<T>
export class SSRQueue implements IQueue {
  flush() { return flushSSRAll(); }
  flushEssential() { return flushSSREssential(); }
  clear() { return clearSSRAll(); }
  clearNonEssential() { return clearSSRNonEssential(); }
  get size() { return getSSRQueueLength(); }
}

// Legacy
export const hydrateSSRQueue = flushSSRAll;
export const clearSSRQueue = clearSSRAll;

