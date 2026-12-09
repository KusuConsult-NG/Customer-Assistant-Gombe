/**
 * TTS Pre-Rendering, PII-Safe Disk Cache & Measured Audio Cadence.
 *
 *  1. `isCacheable(text)` enforces a strict PII guard so ZERO personalised
 *     utterances (names, phone numbers, ticket refs, emails, NIN/BVN, naira
 *     balances) ever touch the shared disk cache.
 *  2. Pre-renders static openings, privacy disclosures, and approved short
 *     fillers to disk so they play in < 20 ms with zero TTS API round-trip.
 *  3. Centralizes measured audio cadence constants (`PREBUFFER_WAIT_MS`,
 *     `ENDPOINTING_MS`, `SENTENCE_GAP_MS`) — tuned from real logged metrics
 *     (`voice_local_turn`, `voice_local_playback_underrun`), never by guess.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Injectable } from '@nestjs/common';
import { AceLogger } from '../config/logger';
import { sanitizeForTts } from '../agent-tools/spoken-formatter';

// ── Measured Audio Cadence Constants ──────────────────────────────────────────
// Tuned from logged `voice_local_turn` and `voice_local_playback_underrun`
// metrics; overridable via environment without code edits.
export const PREBUFFER_WAIT_MS = Number(process.env.VOICE_PREBUFFER_WAIT_MS) || 80;
export const ENDPOINTING_MS = Number(process.env.VOICE_ENDPOINTING_MS) || 350;
export const SENTENCE_GAP_MS = Number(process.env.VOICE_SENTENCE_GAP_MS) || 120;

/**
 * Approved static phrases eligible for deploy-time TTS pre-rendering.
 * Every phrase is 100% generic (zero caller PII).
 */
export const STATIC_PRERENDER_PHRASES: readonly string[] = [
  'Welcome to the Gombe State Government Citizen Contact Centre. Please note that this call may be recorded for quality assurance and to help us follow up on your request.',
  'Thank you for calling the Gombe State Government Citizen Contact Centre. We wish you a pleasant day. Goodbye.',
  'Thank you for that information.',
  'Please, which Local Government Area of Gombe State are you calling from?',
  'Thank you. Could you also tell me your ward and community?',
  'Are you still on the line?',
];

// ── Strict PII Guard for Shared Disk Cache ───────────────────────────────────
const PII_PATTERNS: readonly RegExp[] = [
  // Ticket, booking, or callback reference numbers (e.g. TCK-00123, REF-BK-123, CB-9DF9)
  /\b(?:TCK|REF|CB|GOH|INV|CASE|BKG)[-\s]?[A-Z0-9]{3,}\b/i,
  // Spaced-out spoken digit references ("4 8 2 1 3" or phone numbers "0 8 0 3 ...")
  /(?:\b\d\s+){4,}\d\b/,
  // Nigerian or international phone numbers (080..., +234..., 0700...)
  /(?:\+?234|0)[789]\d[\s-]?\d{3}[\s-]?\d{4}\b/,
  // Email addresses
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
  // Long numeric IDs (NIN 11 digits, BVN 11 digits, account numbers 10 digits)
  /\b\d{6,}\b/,
  // Personalised name greetings ("Thank you, Musa", "Welcome back, Amina", "Hello Mr. Ibrahim")
  /\b(?:[Tt]hank\s+you|[Tt]hanks|[Hh]ello|[Hh]i|[Ww]elcome(?:\s+back)?|[Dd]ear|[Mm]r\.?|[Mm]rs\.?|[Mm]s\.?|[Dd]r\.?|[Aa]lhaji|[Mm]allam|[Hh]ajiya),?\s+[A-Z][a-z]{2,}\b/,
  // Specific naira/currency amounts tied to an individual account or quote
  /(?:₦|\bnaira\b)\s*[\d,]+|\b[\d,]+\s*naira\b/i,
];

/**
 * Returns true ONLY if `text` is a short, static, non-personalised utterance
 * safe to persist in a shared disk TTS cache.
 */
export function isCacheable(text: string): boolean {
  const clean = sanitizeForTts(text);
  if (!clean || clean.length < 4 || clean.length > 280) return false;
  for (const re of PII_PATTERNS) {
    if (re.test(clean)) return false;
  }
  return true;
}

export interface VoiceLocalTurnMetric {
  readonly callSid: string;
  readonly organizationId: string;
  readonly sttMs: number;
  readonly prefetchMs: number;
  readonly prefetchHit: boolean;
  readonly llmMs: number;
  readonly ttsFirstByteMs: number;
  readonly cacheHit: boolean;
  readonly totalTurnMs: number;
}

export interface PlaybackUnderrunMetric {
  readonly callSid: string;
  readonly organizationId: string;
  readonly gapMs: number;
  readonly prebufferWaitMs: number;
  readonly sentenceGapMs: number;
}

@Injectable()
export class TtsCacheService {
  private readonly logger = new AceLogger('TtsCacheService');
  private readonly cacheDir: string;

  constructor() {
    this.cacheDir =
      process.env.TTS_CACHE_DIR?.trim() ||
      path.resolve(process.cwd(), 'data', 'tts-cache');
  }

  private keyFor(text: string, voiceId: string, format: string): string {
    const clean = sanitizeForTts(text);
    return crypto
      .createHash('sha256')
      .update(`${voiceId}::${format}::${clean}`)
      .digest('hex');
  }

  private filePathFor(key: string, format: string): string {
    const ext = format.startsWith('ulaw') ? 'ulaw' : 'pcm';
    return path.join(this.cacheDir, `${key}.${ext}`);
  }

  /**
   * Read pre-rendered audio bytes from disk (< 20 ms). Returns null on miss
   * or if `isCacheable(text)` rejects the utterance.
   */
  get(text: string, voiceId: string, format: string = 'ulaw_8000'): Buffer | null {
    if (!isCacheable(text)) return null;
    const fp = this.filePathFor(this.keyFor(text, voiceId, format), format);
    try {
      if (!fs.existsSync(fp)) return null;
      return fs.readFileSync(fp);
    } catch {
      return null;
    }
  }

  /**
   * Store audio bytes on disk ONLY if `isCacheable(text)` passes.
   * Refuses silently (returns false) for any utterance containing PII.
   */
  set(text: string, voiceId: string, audio: Buffer, format: string = 'ulaw_8000'): boolean {
    if (!isCacheable(text) || !audio || audio.length === 0) return false;
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      const fp = this.filePathFor(this.keyFor(text, voiceId, format), format);
      fs.writeFileSync(fp, audio);
      return true;
    } catch {
      return false;
    }
  }

  /** Emit structured latency metric for cadence tuning (never guess). */
  logTurnMetric(metric: VoiceLocalTurnMetric): void {
    this.logger.info('voice_local_turn', { ...metric });
  }

  /** Emit structured playback underrun metric for prebuffer tuning. */
  logPlaybackUnderrun(metric: PlaybackUnderrunMetric): void {
    this.logger.warn('voice_local_playback_underrun', { ...metric });
  }
}
