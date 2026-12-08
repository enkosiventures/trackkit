/**
 * SSR entry point for trackkit/ssr
 * 
 * Exports server-side tracking functions and SSR queue utilities.
 * Use this module when you need to track events during SSR and serialize
 * the queue for client hydration.
 */

// Re-export server-safe tracking functions (they detect SSR automatically)
export {
  track as ssrTrack,
  pageview as ssrPageview,
  identify as ssrIdentify
} from './facade/singleton';


// Recommended: one queue per request. Events never leak between requests.
export { createSSRQueue, type SSRRequestQueue } from './queues/ssr';

// Process-wide queue helpers (deprecated on the server: the queue is shared
// by every request). The browser hydrates from window.__TRACKKIT_SSR_QUEUE__
// whichever API produced it.
export {
  serializeSSRQueue,
  getSSRQueue,
  getSSRQueueLength,
  enqueueSSREvent,
} from './queues/ssr';
