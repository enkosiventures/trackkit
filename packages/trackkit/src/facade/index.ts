import type { EventType, AnalyticsOptions, Props, ResolvedFacadeOptions, ResolvedProviderOptions, EventMap, AnyEventMap } from '../types';
import { resolveConfig } from './config';
import { ConsentManager } from '../consent/ConsentManager';
import type { ConsentCategory, ConsentStatus, ConsentStoredState } from '../consent/types';
import { PolicyGate } from './policy-gate';
import { ContextService } from './context';
import { ProviderManager } from './provider-manager';
import { NavigationService } from './navigation';
import { logger, createLogger, setGlobalLogger } from '../util/logger';
import { DEFAULT_CATEGORY, DEFAULT_PROVIDER_OPTIONS, FACADE_BASE_DEFAULTS } from '../constants';
import { AnalyticsError, setUserErrorHandler } from '../errors';
import { DiagnosticsService } from './diagnostics';
import type { StatefulProvider } from '../providers/stateful-wrapper';
import { QueueService, EventQueue, type QueuedEventUnion } from '../queues';
import { isServer } from '../util/env';
import { ConnectionMonitor } from '../connection/monitor';
import { OfflineStore, type OfflineEvent } from '../connection/offline-store';
import { PerformanceTracker } from '../performance/tracker';
import type { ResolvedDispatcherOptions } from '../dispatcher/types';
import { getId } from '../util';

/**
 * Wraps a promise and rejects on timeout.
 * - Resolves/rejects with the same value/error as `p` if it settles before the timer.
 * - Rejects with the value returned by `onTimeout()` (or an AnalyticsError) if the timer wins.
 * The resolved type is preserved (Promise<T> in, Promise<T> out).
 */
function withTimeout<T>(p: Promise<T>, ms?: number, onTimeout?: () => unknown): Promise<T> {
  if (!ms) return p;
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(onTimeout ? onTimeout() : new AnalyticsError('Timed out', 'READY_TIMEOUT')), ms);
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}


function returnIfInitialized<T>(obj: T | null, name?: string): T {
  if (!obj) {
    const label = name ? ` - ${name} not ready` : '';
    throw new AnalyticsError(`Analytics not initialized${label}`, 'NOT_INITIALIZED');
  }
  return obj;
}

export class AnalyticsFacade<E extends EventMap = AnyEventMap> {
  readonly id = `AF_${getId()}`;

  private config: {
    facade: ResolvedFacadeOptions;
    provider: ResolvedProviderOptions;
    dispatcher: ResolvedDispatcherOptions;
  } | null = null;

  private initPromise: Promise<void> | null = null;

  private userId: string | null = null;

  private providerIsReady = false;
  private overflowNotified = false;
  private policyReasonsNotified = new Set<string>();

  // Collect calls made before init() (when context/queues don’t exist yet)
  private preInitBuffer: EventQueue = new EventQueue({ maxSize: FACADE_BASE_DEFAULTS.queueSize });

  // Nullable internal services
  private connectionMonitor: ConnectionMonitor | null = null;
  private contextService: ContextService | null = null;
  private performanceTracker: PerformanceTracker | null = null;
  
  // Required internal services and their getters

  private _consent: ConsentManager | null = null;
  private _diagnostics: DiagnosticsService | null = null;
  private _navigation: NavigationService | null = null;
  private _offline: OfflineStore | null = null;
  private _policy: PolicyGate | null = null;
  private _provider: ProviderManager | null = null;
  private _queues: QueueService | null = null;

  private _preInjectedProvider: any | null = null;


  private get consent(): ConsentManager {
    return returnIfInitialized(this._consent, 'ConsentManager');
  }

  private get diagnostics(): DiagnosticsService {
    return returnIfInitialized(this._diagnostics, 'DiagnosticsService');
  }

  private get navigation(): NavigationService {
    return returnIfInitialized(this._navigation, 'NavigationService');
  }

  private get policy(): PolicyGate {
    return returnIfInitialized(this._policy, 'PolicyGate');
  }

  private get provider(): ProviderManager {
    return returnIfInitialized(this._provider, 'ProviderManager');
  }

  private get queues(): QueueService {
    return returnIfInitialized(this._queues, 'QueueService');
  }


  init(opts: AnalyticsOptions = {}): this {
    if (this.initPromise) return this;
    setGlobalLogger(createLogger(!!opts.debug));
    if (opts.onError) {
      // Attempt to set user error handler early to catch
      // any errors before defaults are resolved
      setUserErrorHandler(opts.onError);
    }

    logger.debug("Resolving user configuration");
    this.config = resolveConfig(opts);
    const { facade, provider, dispatcher } = this.config;
    logger.debug("Initializing analytics", { provider: provider.name });

    // Sets error handler to resolved one (user or default)
    setUserErrorHandler(facade.onError);

    this.contextService = new ContextService(facade);
    this._navigation = new NavigationService();
    this._queues = new QueueService({
      maxSize: facade.queueSize,
      debug: !!facade.debug,
      onOverflow: dropped => this.onOverflow(dropped.length),
    });

    this.connectionMonitor = dispatcher.connection?.monitor ? new ConnectionMonitor({
      slowThreshold: dispatcher.connection?.slowThreshold,
      checkInterval: dispatcher.connection?.checkInterval,
    }) : null;
    this._offline = dispatcher.connection?.offlineStorage ? new OfflineStore() : null;

    if (dispatcher.performance?.enabled) {
      this.performanceTracker = new PerformanceTracker();
      this.performanceTracker.markInitStart();
    }

    this.setupProviderDependencies();

    // Consent transitions — attach ONCE per init (not in initialize)
    this.consent?.onChange((to, from) => {
      logger.info('Consent changed', { from, to });
      if (to === 'granted') this.flushQueues();
      if (to === 'denied')  this.consentDeniedFastFlush();
    });

    // If a test stashed a provider, inject it BEFORE load starts
    if (this._preInjectedProvider) {
      // @ts-ignore internal
      this.provider.inject(this._preInjectedProvider);
      this._preInjectedProvider = null;
      this.providerIsReady = true;
    }

    // drain offline on reconnect
    this.connectionMonitor?.subscribe(async (state) => {
      if (state === 'online' && this._offline) {
        const items = await this._offline.drainOffline();
        items.forEach(e => this.execute(e)); // re-checks policy/consent
      }
    });

    // Kick off provider load
    this.initPromise = this.initialize().finally(() => (this.initPromise = null));

    this.drainPreInitBuffer();

    if (this.performanceTracker) {
      this.performanceTracker.markInitComplete();
    }
    return this;
  }

  private async initialize(): Promise<void> {
    try {
      this.attachProviderReadyHandlers();
      await this.provider.load(this.diagnostics, this.performanceTracker);
    } catch (error) {
      // Try to recover by falling back to noop
      try {
        logger.warn('Invalid provider config - falling back to noop', { error });
        this.setupFallbackNoopProvider();
        this.attachProviderReadyHandlers();
        await this.provider.load(
          this.diagnostics,
          this.performanceTracker,
        );
      } catch (fallbackErr) {
        // Hard failure: make waiters fail fast
        this.config?.facade.onError?.(
          new AnalyticsError(
            'Initialization failure',
            'INIT_FAILED',
            this.provider.name() ?? 'unknown',
            fallbackErr,
          )
        );
      }
    }
  }

  // === Public API (compat with README & legacy singleton) ===

  track<K extends string & keyof E>(
    ...args: {} extends E[K]
      ? [name: K, props?: E[K], category?: ConsentCategory]
      : [name: K, props: E[K], category?: ConsentCategory]
  ): void {
    const [name, props, category = DEFAULT_CATEGORY] = args;
    this.execute({ type: 'track', args: [name, props as Props], category });
  }

  pageview(url?: string) {
    this.execute({ type: 'pageview', url });
  }

  identify(userId: string | null) {
    this.userId = userId;
    // A user ID is personal data: identify is gated like any analytics event
    // (queued while consent is pending, dropped when denied).
    this.execute({ type: 'identify', args: [userId], category: DEFAULT_CATEGORY });
  }

  // Consent passthroughs
  getConsent(): ConsentStatus | 'unknown' {
    return this.consent?.getStatus() ?? 'unknown';
  }
  getSnapshot(): ConsentStoredState | null {
    return this.consent?.snapshot() || null;
  }
  grantConsent() { this.consent?.grant(); }
  denyConsent() { this.consent?.deny(); }
  resetConsent() { this.consent?.reset?.(); }

  onConsentChange(cb: (status: ConsentStatus, prev: ConsentStatus) => void): () => void {
    return this.consent?.onChange(cb) ?? (() => {});
  }

  // Ready utilities

  /**
   * Wait for the SDK to be ready.
   *
   * There are two notions of "ready":
   * - "provider": the analytics provider has finished initializing (scripts loaded, SDK ready).
   *               Consent state is ignored. Use this when you just need the plumbing up.
   * - "tracking": the provider is ready AND the current policy gate allows sending analytics events
   *               for the given consent category (defaults to "analytics"). I.e., consent is granted
   *               (or otherwise allowed), DNT/domain gates pass, etc.
   *
   * By default we resolve for **provider** readiness because most callsites want “SDK initialized”
   * semantics. Use `{ mode: 'tracking' }` when you explicitly need “can send analytics now”.
   *
   * Returns:
   *   Promise<boolean> – resolves to `true` when the requested readiness is achieved;
   *   rejects with an AnalyticsError('READY_TIMEOUT') if the timeout elapses first.
   */
  public waitForReady(opts?: { timeoutMs?: number; mode?: 'tracking' | 'provider' }): Promise<boolean> {
    const mode = opts?.mode ?? 'provider';

    // Snapshot current readiness
    const providerReadyNow = !!this.isProviderReady();
    const consent = this.consent?.getStatus?.() ?? 'pending';
    const trackingReadyNow = providerReadyNow && consent === 'granted';

    if ((mode === 'provider' && providerReadyNow) ||
        (mode === 'tracking' && trackingReadyNow)) {
      return Promise.resolve(true);
    }

    const p = new Promise<boolean>((resolve) => {
      let done = () => { cleanup(); resolve(true); };
      let cleaners: Array<() => void> = [];

      // Provider readiness
      if (!providerReadyNow && this.provider?.onReady) {
        const off = this.provider.onReady(() => {
          if (mode === 'provider') {
            done();
          } else {
            // tracking: need consent granted too
            const s = this.consent?.getStatus?.() ?? 'pending';
            if (s === 'granted') done();
          }
        });
        if (typeof off === 'function') cleaners.push(off);
      }

      // Consent changes (only relevant for tracking mode)
      if (mode === 'tracking' && this.consent?.onChange) {
        const offConsent = this.consent.onChange((s) => {
          if (s === 'granted' && (this.isProviderReady() || providerReadyNow)) {
            done();
          }
        });
        if (typeof offConsent === 'function') cleaners.push(offConsent);
      }

      function cleanup() {
        for (const off of cleaners) { try { off(); } catch {} }
        cleaners = [];
      }
    });

    return withTimeout(p, opts?.timeoutMs);
  }

  getQueueSize(): number { return this._queues?.size() ?? this.preInitBuffer.size; }

  hasQueuedEvents(): boolean { return this.getQueueSize() > 0; }

  /**
   * Attempt to drain pending queues *if* conditions allow, and return how many
   * events were processed (sent or dropped by policy).
   *
   * Behavior by state:
   * - Provider NOT ready → no-op, returns 0.
   * - No ConsentManager → treat as unrestricted; drain all queues; return count.
   * - Consent = "granted" → drain all queues; return count.
   * - Consent = "pending" → process only "essential" events; analytics remain queued; return count of essentials processed.
   * - Consent = "denied"  → process only "essential" events if allowed by `allowEssentialOnDenied`;
   *                         analytics events are cleared/dropped. The return value includes the number of
   *                         essential events processed plus the number of analytics events dropped.
   *
   * Notes:
   * - “Processed” == attempted (sent or dropped), so this number can be >0 even if delivery was blocked.
   * - Safe and idempotent to call repeatedly.
   *
   * @returns {number} Number of events processed in this call.
   */
  async flushIfReady(): Promise<number> {
    if (!this.providerIsReady) return 0;

    const status = this._consent?.getStatus();

    let processed = 0;
    switch (status) {
      case 'granted':
      case undefined: // no consent manager => treat as granted
        // return this.executeQueuedEvents(this.queues.flushAll());
        processed += this.executeQueuedEvents(this.queues.flushAll());
        break;

      case 'pending':
        // run essentials now; keep analytics queued
        // return this.executeQueuedEvents(this.queues.flushEssential());
        processed += this.executeQueuedEvents(this.queues.flushEssential());
        break;

      case 'denied':
        // return this.consentDeniedFastFlush();
        processed += this.consentDeniedFastFlush();
        break;

      default:
        return 0;
    }

    return processed;
  }

  getDiagnostics() { return this.diagnostics.getSnapshot(); }

  destroy() {
    this.navigation.stop();
    this.provider.destroy();
    this.queues.clearAll();
    this.contextService?.reset();
    setUserErrorHandler(null);
    this.providerIsReady = false;
    this._preInjectedProvider = null;
    this.preInitBuffer = new EventQueue({ maxSize: FACADE_BASE_DEFAULTS.queueSize });
  }

  // === Internals ===

  private execute({ type, args = [], url, category = DEFAULT_CATEGORY }: { type: EventType; args?: unknown[]; url?: string; category?: ConsentCategory; }) {
    logger.debug('facade executing', { type, args, url, category });
    // If init() hasn’t run yet, we don’t have context/queues. Buffer per instance.

    if (!this.contextService) {
      const bufferedCtx = url ? { url: url as string } : undefined;
      this.preInitBuffer.enqueue(type, args as any, category, bufferedCtx);
      return;
    }

    const resolvedUrl = this.contextService.normalizeUrl(url ?? this.contextService.resolveCurrentUrl());
    // Only attach the user ID when analytics consent allows it, so essential
    // events sent while consent is pending or denied never carry it.
    const ctx = this.contextService.buildPageContext(resolvedUrl, this.analyticsAllowed() ? this.userId : null);

    if (isServer() && type !== 'identify') {
      this.queues.enqueue(type, args as any, category, ctx); 
      return;
    }

    const decision = this.policy.shouldSend(type, category, resolvedUrl);
    logger.debug("Policy gate decision:", decision);
    const providerReady = this.isProviderReady();
    const transient = !providerReady || decision.reason === 'consent-pending';
    this.diagnostics.updatePolicyDiagnostics(decision.reason, transient);

    // Persist to the offline store only events the policy gate fully allows.
    // Blocked events (DNT, denied consent, excluded domain/path) are never
    // written to storage, and consent-pending events stay in the in-memory
    // queue below rather than being persisted before the user has chosen.
    if (decision.ok && this.connectionMonitor && !this.connectionMonitor.isHealthy() && this._offline) {
      this.saveOffline({ type, args, url: resolvedUrl, category, timestamp: Date.now() });
      return;
    }

    if (decision.ok && providerReady) {
      if (type === 'pageview') {
        if (this.contextService.isDuplicatePageview(resolvedUrl)) {
          logger.debug('duplicate pageview', { resolvedUrl });
          return;
        }
        this.contextService.markPlanned(resolvedUrl);
      }

      logger.debug('Facade calling provider', { type });
      this.provider.call(type, args, ctx)
        ?.then(() => {
          if (type === 'pageview') this.contextService!.markSent(resolvedUrl);
        })
        .catch(err => {
          logger.error('Provider call failed', { type, error: err });
          this.signalProviderError(type, err);
        });
      return;
    }

    if (transient && decision.reason !== 'consent-denied') {
      logger.warn('Queuing event due to transient policy block', { reason: decision.reason });
      this.queues.enqueue(type, args as any, category, ctx);
      if (type === 'track' && decision.reason === 'consent-pending') {
        logger.debug('Promoting implicit consent if allowed');
        this.consent?.promoteImplicitIfAllowed?.();
      }
      return;
    }

    logger.warn("Policy gate blocked:", decision.reason);
    this.signalPolicyBlocked(decision.reason);
  }

  private drainPreInitBuffer() {
    logger.debug('Draining pre-init buffer');
    const buffered = this.preInitBuffer.flush();
    return this.executeQueuedEvents(buffered);
  }

  private flushQueues(policy: 'execute-all' | 'execute-essential' = 'execute-all'): number {
    let events = this.queues.flushAll();
    logger.debug('Queues flushed by facade', { count: events.length, policy });
    if (policy === 'execute-essential') {
      events = events.filter(e => e.category === 'essential');
    }
    return this.executeQueuedEvents(events);
  }

  private analyticsAllowed(): boolean {
    return this.consent ? this.consent.isAllowed(DEFAULT_CATEGORY) : true;
  }

  private saveOffline(event: OfflineEvent) {
    // Fire-and-forget; storage may be sync (localStorage) or async (future IndexedDB)
    try {
      this._offline!.saveOffline([event]).catch(() => { logger.error('offline save failed'); });
    } catch {
      logger.error('offline save threw synchronously');
    }
  }

  private consentDeniedFastFlush(): number {
    const essentialsAllowed = this.consent?.isAllowed('essential') ?? false;

    // Events persisted for later delivery must not outlive a denial either.
    this._offline?.removeOffline(e => !(essentialsAllowed && e.category === 'essential'))
      .catch(() => { logger.error('offline purge failed'); });

    if (!essentialsAllowed) {
      // nothing is allowed; drop all fast
      return this.queues.clearAll();
    }

    // essentials allowed: execute essentials, then drop the rest
    const processed = this.executeQueuedEvents(this.queues.flushEssential());
    const dropped = this.queues.clearNonEssential();
    return processed + dropped;
  }

  private executeQueuedEvents(events: QueuedEventUnion[]) {
    events.forEach(e => {
      // Pageviews carry their URL in pageContext. Queues serialized by
      // trackkit <= 0.1.0 put it in args[0] instead; accept both.
      if (e.type === 'pageview') {
        const legacyUrl = typeof e.args?.[0] === 'string' ? e.args[0] : undefined;
        this.execute({ type: 'pageview', url: e.pageContext?.url ?? legacyUrl, category: e.category });
        return;
      }
      this.execute({
        type: e.type as EventType,
        args: e.args,
        url: e.pageContext?.url,
        category: e.category,
      });
    });
    return events.length;
  }

  private sendInitialPV() {
    if (!this.config?.facade.autoTrack) return;
    const url = this.contextService?.normalizeUrl(this.contextService?.resolveCurrentUrl());
    this.pageview(url);
  }

  private maybeStartAutotrack() {
    if (!this.config?.facade.autoTrack) return;
    this.navigation.start((url) => {
      this.execute({ type: 'pageview', url });
    });
  }

  private isProviderReady(): boolean {
    return this.providerIsReady;
  }

  private setupProviderDependencies() {
    if (!this.config) {
      throw new AnalyticsError(
        'Cannot setup provider dependencies: not initialized',
        'INVALID_CONFIG'
      );
    }

    const { facade, provider, dispatcher } = this.config;
    this._consent = new ConsentManager(facade.consent);
    this._policy = new PolicyGate(facade, this.consent);
    this._provider = new ProviderManager(provider, facade, dispatcher);
    this._diagnostics = new DiagnosticsService(
      this.id, facade, dispatcher, this.consent,
      this.queues, this.contextService, this.provider,
      this.performanceTracker,
    );
  }

  private attachProviderReadyHandlers() {
    if (!this.provider.onReady) {
      const err = new AnalyticsError(
        'Provider is not ready-capable',
        'PROVIDER_ERROR',
        this.provider.name(),
      );
      this.config?.facade.onError(err);
      return;
    }

    this.provider.onReady(() => {
      logger.info('Provider is ready');

      // Provider is now safe to talk to
      this.providerIsReady = true;

      // Enqueue initial PV now; PolicyGate decides send/queue/drop
      if (this.config?.facade.autoTrack) this.sendInitialPV();

      // Start SPA listeners right away; PolicyGate will handle gating
      this.maybeStartAutotrack();

      // Flush behavior depends on consent
      this.flushIfReady();
    });
  }

  private onOverflow(count: number) {
    if (this.overflowNotified) return;
    this.overflowNotified = true;
    logger.warn('Queue overflow; dropping events', { count });
    try {
      const err = new AnalyticsError(
        `Dropped ${count} event(s) due to queue overflow`,
        'QUEUE_OVERFLOW',
        this.provider.name(),
      );
      this.config?.facade.onError(err);
    } catch {}
  }

  private signalPolicyBlocked(reason: string) {
    if (this.policyReasonsNotified.has(reason)) return;
    this.policyReasonsNotified.add(reason);
    logger.info('Event blocked by policy', { reason });
    try {
      const err = new AnalyticsError(
        `Event blocked by policy: ${reason}`,
        'POLICY_BLOCKED',
        this.provider.name(),
      );
      this.config?.facade.onError(err);
    } catch {}
  }

  private signalProviderError(type: string, error: unknown) {
    logger.warn('Provider call errored', { type, error });
    try {
      const err = new AnalyticsError(
        `Provider error calling ${type}`,
        'PROVIDER_ERROR',
        this.provider.name(),
      );
      this.config?.facade.onError(err);
    } catch {}
  }

  private setupFallbackNoopProvider() {
    try { this.provider?.destroy(); } catch {}

    if (this.config) {
      this.config.provider = DEFAULT_PROVIDER_OPTIONS;
    } else {
      this.config = resolveConfig();
    }

    this.setupProviderDependencies();
  }

  /** @internal test-only */
  setProvider(p: any) {
    // Delegate to ProviderManager test hook
    // (no public export; tests can use // @ts-expect-error)
     
    // @ts-ignore
    if (this._provider) {
      this.provider.inject(p);
      this.providerIsReady = true; 
    }

    // --- Pre-init injection path ---
    // Stash for init(); treat provider as ready for readiness purposes
    this._preInjectedProvider = p;
    this.providerIsReady = true; 
  }

  /** @internal test-only */
  getProvider(): StatefulProvider | null {
    return this.provider.get() ?? null;
  }

  /** @internal test-only */
  preInjectForTests(p: any) { this._preInjectedProvider = p; }
}
