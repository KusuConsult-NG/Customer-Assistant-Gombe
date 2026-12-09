/**
 * Catalog / Records Fast-Path Index (parsed once at startup from verified files).
 *
 * Indexes ONLY verified Gombe State project/delivery records from
 * `data/gombe-projects.json` (when present) and the confirmed items in
 * `data/mda-knowledge/Governor-Inuwa-Yahaya-Projects-and-Achievements.md`.
 *
 * Capabilities:
 *  - Filterable by location (via GombeLocationResolver), category/sector, year,
 *    and status.
 *  - Returns a crisp top-3 + total count, or a 15-second guided highlight for
 *    broad questions ("what projects is the government doing?").
 *  - Mandatory `NON_PROJECT_RE` exclusion guard so citizen complaints
 *    ("my road is bad", "our borehole is broken") and emergencies are NEVER
 *    hijacked by the project catalog.
 *  - Honest grounding: if no confirmed project matches an LGA/sector, states
 *    plainly that the full projects scorecard is not confirmed in our records
 *    and offers a callback/referral to the Ministry of Budget and Economic Planning.
 */

import * as fs from 'fs';
import * as path from 'path';
import { getGombeLocationResolver } from './gombe-locations';
import { appendFollowUpFields, formatForSpeech } from '../../agent-tools/spoken-formatter';

export interface ProjectRecord {
  readonly id: string;
  readonly title: string;
  readonly category: 'roads' | 'water' | 'health' | 'education' | 'energy' | 'agriculture' | 'housing' | 'general';
  readonly lga: string | null;
  readonly locationDetail: string;
  readonly year: number | null;
  readonly status: 'completed' | 'ongoing' | 'planned' | 'commissioned';
  readonly statusPct: number | null;
  readonly implementingAgency: string;
  readonly costOrBundleNote: string | null;
  readonly contact: string;
  readonly summary: string;
}

export interface ProjectSearchFilter {
  readonly lga?: string | null;
  readonly category?: ProjectRecord['category'] | null;
  readonly year?: number | null;
  readonly status?: ProjectRecord['status'] | null;
}

export interface ProjectFastPathResult {
  readonly matchedCount: number;
  readonly totalVerifiedCount: number;
  readonly topRecords: readonly ProjectRecord[];
  readonly filter: ProjectSearchFilter;
  readonly speak: string;
  readonly latencyMs: number;
}

/**
 * Mandatory exclusion guard: citizen complaints, fault reports, and active
 * emergencies must NEVER be hijacked by the projects catalog.
 */
export const NON_PROJECT_RE =
  /\b(my\s+road|our\s+road|is\s+bad|pothole|broken\s+borehole|broken\s+pipe|no\s+water|no\s+light|blackout|report\s+(?:a|an|this)|complain|complaint|log\s+a\s+ticket|emergency|fire\s+outbreak|attack|shooting|kidnap|flood(?:ing)?|accident|bleeding|ambulance|hospital\s+refused|book\s+an?\s+appointment)\b/i;

/** Must indicate the caller is asking about projects, infrastructure delivery, or achievements. */
const PROJECT_INTENT_RE =
  /\b(projects?|achievements?|scorecard|what\s+has\s+the\s+government\s+done|what\s+is\s+being\s+built|infrastructure|hydropower|dadin\s+kowa\s+dam|water\s+scheme|federal\s+medical\s+centre|fmc\s+kumo|kumo\s+general\s+hospital|road\s+projects?|capital\s+projects?)\b/i;

function resolveDataFile(...segments: string[]): string | null {
  const candidates = [
    path.resolve(process.cwd(), 'data', ...segments),
    path.resolve(process.cwd(), '..', '..', 'data', ...segments),
    path.resolve(__dirname, '..', '..', '..', '..', '..', 'data', ...segments),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export class ProjectCatalogIndex {
  private readonly records: ProjectRecord[] = [];

  constructor(projectsJsonPath?: string, achievementsMdPath?: string) {
    this.loadVerifiedJson(projectsJsonPath ?? resolveDataFile('gombe-projects.json'));
    this.loadVerifiedAchievementsMarkdown(
      achievementsMdPath ?? resolveDataFile('mda-knowledge', 'Governor-Inuwa-Yahaya-Projects-and-Achievements.md'),
    );
  }

  private loadVerifiedJson(filePath: string | null): void {
    if (!filePath || !fs.existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const list: ProjectRecord[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.projects) ? parsed.projects : [];
      for (const r of list) {
        if (r?.id && r?.title) this.records.push(r);
      }
    } catch {
      // Non-fatal
    }
  }

  /**
   * Parse the explicitly confirmed delivery items from
   * `data/mda-knowledge/Governor-Inuwa-Yahaya-Projects-and-Achievements.md`.
   * Never adds unconfirmed or speculative projects.
   */
  private loadVerifiedAchievementsMarkdown(filePath: string | null): void {
    if (!filePath || !fs.existsSync(filePath)) return;
    try {
      const md = fs.readFileSync(filePath, 'utf8');
      if (/40\s*MW\s+hydropower\s+project/i.test(md) && !this.records.some((r) => r.id === 'gombe-dadin-kowa-hydropower')) {
        this.records.push({
          id: 'gombe-dadin-kowa-hydropower',
          title: 'Dadin Kowa Dam 40 MW Hydropower Project',
          category: 'energy',
          lga: 'Yamaltu/Deba',
          locationDetail: 'Dadin Kowa Dam, Yamaltu/Deba LGA',
          year: null,
          status: 'commissioned',
          statusPct: 100,
          implementingAgency: 'Gombe State Government and Federal Power Partners',
          costOrBundleNote: 'Reported as commissioned with 40 MW generation capacity',
          contact: 'Ministry of Budget and Economic Planning, Gombe State Secretariat',
          summary: 'A 40 MW hydropower project at the Dadin Kowa Dam has been reported as commissioned.',
        });
      }
      if (/regional\s+water\s+scheme/i.test(md) && !this.records.some((r) => r.id === 'gombe-regional-water-scheme')) {
        this.records.push({
          id: 'gombe-regional-water-scheme',
          title: 'Gombe Regional Water Scheme Revival',
          category: 'water',
          lga: 'Gombe',
          locationDetail: 'Gombe Metropolis',
          year: null,
          status: 'completed',
          statusPct: 100,
          implementingAgency: 'Gombe State Water Corporation and Ministry of Water Resources',
          costOrBundleNote: 'Revived to deliver about 50 million litres of water per day to Gombe metropolis',
          contact: 'Ministry of Water Resources, Gombe State Secretariat',
          summary: 'The Gombe regional water scheme was revived to deliver about 50 million litres a day to Gombe metropolis.',
        });
      }
      if (/Kumo\s+General\s+Hospital/i.test(md) && !this.records.some((r) => r.id === 'gombe-fmc-kumo')) {
        this.records.push({
          id: 'gombe-fmc-kumo',
          title: 'Kumo General Hospital Converted to Federal Medical Centre (FMC) Kumo',
          category: 'health',
          lga: 'Akko',
          locationDetail: 'Kumo, Akko LGA',
          year: 2025,
          status: 'completed',
          statusPct: 100,
          implementingAgency: 'Gombe State Ministry of Health and Federal Ministry of Health',
          costOrBundleNote: 'Taken over by the Federal Government in March 2025 and converted into a Federal Medical Centre',
          contact: 'Ministry of Health, Gombe State Secretariat',
          summary: 'In March 2025, the Federal Government took over the newly built Kumo General Hospital and converted it into a Federal Medical Centre.',
        });
      }
    } catch {
      // Non-fatal
    }
  }

  getRecordCount(): number {
    return this.records.length;
  }

  extractFilter(query: string): ProjectSearchFilter {
    const loc = getGombeLocationResolver().resolve(query);
    const lga = loc.lga?.name ?? null;

    let category: ProjectRecord['category'] | null = null;
    if (/\b(road|bridge|highway|bypass|transport)\b/i.test(query)) category = 'roads';
    else if (/\b(water|borehole|dam\s+water|sanitation)\b/i.test(query)) category = 'water';
    else if (/\b(hospital|health|clinic|medical|fmc)\b/i.test(query)) category = 'health';
    else if (/\b(school|education|university|polytechnic)\b/i.test(query)) category = 'education';
    else if (/\b(power|hydropower|solar|energy|electricity|dam)\b/i.test(query)) category = 'energy';
    else if (/\b(agric|farm|fertilizer|irrigation)\b/i.test(query)) category = 'agriculture';
    else if (/\b(housing|estate)\b/i.test(query)) category = 'housing';

    const yearMatch = /\b(201[9]|202[0-9]|203[0-1])\b/.exec(query);
    const year = yearMatch ? Number(yearMatch[1]) : null;

    let status: ProjectRecord['status'] | null = null;
    if (/\bcommissioned\b/i.test(query)) status = 'commissioned';
    else if (/\bcompleted\b/i.test(query)) status = 'completed';
    else if (/\bongoing\b/i.test(query)) status = 'ongoing';
    else if (/\bplanned\b/i.test(query)) status = 'planned';

    return { lga, category, year, status };
  }

  /**
   * Search the verified project catalog.
   * Returns null if excluded by `NON_PROJECT_RE` or if the query is not about projects.
   */
  search(query: string): ProjectFastPathResult | null {
    const start = Date.now();
    const q = (query ?? '').trim();
    if (!q || NON_PROJECT_RE.test(q) || !PROJECT_INTENT_RE.test(q)) {
      return null;
    }

    const filter = this.extractFilter(q);
    let matches = [...this.records];

    if (filter.lga) {
      matches = matches.filter((r) => r.lga?.toLowerCase() === filter.lga!.toLowerCase());
    }
    if (filter.category) {
      matches = matches.filter((r) => r.category === filter.category);
    }
    if (filter.year) {
      matches = matches.filter((r) => r.year === filter.year);
    }
    if (filter.status) {
      matches = matches.filter((r) => r.status === filter.status);
    }

    const topRecords = matches.slice(0, 3);
    const isBroad = !filter.lga && !filter.category && !filter.year && !filter.status;

    if (topRecords.length === 0) {
      const scopeDesc = [
        filter.category ? `${filter.category} projects` : 'projects',
        filter.lga ? `in ${filter.lga} Local Government Area` : 'in Gombe State',
        filter.year ? `for ${filter.year}` : '',
      ]
        .filter(Boolean)
        .join(' ');
      const speak = formatForSpeech(
        `We do not have a confirmed list of ${scopeDesc} in our records right now. Would you like me to arrange a callback from a desk officer at the Ministry of Budget and Economic Planning to get you the exact details?`
      );
      return {
        matchedCount: 0,
        totalVerifiedCount: this.records.length,
        topRecords: [],
        filter,
        speak,
        latencyMs: Date.now() - start,
      };
    }

    // 15-second guided highlight for broad questions, or crisp top-3 + total count
    const itemsText = topRecords
      .map((r) =>
        appendFollowUpFields(r.summary, {
          location: r.locationDetail,
          status: r.status,
          statusPct: r.statusPct,
          implementingAgency: r.implementingAgency,
          costOrBundleNote: r.costOrBundleNote,
          contact: r.contact,
        }),
      )
      .join(' ');

    const lead = isBroad
      ? `We have ${matches.length} confirmed project records on file rather than a full state scorecard. Here are the confirmed highlights: `
      : matches.length === 1
      ? `I found 1 confirmed project record matching your enquiry. `
      : `I found ${matches.length} confirmed project records. Here are the top ${topRecords.length}: `;

    const closing =
      ' For a broader or ward-level project list, I can arrange a callback from the Ministry of Budget and Economic Planning.';

    return {
      matchedCount: matches.length,
      totalVerifiedCount: this.records.length,
      topRecords,
      filter,
      speak: formatForSpeech(`${lead}${itemsText}${closing}`),
      latencyMs: Date.now() - start,
    };
  }
}

let singletonProjectIndex: ProjectCatalogIndex | null = null;
export function getProjectCatalogIndex(): ProjectCatalogIndex {
  if (!singletonProjectIndex) singletonProjectIndex = new ProjectCatalogIndex();
  return singletonProjectIndex;
}
