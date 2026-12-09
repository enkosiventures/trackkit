import type { FallbackStrategy } from "./types";

export type BlockerDetection = { blocked: boolean; method?: 'fetch'|'dns'|'unknown'; confidence: number; fallback?: FallbackStrategy; };

/**
 * Probe whether requests to a well-known analytics host are blocked.
 *
 * Uses a `no-cors` HEAD request and an image request only. It never injects
 * or executes remote scripts.
 */
export async function detectBlockers(): Promise<BlockerDetection> {
  const results: BlockerDetection[] = await Promise.all([
    checkFetch(), checkDNS()
  ]);
  const blocked = results.some(r => r.blocked);
  const confidence = Math.max(...results.map(r => r.confidence));
  const method = results.find(r => r.blocked)?.method || 'unknown';
  const fallback: FallbackStrategy | undefined = blocked ? (method === 'dns' ? 'beacon' : 'proxy') : undefined;
  return { blocked, method, confidence, fallback };
}

function checkFetch(): Promise<BlockerDetection> {
  // SSR-safe: if fetch is absent, we cannot meaningfully probe; return neutral
  if (typeof fetch === 'undefined') {
    return Promise.resolve({ blocked: false, confidence: 0 });
  }
  return new Promise(resolve => {
    const ctrl = new AbortController();
    const t = setTimeout(() => { ctrl.abort(); resolve({ blocked: true, method: 'fetch', confidence: 0.7 }); }, 1000);
    fetch('https://www.google-analytics.com/g/debug', { method: 'HEAD', mode: 'no-cors', signal: ctrl.signal })
      .then(() => { clearTimeout(t); resolve({ blocked: false, confidence: 0.8 }); })
      .catch(() => { clearTimeout(t); resolve({ blocked: true, method: 'fetch', confidence: 0.7 }); });
  });
}

function checkDNS(): Promise<BlockerDetection> {
  // SSR-safe: no Image constructor in non-DOM environments
  if (typeof Image === 'undefined') {
    return Promise.resolve({ blocked: false, confidence: 0 });
  }
  return new Promise(resolve => {
    const img = new Image();
    const t = setTimeout(() => resolve({ blocked: true, method: 'dns', confidence: 0.6 }), 1000);
    img.onload = () => { clearTimeout(t); resolve({ blocked: false, confidence: 0.7 }); };
    img.onerror = () => { clearTimeout(t); resolve({ blocked: true, method: 'dns', confidence: 0.7 }); };
    img.src = 'https://www.google-analytics.com/favicon.ico';
  });
}