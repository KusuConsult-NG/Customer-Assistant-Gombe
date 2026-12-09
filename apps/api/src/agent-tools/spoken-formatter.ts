/**
 * Spoken-Ready, Follow-Up-Complete Tool Payload Formatter.
 *
 * Formats tool outputs for speech (8kHz phone audio / ElevenLabs TTS), not screens:
 *  1. Strips markdown headings, bullets, bold/italics, links, code blocks, and
 *     punctuation that TTS engines read aloud (*, #, _, |, ~, ^, backticks, URLs).
 *  2. Expands common Nigerian/government abbreviations and post-nominal honours
 *     so TTS pronounces them naturally (e.g., "Rt. Hon." -> "Right Honourable",
 *     "Gov." -> "Governor", "₦12,000" -> "12,000 naira", "mni" -> "M N I").
 *  3. Bundles key follow-up fields (status %, implementing agency, cost/bundle
 *     note, contact, location) into structured payloads so follow-up questions
 *     answer directly from conversation context with zero extra searches.
 */

import { speakableHonours } from './spoken-names';

/**
 * Strip markdown and TTS-hostile punctuation that speech synthesizers read aloud.
 */
export function sanitizeForTts(text: string): string {
  if (!text) return '';
  return text
    // Strip markdown links [label](url) -> label
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Strip bare URLs so TTS never reads "https colon slash slash..."
    .replace(/https?:\/\/[^\s)]+/gi, '')
    // Strip code blocks and inline code backticks
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    // Strip markdown headings & horizontal rules
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[-*_]{3,}\s*$/gm, '')
    // Convert bullet lists into natural sentence pauses
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    // Strip bold/italic emphasis markers
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/\*(.+?)\*/g, '$1')
    // Strip stray TTS-hostile characters (*, #, _, |, ~, ^, <, >)
    .replace(/[*#_|~^<>]/g, ' ')
    // Collapse whitespace and stray punctuation
    .replace(/\s+([.,;:?!])/g, '$1')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ', ')
    .replace(/\.\s*\./g, '.')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const ABBREVIATION_EXPANSIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bRt\.\s*Hon\.?/g, 'Right Honourable'],
  [/\bHon\./g, 'Honourable'],
  [/\bGov\./g, 'Governor'],
  [/\bProf\./g, 'Professor'],
  [/\bDr\./g, 'Doctor'],
  [/\bEngr\./g, 'Engineer'],
  [/\bBarr\./g, 'Barrister'],
  [/\bAlh\./g, 'Alhaji'],
  [/\bH\.E\./g, 'His Excellency'],
  [/\bLGAs\b/g, 'Local Government Areas'],
  [/\bLGA\b/g, 'Local Government Area'],
  [/\bLCDAs\b/g, 'Local Council Development Areas'],
  [/\bLCDA\b/g, 'Local Council Development Area'],
  [/\bMDAs\b/g, 'Ministries, Departments and Agencies'],
  [/\bMDA\b/g, 'Ministry, Department or Agency'],
  [/\bPHCs\b/g, 'Primary Healthcare Centres'],
  [/\bPHC\b/g, 'Primary Healthcare Centre'],
  [/\bMW\b/g, 'megawatt'],
  [/\bkm\b/g, 'kilometres'],
  // Currency: ₦12,000 -> 12,000 naira
  [/₦\s*([\d,.]+(?:\s*(?:million|billion|thousand))?)/gi, '$1 naira'],
  // Percentages: 50% -> 50 percent
  [/(\d+(?:\.\d+)?)\s*%/g, '$1 percent'],
  // Ampersand
  [/\s&\s/g, ' and '],
];

/**
 * Full spoken-ready formatter: strips markdown & TTS-hostile punctuation,
 * expands abbreviations and Nigerian honours, and returns clean prose.
 */
export function formatForSpeech(text: string): string {
  if (!text) return '';
  let out = sanitizeForTts(text);
  for (const [re, replacement] of ABBREVIATION_EXPANSIONS) {
    out = out.replace(re, replacement);
  }
  out = speakableHonours(out);
  return out.replace(/\s{2,}/g, ' ').trim();
}

export interface FollowUpCompleteFields {
  readonly status?: string | null;
  readonly statusPct?: number | null;
  readonly implementingAgency?: string | null;
  readonly costOrBundleNote?: string | null;
  readonly contact?: string | null;
  readonly location?: string | null;
  readonly verifiedAsOf?: string | null;
}

/**
 * Build a follow-up-complete spoken summary that includes status, agency,
 * cost/bundle note, location, and contact in the first response so follow-up
 * questions answer from conversation context with zero extra searches.
 */
export function appendFollowUpFields(baseSentence: string, fields: FollowUpCompleteFields): string {
  const parts: string[] = [formatForSpeech(baseSentence)];
  if (fields.location) {
    parts.push(`Location: ${formatForSpeech(fields.location)}.`);
  }
  if (fields.status || fields.statusPct !== undefined && fields.statusPct !== null) {
    const pct = fields.statusPct !== undefined && fields.statusPct !== null ? ` (${fields.statusPct} percent complete)` : '';
    parts.push(`Status: ${formatForSpeech(fields.status ?? 'recorded')}${pct}.`);
  }
  if (fields.implementingAgency) {
    parts.push(`Handled by ${formatForSpeech(fields.implementingAgency)}.`);
  }
  if (fields.costOrBundleNote) {
    parts.push(`${formatForSpeech(fields.costOrBundleNote)}.`);
  }
  if (fields.contact) {
    parts.push(`Contact: ${formatForSpeech(fields.contact)}.`);
  }
  return parts.join(' ').replace(/\.\./g, '.').replace(/\s{2,}/g, ' ').trim();
}
