# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Trackkit follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html) from **1.0.0** onwards.
During the **0.x beta**, breaking changes may occur between minor versions and will be noted here.

---

## [Unreleased]

### Security

- **SSR events could leak between requests.** `ssrTrack`, `ssrPageview` and `ssrIdentify` write to one queue held in the server process, and nothing emptied it, so every rendered page carried the events (including `ssrIdentify` user IDs) of all earlier requests on that server. `serializeSSRQueue()` with no argument now empties that queue after serializing it, and the queue is capped at 100 events.
- **`identify()` ignored consent.** It was tagged essential, so the user ID was sent while consent was pending, and after denial when `allowEssentialOnDenied` was set. The stored ID was also attached to essential events sent without consent. `identify()` is now an analytics event, and the user ID is attached to events only while analytics consent is granted.
- **Offline storage persisted blocked events.** While offline, events were written to `localStorage` before the policy gate ran, so events blocked by Do Not Track, denied consent or domain rules (including `identify` user IDs) were stored, and events were persisted before consent was given. Only events the gate allows are now persisted; pending events stay in memory, and stored analytics events are deleted when consent is denied.

### Fixed

- The published package did not include the `LICENSE` file.
- Invalid configuration (for example a missing site ID) was reported only through `onError` or in debug mode, so analytics silently fell back to the no-op provider. Without `onError`, `INVALID_CONFIG` and `INIT_FAILED` are now always printed with `console.warn`.
- `detectBlockers` no longer injects Google's `analytics.js` into the page to test for blockers. That loaded and ran Google's tracker on the host site and failed under a strict CSP. Detection now uses only the fetch and image probes.
- With `connection.monitor` on and `offlineStorage` off, events sent while offline threw `NOT_INITIALIZED`.

### Added

- `createSSRQueue()` in `trackkit/ssr`: a queue scoped to one request, with `track`, `pageview`, `identify`, `events`, `size`, `serialize()` and `clear()`. Accepts an event map for typed `track()`.

### Changed

- SSR pageviews store their URL in `pageContext`, like client pageviews. Pageviews serialized by 0.1.0 still replay with the right URL.
- SSR event props are copied when recorded.

### Deprecated

- `ssrTrack`, `ssrPageview`, `ssrIdentify`, `enqueueSSREvent`, `getSSRQueue` and `getSSRQueueLength`. They log a one-time warning when used on a server. Use `createSSRQueue()`.

---

## [0.1.0] - 2026-03-24

First public beta release.

### Added

- Export `ConsentStoredState` from the main `trackkit` entry point (`src/index.ts`). Previously accessible only as an internal type; now importable as `import type { ConsentStoredState } from 'trackkit'`.
- Export `DiagnosticsSnapshot` from the main `trackkit` entry point. Previously required a direct import from `facade/diagnostics`; now importable as `import type { DiagnosticsSnapshot } from 'trackkit'`.

### Changed

- **Breaking (docs):** Provider configuration now uses a nested `provider` object rather than a top-level string plus loose fields.

  Before (was documented incorrectly, never actually worked):
  ```ts
  createAnalytics({ provider: 'umami', site: 'abc', host: 'https://...' });
  ```

  After (correct, matches the actual `ProviderOptions` discriminated-union type):
  ```ts
  createAnalytics({ provider: { name: 'umami', site: 'abc', host: 'https://...' } });
  ```

  Provider-specific fields (`site`, `host`, `website`, `domain`, `measurementId`, `apiSecret`, etc.) belong inside the `provider` object. Facade-level fields (`autoTrack`, `debug`, `doNotTrack`, `queueSize`, `consent`, etc.) remain at the top level.

- **Docs:** The correct configuration type name is `AnalyticsOptions` (not `InitOptions`, which does not exist). All documentation references updated.

### Fixed

- **API reference corrections** (`docs/reference/api.md`):
  - `track()` third parameter is `category?: ConsentCategory`, not `url?`.
  - `identify()` signature is `identify(userId: string | null)` — no `traits` parameter.
  - `pageview()` signature is `pageview(url?: string)` — no structured object form.
  - `waitForReady()` accepts `opts?: { timeoutMs?: number; mode?: string }`, not a bare `timeoutMs` number.
  - `getConsent()` returns `ConsentStoredState | null`, not `ConsentStoredState | undefined`.
  - `onConsentChange()` handler receives `(status: ConsentStatus, prev: ConsentStatus)`, not `(state: ConsentStoredState)`.
  - Removed `setConsent()` from the public API docs. Use `grantConsent()`, `denyConsent()`, or `resetConsent()` instead.

- **SSR example** (`packages/trackkit/README.md`): Corrected a misleading example that called `ssrTrack('pageview', { url: '/home' })` — this would create a custom event named `"pageview"`, not a proper SSR pageview. The correct call is `ssrPageview('/home')`.

- All documentation code examples updated to use the correct nested provider config syntax (see above).

---

## [0.0.1] — Initial pre-release

First tracked revision. Internal beta only.
