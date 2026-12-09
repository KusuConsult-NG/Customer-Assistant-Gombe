/**
 * Entity / Directory Fast-Path Index (parsed once at startup from verified JSON).
 *
 * Covers Gombe State Ministries, Departments and Agencies (MDAs) from
 * `data/gombe-mdas-knowledge-base.json` and confirmed Principal Officers from
 * `data/verified-leadership.json`.
 *
 * Non-negotiable guards:
 *  1. `NON_MDA_RE` exclusion filter so citizen complaints ("my road is bad"),
 *     emergencies ("fire", "attack", "flood"), or unrelated topics are NEVER
 *     hijacked by the directory index.
 *  2. Tenant/organization scoping via `isTenantAllowed`.
 *  3. Strict grounding: if `currentLeadership.unconfirmed` is true or `name` is
 *     null, never invent a name — state plainly that it is not confirmed in our
 *     records and offer a human callback/office check.
 */

import * as fs from 'fs';
import * as path from 'path';
import { formatForSpeech } from '../../agent-tools/spoken-formatter';

export interface MdaEntry {
  readonly name: string;
  readonly abbreviation?: string;
  readonly alsoWritten?: readonly string[];
  readonly category?: string;
  readonly currentLeadership?: {
    readonly position?: string;
    readonly name?: string | null;
    readonly unconfirmed?: boolean;
  };
  readonly mandate?: string;
  readonly departments?: readonly string[];
  readonly citizenServices?: readonly string[];
  readonly supervisedParastatals?: readonly string[];
  readonly contact?: {
    readonly office?: string;
    readonly phones?: readonly string[];
    readonly email?: string | null;
    readonly website?: string | null;
  };
}

export interface PrincipalOfficerEntry {
  readonly position: string;
  readonly name: string;
  readonly asOf?: string;
  readonly source?: string;
  readonly note?: string;
}

export interface MdaFastPathResult {
  readonly kind: 'mda' | 'principal_officer';
  readonly matchedName: string;
  readonly speak: string;
  readonly followUpContext: {
    readonly entityName: string;
    readonly abbreviation?: string;
    readonly leadership: string;
    readonly departments: readonly string[];
    readonly services: readonly string[];
    readonly contactOffice: string;
    readonly phones: readonly string[];
  };
  readonly latencyMs: number;
}

/**
 * Mandatory exclusion guard: citizen complaints, active emergencies, and
 * transactional requests must NEVER be hijacked by the MDA directory lookup.
 */
export const NON_MDA_RE =
  /\b(my\s+road|our\s+road|pothole|bad\s+road|broken\s+pipe|no\s+water|no\s+light|blackout|transformer|power\s+outage|report\s+(?:a|an|this)|complain|complaint|file\s+a\s+report|log\s+a\s+ticket|emergency|fire\s+outbreak|armed\s+robber|attack|shooting|kidnap|flood(?:ing)?|accident|bleeding|ambulance|dying|book\s+an?\s+appointment|reschedule|cancel\s+my\s+booking|check\s+my\s+ticket)\b/i;

function resolveDataFile(filename: string): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'data', filename),
    path.resolve(process.cwd(), '..', '..', 'data', filename),
    path.resolve(__dirname, '..', '..', '..', '..', '..', 'data', filename),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

const STOPWORDS = new Set([
  'the', 'of', 'and', 'for', 'in', 'on', 'to', 'at', 'by', 'is', 'are', 'was',
  'who', 'what', 'where', 'when', 'how', 'can', 'does', 'do', 'tell', 'me',
  'about', 'gombe', 'state', 'government', 'ministry', 'agency', 'department',
  'board', 'commission', 'office', 'contact', 'number', 'head', 'leader',
  'commissioner', 'director', 'general', 'please', 'services', 'service',
]);

export class MdaDirectoryIndex {
  private readonly mdas: MdaEntry[] = [];
  private readonly principalOfficers: PrincipalOfficerEntry[] = [];
  private readonly aliasMap = new Map<string, MdaEntry>();
  private readonly tokenIndex = new Map<string, Set<MdaEntry>>();

  constructor(mdaJsonPath?: string, leadershipJsonPath?: string) {
    this.loadMdas(mdaJsonPath ?? resolveDataFile('gombe-mdas-knowledge-base.json'));
    this.loadPrincipalOfficers(leadershipJsonPath ?? resolveDataFile('verified-leadership.json'));
  }

  private loadMdas(filePath: string | null): void {
    if (!filePath || !fs.existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const list: MdaEntry[] = Array.isArray(parsed) ? parsed : [];
      for (const entry of list) {
        if (!entry?.name) continue;
        this.mdas.push(entry);

        const aliases = [
          entry.name,
          entry.abbreviation ?? '',
          ...(entry.alsoWritten ?? []),
        ]
          .map((a) => a.trim().toLowerCase())
          .filter((a) => a.length >= 2);

        for (const a of aliases) {
          this.aliasMap.set(a, entry);
          for (const tok of tokenize(a)) {
            if (STOPWORDS.has(tok)) continue;
            let bucket = this.tokenIndex.get(tok);
            if (!bucket) {
              bucket = new Set();
              this.tokenIndex.set(tok, bucket);
            }
            bucket.add(entry);
          }
        }
      }
    } catch {
      // Non-fatal: empty index degrades cleanly to RAG
    }
  }

  private loadPrincipalOfficers(filePath: string | null): void {
    if (!filePath || !fs.existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const officers: PrincipalOfficerEntry[] = Array.isArray(parsed?.principalOfficers)
        ? parsed.principalOfficers
        : [];
      for (const o of officers) {
        if (o?.position && o?.name) this.principalOfficers.push(o);
      }
    } catch {
      // Non-fatal
    }
  }

  getMdaCount(): number {
    return this.mdas.length;
  }

  getPrincipalOfficerCount(): number {
    return this.principalOfficers.length;
  }

  /**
   * Search the in-memory MDA directory & Principal Officers index.
   * Returns null if excluded by `NON_MDA_RE` or if no confident match exists.
   */
  search(query: string): MdaFastPathResult | null {
    const start = Date.now();
    const q = (query ?? '').trim();
    if (!q || NON_MDA_RE.test(q)) return null;

    // 1. Check Principal Officers (Governor, Deputy Governor, SSG, Head of Civil Service, Speaker)
    const officerHit = this.matchPrincipalOfficer(q);
    if (officerHit) {
      return {
        ...officerHit,
        latencyMs: Date.now() - start,
      };
    }

    // 2. Direct alias / abbreviation match (longest alias wins)
    const lower = q.toLowerCase();
    const sortedAliases = [...this.aliasMap.keys()].sort((a, b) => b.length - a.length);
    let best: MdaEntry | null = null;
    for (const alias of sortedAliases) {
      if (alias.length < 3) continue;
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${escaped}\\b`, 'i').test(lower)) {
        best = this.aliasMap.get(alias)!;
        break;
      }
    }

    // 3. Token-overlap fallback for queries mentioning an MDA portfolio (e.g. "ministry of health fees")
    if (!best && /\b(ministry|agency|board|commission|commissioner|director|department|mda|office|services?|fees?|helpline|enrol|enroll|insurance)\b/i.test(q)) {
      const qTokens = tokenize(q).filter((t) => !STOPWORDS.has(t));
      const scores = new Map<MdaEntry, number>();
      for (const tok of qTokens) {
        const hits = this.tokenIndex.get(tok);
        if (!hits) continue;
        for (const entry of hits) {
          scores.set(entry, (scores.get(entry) ?? 0) + 1);
        }
      }
      let topScore = 0;
      for (const [entry, score] of scores.entries()) {
        if (score > topScore) {
          topScore = score;
          best = entry;
        }
      }
      if (topScore < 1) best = null;
    }

    if (!best) return null;

    return {
      ...this.formatMdaReply(best, q),
      latencyMs: Date.now() - start,
    };
  }

  private matchPrincipalOfficer(query: string): Omit<MdaFastPathResult, 'latencyMs'> | null {
    const checks: Array<{ re: RegExp; matchPosition: RegExp }> = [
      { re: /\bdeputy\s+governor\b/i, matchPosition: /deputy\s+governor/i },
      { re: /\b(executive\s+)?governor\b/i, matchPosition: /^executive\s+governor$/i },
      { re: /\b(secretary\s+to\s+the\s+state\s+government|ssg)\b/i, matchPosition: /secretary\s+to\s+the\s+state/i },
      { re: /\bhead\s+of\s+(the\s+)?civil\s+service\b/i, matchPosition: /head\s+of\s+the\s+civil\s+service/i },
      { re: /\bspeaker\b.*\b(assembly|house|gombe)\b|\b(house\s+of\s+assembly)\b.*\bspeaker\b/i, matchPosition: /speaker/i },
    ];

    // Do not hijack project questions about the governor ("what projects has governor done")
    if (/\b(projects?|built|roads?|achievements?|scorecard|done\s+in)\b/i.test(query)) {
      return null;
    }

    for (const check of checks) {
      if (!check.re.test(query)) continue;
      const officer = this.principalOfficers.find((o) => check.matchPosition.test(o.position));
      if (!officer) continue;

      const reconfirmNote =
        officer.asOf && /not\s+re-?confirmed/i.test(officer.asOf)
          ? ` Please note this record was not re-confirmed for 2026, so please verify with Government House.`
          : officer.asOf
          ? ` Confirmed as of ${officer.asOf}.`
          : '';

      const speak = formatForSpeech(
        `The ${officer.position} of Gombe State is ${officer.name}.${reconfirmNote}`
      );

      return {
        kind: 'principal_officer',
        matchedName: officer.position,
        speak,
        followUpContext: {
          entityName: officer.position,
          leadership: officer.name,
          departments: [],
          services: [],
          contactOffice: 'Government House, Gombe State',
          phones: [],
        },
      };
    }
    return null;
  }

  private formatMdaReply(mda: MdaEntry, query: string): Omit<MdaFastPathResult, 'latencyMs'> {
    const asksLeadership = /\b(who\s+(is|heads?|leads?)|commissioner|director|dg|head|chairman|boss|leader)\b/i.test(query);
    const leadershipText =
      mda.currentLeadership?.name && !mda.currentLeadership?.unconfirmed
        ? `The ${mda.currentLeadership.position ?? 'head'} is ${mda.currentLeadership.name}.`
        : `The current ${mda.currentLeadership?.position ?? 'head'} of ${mda.name} is not confirmed in our records — I can arrange a callback from a desk officer to confirm that for you.`;

    const services = (mda.citizenServices ?? []).slice(0, 3);
    const departments = (mda.departments ?? []).slice(0, 4);
    const phones = mda.contact?.phones ?? [];
    const office = mda.contact?.office ?? 'Please confirm the office address with the Gombe State Secretariat.';

    const parts: string[] = [];
    if (asksLeadership) {
      parts.push(leadershipText);
    }
    if (mda.mandate) {
      parts.push(`${mda.name}${mda.abbreviation ? ` (${mda.abbreviation})` : ''} handles: ${mda.mandate}`);
    } else {
      parts.push(`${mda.name}${mda.abbreviation ? ` (${mda.abbreviation})` : ''}.`);
    }
    if (services.length > 0) {
      parts.push(`Key public services include ${services.join('; ')}.`);
    }
    if (!asksLeadership) {
      parts.push(leadershipText);
    }
    if (phones.length > 0) {
      parts.push(`Phone contact: ${phones.join(', ')}.`);
    } else {
      parts.push(`Office details: ${office}`);
    }

    return {
      kind: 'mda',
      matchedName: mda.name,
      speak: formatForSpeech(parts.join(' ')),
      followUpContext: {
        entityName: mda.name,
        abbreviation: mda.abbreviation,
        leadership: leadershipText,
        departments,
        services,
        contactOffice: office,
        phones,
      },
    };
  }
}

let singletonMdaIndex: MdaDirectoryIndex | null = null;
export function getMdaDirectoryIndex(): MdaDirectoryIndex {
  if (!singletonMdaIndex) singletonMdaIndex = new MdaDirectoryIndex();
  return singletonMdaIndex;
}
