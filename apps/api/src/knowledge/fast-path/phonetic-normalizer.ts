/**
 * Phonetic / Phone-ASR Normalization Layer (8kHz PSTN Telephony).
 *
 * Normalizes recurring phone-line speech-to-text mishearings BEFORE fast-path
 * or vector RAG search runs, without hallucinating unconfirmed place names.
 *
 * Also exports a short, measured Deepgram keyterm list: over-boosting inserts
 * local place names into ordinary speech, so keep this list tight (<= 20 terms)
 * and backed by real call evidence.
 */

export interface PhoneticRule {
  readonly pattern: RegExp;
  readonly replacement: string;
  readonly note: string;
}

/**
 * Recurring phone-line ASR mishearings observed on Nigerian 8kHz telephony.
 * Applied strictly before search (never mutating raw caller transcripts stored
 * for audit).
 */
export const PHONETIC_ASR_RULES: readonly PhoneticRule[] = [
  // Common infrastructure / domain mishearings on 8kHz phone audio
  { pattern: /\broot\s+projects?\b/gi, replacement: 'road project', note: '"root project" -> "road project"' },
  { pattern: /\braw\s+projects?\b/gi, replacement: 'road project', note: '"raw project" -> "road project"' },
  { pattern: /\bwater\s+skin\b/gi, replacement: 'water scheme', note: '"water skin" -> "water scheme"' },
  { pattern: /\bbore\s+whole\b/gi, replacement: 'borehole', note: '"bore whole" -> "borehole"' },
  { pattern: /\bprimary\s+held\b/gi, replacement: 'primary health', note: '"primary held" -> "primary health"' },

  // Gombe MDA & agency acronyms frequently split or mangled by ASR
  { pattern: /\bgo\s+health\b/gi, replacement: 'GOHEALTH', note: 'Go Health -> GOHEALTH' },
  { pattern: /\bgo\s+held\b/gi, replacement: 'GOHEALTH', note: 'Go Held -> GOHEALTH' },
  { pattern: /\bg\s*s\s*i\s*r\s*s\b/gi, replacement: 'GSIRS', note: 'G S I R S -> GSIRS' },
  { pattern: /\bg\s*s\s*e\s*m\s*a\b/gi, replacement: 'GSEMA', note: 'G S E M A -> GSEMA' },
  { pattern: /\bg\s*o\s*s\s*i\s*e\s*c\b/gi, replacement: 'GOSIEC', note: 'G O S I E C -> GOSIEC' },
  { pattern: /\bg\s*s\s*p\s*h\s*c\s*b\b/gi, replacement: 'GSPHCB', note: 'G S P H C B -> GSPHCB' },
  { pattern: /\bg\s*i\s*c\s*t\s*d\s*a\b/gi, replacement: 'GICTDA', note: 'G I C T D A -> GICTDA' },
  { pattern: /\bg\s*s\s*u\s*b\s*e\s*b\b/gi, replacement: 'GSUBEB', note: 'G S U B E B -> GSUBEB' },
  { pattern: /\bg\s*o\s*s\s*u\s*p\s*d\s*a\b/gi, replacement: 'GOSUPDA', note: 'G O S U P D A -> GOSUPDA' },
  { pattern: /\bg\s*o\s*g\s*i\s*s\b/gi, replacement: 'GOGIS', note: 'G O G I S -> GOGIS' },
  { pattern: /\bg\s*e\s*p\s*s\s*a\b/gi, replacement: 'GEPSA', note: 'G E P S A -> GEPSA' },
  { pattern: /\bf\s*m\s*c\s+kumo\b/gi, replacement: 'FMC Kumo', note: 'F M C Kumo -> FMC Kumo' },

  // Gombe State LGA & major town ASR normalizations
  { pattern: /\bgombe\s+st\.?\b/gi, replacement: 'Gombe State', note: 'Gombe St. -> Gombe State' },
  { pattern: /\bcall\s+tungo\b/gi, replacement: 'Kaltungo', note: 'Call Tungo -> Kaltungo' },
  { pattern: /\bcaltungo\b/gi, replacement: 'Kaltungo', note: 'Caltungo -> Kaltungo' },
  { pattern: /\bbill\s+early\b/gi, replacement: 'Billiri', note: 'Bill Early -> Billiri' },
  { pattern: /\bbiliri\b/gi, replacement: 'Billiri', note: 'Biliri -> Billiri' },
  { pattern: /\byam\s+alto\b/gi, replacement: 'Yamaltu/Deba', note: 'Yam Alto -> Yamaltu/Deba' },
  { pattern: /\byamaltu\s+deba\b/gi, replacement: 'Yamaltu/Deba', note: 'Yamaltu Deba -> Yamaltu/Deba' },
  { pattern: /\bfun\s+okay\b/gi, replacement: 'Funakaye', note: 'Fun Okay -> Funakaye' },
  { pattern: /\bfunakayi\b/gi, replacement: 'Funakaye', note: 'Funakayi -> Funakaye' },
  { pattern: /\bshown\s+gum\b/gi, replacement: 'Shongom', note: 'Shown Gum -> Shongom' },
  { pattern: /\bshongon\b/gi, replacement: 'Shongom', note: 'Shongon -> Shongom' },
  { pattern: /\bna\s+fada\b/gi, replacement: 'Nafada', note: 'Na Fada -> Nafada' },
  { pattern: /\bduku\b/gi, replacement: 'Dukku', note: 'Duku -> Dukku' },
  { pattern: /\bkwame\b/gi, replacement: 'Kwami', note: 'Kwame -> Kwami' },
  { pattern: /\bdaddy\s+kowa\b/gi, replacement: 'Dadin Kowa', note: 'Daddy Kowa -> Dadin Kowa' },
  { pattern: /\bdadin\s+ko\s*wa\b/gi, replacement: 'Dadin Kowa', note: 'Dadin Ko wa -> Dadin Kowa' },
  { pattern: /\bbajoger\b/gi, replacement: 'Bajoga', note: 'Bajoger -> Bajoga' },
  { pattern: /\bpant\s+army\b/gi, replacement: 'Pantami', note: 'Pant Army -> Pantami' },
  { pattern: /\bmalam\s+sidi\b/gi, replacement: 'Mallam Sidi', note: 'Malam Sidi -> Mallam Sidi' },
];

/**
 * Normalize recurring phone-line ASR mishearings before search.
 * Returns both the normalized query and the list of rules that fired
 * (for telemetry and regression replay debugging).
 */
export function normalizePhoneAsr(raw: string): { normalized: string; applied: string[] } {
  let text = (raw ?? '').trim();
  if (!text) return { normalized: '', applied: [] };

  const applied: string[] = [];
  for (const rule of PHONETIC_ASR_RULES) {
    const next = text.replace(rule.pattern, rule.replacement);
    if (next !== text) {
      applied.push(rule.note);
      text = next;
    }
  }
  return { normalized: text.replace(/\s+/g, ' ').trim(), applied };
}

/**
 * Short, measured STT keyterm/keyword boost list for Deepgram.
 * Kept deliberately <= 15 high-signal Gombe acronyms and proper nouns so STT
 * does NOT hallucinate local place names into ordinary English speech.
 */
export const DEEPGRAM_KEYTERMS: readonly string[] = [
  'Gombe',
  'GOHEALTH',
  'GSIRS',
  'GSEMA',
  'GSPHCB',
  'GOSUPDA',
  'Akko',
  'Balanga',
  'Billiri',
  'Dukku',
  'Funakaye',
  'Kaltungo',
  'Kwami',
  'Nafada',
  'Shongom',
  'Yamaltu',
];
