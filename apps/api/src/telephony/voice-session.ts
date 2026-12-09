/**
 * Speculative Prefetch + In-Flight Promise Reuse for Voice Sessions.
 *
 * When a caller asks an informational question over the phone:
 *  1. Kick off `searchKnowledge` BEFORE the LLM runs, bounded by
 *     `PREFETCH_MAX_MS` (default 900 ms).
 *  2. Because structured fast-paths finish in 8–50 ms, the LLM receives the
 *     verified answer in its prompt and replies in 1 LLM call instead of 2.
 *  3. If a slower vector RAG search exceeds `PREFETCH_MAX_MS`, we DO NOT abort
 *     or discard it — we keep the Promise in flight in `inFlightSearches` so
 *     when the LLM invokes `search-knowledge`, it reuses the exact in-flight
 *     Promise instead of running a duplicate search.
 */

import { normalizePhoneAsr } from '../knowledge/fast-path/phonetic-normalizer';
import { NON_MDA_RE } from '../knowledge/fast-path/mda-search';

export const PREFETCH_MAX_MS = Number(process.env.VOICE_PREFETCH_MAX_MS) || 900;
const IN_FLIGHT_TTL_MS = 15_000;

export interface PrefetchResult<T> {
  readonly hit: boolean;
  readonly timedOut: boolean;
  readonly value: T | null;
  readonly elapsedMs: number;
  readonly cacheKey: string;
}

interface InFlightEntry<T> {
  readonly promise: Promise<T>;
  readonly startedAt: number;
}

/**
 * Determine whether a caller utterance looks like an informational query worth
 * speculatively prefetching (excludes short yes/no turns, greetings, complaints,
 * and active emergencies).
 */
export function isInformationalQuery(transcript: string): boolean {
  const clean = (transcript ?? '').trim();
  if (clean.length < 8) return false;
  if (/^(yes|no|yeah|nope|okay|ok|hello|hi|good\s+(morning|afternoon|evening)|thank\s+you|bye|goodbye)[.!?]*$/i.test(clean)) {
    return false;
  }
  if (NON_MDA_RE.test(clean)) return false;

  return /\b(who|what|where|when|how|which|tell\s+me|do\s+you\s+know|ministry|agency|governor|commissioner|project|water|hospital|gohealth|gsirs|gsema|fee|cost|office|contact|helpline|enrol|enroll|register|manifesto|lga|ward)\b/i.test(
    clean,
  );
}

/**
 * Normalize a query into a stable deduplication key so the prefetch and a
 * subsequent LLM tool call ("search-knowledge") hit the same in-flight promise.
 */
export function prefetchKeyFor(organizationId: string, query: string): string {
  const { normalized } = normalizePhoneAsr(query);
  const canonical = normalized
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${organizationId}::${canonical}`;
}

export class VoicePrefetchManager<T = unknown> {
  private readonly inFlight = new Map<string, InFlightEntry<T>>();

  private pruneExpired(): void {
    const now = Date.now();
    for (const [k, entry] of this.inFlight.entries()) {
      if (now - entry.startedAt > IN_FLIGHT_TTL_MS) {
        this.inFlight.delete(k);
      }
    }
  }

  /**
   * Kick off a speculative search before the LLM turn.
   * Resolves within `maxMs` (default 900 ms). If the search takes longer,
   * returns `{ hit: false, timedOut: true, value: null }` while keeping the
   * Promise in flight for reuse by `getOrRun`.
   */
  async prefetch(
    organizationId: string,
    query: string,
    runner: () => Promise<T>,
    maxMs: number = PREFETCH_MAX_MS,
  ): Promise<PrefetchResult<T>> {
    this.pruneExpired();
    const start = Date.now();
    const cacheKey = prefetchKeyFor(organizationId, query);

    let entry = this.inFlight.get(cacheKey);
    if (!entry) {
      const promise = runner().catch((err) => {
        this.inFlight.delete(cacheKey);
        throw err;
      });
      entry = { promise, startedAt: start };
      this.inFlight.set(cacheKey, entry);
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutSentinel = Symbol('prefetch_timeout');
    try {
      const winner = await Promise.race([
        entry.promise,
        new Promise<typeof timeoutSentinel>((resolve) => {
          timer = setTimeout(() => resolve(timeoutSentinel), maxMs);
        }),
      ]);
      if (winner === timeoutSentinel) {
        return {
          hit: false,
          timedOut: true,
          value: null,
          elapsedMs: Date.now() - start,
          cacheKey,
        };
      }
      return {
        hit: true,
        timedOut: false,
        value: winner,
        elapsedMs: Date.now() - start,
        cacheKey,
      };
    } catch {
      return {
        hit: false,
        timedOut: false,
        value: null,
        elapsedMs: Date.now() - start,
        cacheKey,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Called by `search-knowledge`: reuses an in-flight (or recently completed
   * within TTL) prefetch promise if one exists for the same org + normalized
   * query, avoiding a duplicate RAG round-trip.
   */
  getOrRun(organizationId: string, query: string, runner: () => Promise<T>): { promise: Promise<T>; reused: boolean } {
    this.pruneExpired();
    const cacheKey = prefetchKeyFor(organizationId, query);
    const existing = this.inFlight.get(cacheKey);
    if (existing) {
      // Consume the prefetched entry once so subsequent turns/writes never read stale data.
      this.inFlight.delete(cacheKey);
      return { promise: existing.promise, reused: true };
    }
    const promise = runner().finally(() => {
      if (this.inFlight.get(cacheKey)?.promise === promise) {
        this.inFlight.delete(cacheKey);
      }
    });
    this.inFlight.set(cacheKey, { promise, startedAt: Date.now() });
    return { promise, reused: false };
  }

  /** Clear all tracked entries (for testing or graceful shutdown). */
  clear(): void {
    this.inFlight.clear();
  }

  size(): number {
    this.pruneExpired();
    return this.inFlight.size;
  }
}

/** Shared process-wide prefetch manager used by voice sessions and AgentToolsService. */
export const sharedVoicePrefetch = new VoicePrefetchManager<any>();
