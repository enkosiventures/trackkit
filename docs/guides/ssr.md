---
title: "SSR Analytics: Queue-Only Server Events and Client Hydration"
description: "Track server-side pageviews without initializing providers on the server. Serialize the SSR queue into HTML and hydrate on the client exactly once."
---
# Server-Side Rendering (SSR)

Trackkit supports SSR in a strictly queue-only mode.  
This allows you to record events during HTML/template generation without shipping any analytics logic to the server.


## When to use SSR tracking

Use the SSR API when:

- You need *first navigation* events even before client JS loads  
  (e.g. SEO landing pages, server-routed frameworks)
- You want consistent analytics across hybrid render models
- You want deterministic event presence even if hydration is delayed


## What SSR tracking **does not** do

- ❌ **Does NOT initialise providers server-side**  
  No scripts, no network calls, no provider lifecycle.

- ❌ **Does NOT manipulate consent**  
  Consent is evaluated only in the browser.

- ❌ **Does NOT flush or send**  
  Events are serialized into the HTML and replayed by the client.


## How hydration works

Create **one queue per request** with `createSSRQueue()`, record events on it while rendering, and embed its `serialize()` output in the HTML:

```ts
import { createSSRQueue } from 'trackkit/ssr';

export function renderPage(req) {
  // One queue per request: nothing is shared with other requests.
  const ssr = createSSRQueue();
  ssr.pageview(req.url);
  ssr.track('server_render', { path: req.path });

  const html = renderAppToString(req);

  return `
    <!doctype html>
    <html>
      <head>
        ${ssr.serialize()}
      </head>
      <body>
        <div id="root">${html}</div>
        <script src="/client.bundle.js"></script>
      </body>
    </html>
  `;
}
```

`serialize()` returns a script tag, escaped so event data cannot break out of it:

```html
<script>window.__TRACKKIT_SSR_QUEUE__=[...events...];</script>
```

Put it **before** your client bundle so the queue exists when the SDK starts.

::: warning Don't use the process-wide queue on a server
`ssrTrack()`, `ssrPageview()`, `ssrIdentify()` and `enqueueSSREvent()` write to a single queue that lives in the server process and is shared by **every request** that server handles. With concurrent visitors, one visitor's events, including `ssrIdentify()` user IDs, can be serialized into another visitor's page. These helpers are deprecated and log a warning on first use on the server. Use `createSSRQueue()` instead.

If you can't migrate yet, call `serializeSSRQueue()` with **no arguments** exactly once per response. Since 0.1.1 that call also empties the process-wide queue, so events no longer pile up across responses. Concurrent requests that interleave on the same server can still mix their events, though.
:::

On the client:

```ts
import { createAnalytics } from 'trackkit';

const analytics = createAnalytics({
  provider: { name: 'plausible', site: 'example.com' },
});

// Any events serialised into window.__TRACKKIT_SSR_QUEUE__ are hydrated
// and replayed (subject to consent).
analytics.pageview(); // client-side navigation
```

**Hydration semantics:**

* In the browser, the serialized events live in `window.__TRACKKIT_SSR_QUEUE__` for that page only.
* During client initialization, the SSR queue is hydrated once, replayed once (subject to consent and provider readiness), and then discarded.
* Items are replayed **only if**:

  * Provider is ready, **and**
  * Consent allows analytics events.
* After hydration, the SSR queue is considered empty and never replayed again.
* SSR events preserve their category ([`essential` or `analytics`](/reference/glossary#essential-vs-analytics-events)) and are subject to the same consent and PolicyGate rules as runtime events. Hydration does not bypass consent.

For details on how events are buffered and drained across SSR + runtime queues, see:

- [Queue Management](/guides/queue-management) – overflow semantics, `flushEssential`, and queue trimming.
- [Debugging & Diagnostics](/guides/debugging-and-diagnostics) – inspecting queue sizes and last URLs via `getDiagnostics()`.


## API surface (from `trackkit/ssr`)

```ts
import { createSSRQueue, type SSRRequestQueue } from 'trackkit/ssr';

const ssr = createSSRQueue();          // or createSSRQueue<MyEvents>() for typed track()
ssr.pageview('/pricing');              // URL to report; omit to use the browser's URL at replay
ssr.track('server_render', { a: 1 });  // optional third argument: consent category
ssr.identify('user-123');
ssr.events;                            // copy of recorded events
ssr.size;                              // number of recorded events
ssr.serialize();                       // <script> tag for the HTML
ssr.clear();
```

**Notes:**

* Each queue holds at most 100 events; the oldest are dropped beyond that.
* Recorded props are copied, so changing an object after `track()` does not change the event.
* The SSR queue is separate from the client runtime queue.
* Deprecated process-wide helpers, kept for compatibility: `ssrTrack`, `ssrPageview`, `ssrIdentify`, `enqueueSSREvent`, `getSSRQueue`, `getSSRQueueLength`. `serializeSSRQueue(events)` serializes the array you pass; with no argument it serializes and empties the process-wide queue.
