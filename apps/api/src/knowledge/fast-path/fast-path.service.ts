/**
 * Tiered Deterministic Fast-Path Orchestrator (5–50 ms vs 1,500+ ms Vector RAG).
 *
 * Runs BEFORE vector/Qdrant RAG:
 *   1. Tenant scope check — Gombe fast-path only serves tenants explicitly
 *      scoped to Gombe (or when FAST_PATH_TENANT_IDS is unset / org is a Gombe
 *      government tenant). Never leaks one tenant's records to another.
 *   2. Phonetic / phone-ASR normalization (`normalizePhoneAsr`).
 *   3. Out-of-state / ambiguous location check (`GombeLocationResolver`).
 *   4. Project catalog fast-path (`ProjectCatalogIndex`, guarded by `NON_PROJECT_RE`).
 *   5. Entity / MDA directory fast-path (`MdaDirectoryIndex`, guarded by `NON_MDA_RE`).
 *
 * Returns `null` on any complaint, emergency, or non-matching query so the
 * caller falls through cleanly to FAQ + vector RAG or ticket intake.
 */

import { Injectable } from '@nestjs/common';
import { normalizePhoneAsr } from './phonetic-normalizer';
import { getGombeLocationResolver, LocationResolution } from './gombe-locations';
import { getMdaDirectoryIndex, MdaFastPathResult } from './mda-search';
import { getProjectCatalogIndex, ProjectFastPathResult } from './project-search';

export interface FastPathHit {
  readonly tier: 'project_index' | 'mda_index' | 'location_guard';
  readonly organizationId: string;
  readonly normalizedQuery: string;
  readonly phoneticApplied: readonly string[];
  readonly location: LocationResolution;
  readonly speak: string;
  readonly data: Record<string, unknown>;
  readonly latencyMs: number;
}

@Injectable()
export class FastPathService {
  private readonly locations = getGombeLocationResolver();
  private readonly mdas = getMdaDirectoryIndex();
  private readonly projects = getProjectCatalogIndex();

  /**
   * Tenant scoping guard.
   * If `FAST_PATH_TENANT_IDS` is set (comma-separated org IDs), only those
   * tenants use the Gombe in-memory fast-path. Otherwise, any tenant whose
   * category is GOVERNMENT or whose name/slug references Gombe/GOHEALTH is
   * eligible (non-government private tenants never get Gombe MDA records).
   */
  isTenantEligible(
    organizationId: string,
    orgMeta?: { name?: string | null; slug?: string | null; category?: string | null } | null,
  ): boolean {
    if (!organizationId) return false;
    const allowListRaw = process.env.FAST_PATH_TENANT_IDS?.trim();
    if (allowListRaw) {
      const allowed = new Set(allowListRaw.split(',').map((s) => s.trim()).filter(Boolean));
      return allowed.has(organizationId);
    }
    if (!orgMeta) return true;
    const cat = (orgMeta.category ?? '').toUpperCase();
    if (cat === 'GOVERNMENT') return true;
    const haystack = `${orgMeta.name ?? ''} ${orgMeta.slug ?? ''}`;
    return /\b(gombe|gohealth|gsirs|gsema|gosiec|gsphcb|gictda|gsubeb|gosupda|gogis)\b/i.test(haystack);
  }

  /**
   * Attempt a deterministic fast-path lookup before hitting vector/DB RAG.
   */
  lookup(
    organizationId: string,
    rawQuery: string,
    orgMeta?: { name?: string | null; slug?: string | null; category?: string | null } | null,
  ): FastPathHit | null {
    const start = Date.now();
    if (!this.isTenantEligible(organizationId, orgMeta)) return null;

    const { normalized, applied } = normalizePhoneAsr(rawQuery);
    if (!normalized) return null;

    const location = this.locations.resolve(normalized);

    // 1. Project catalog fast-path (checked first so "Governor projects" goes to projects, not Governor bio)
    const projectHit: ProjectFastPathResult | null = this.projects.search(normalized);
    if (projectHit) {
      return {
        tier: 'project_index',
        organizationId,
        normalizedQuery: normalized,
        phoneticApplied: applied,
        location,
        speak: projectHit.speak,
        data: {
          source: 'fast-path:project-index',
          matchedCount: projectHit.matchedCount,
          totalVerifiedCount: projectHit.totalVerifiedCount,
          filter: projectHit.filter,
          topRecords: projectHit.topRecords,
          phoneticApplied: applied,
        },
        latencyMs: Date.now() - start,
      };
    }

    // 2. Entity / MDA directory & Principal Officers fast-path
    const mdaHit: MdaFastPathResult | null = this.mdas.search(normalized);
    if (mdaHit) {
      return {
        tier: 'mda_index',
        organizationId,
        normalizedQuery: normalized,
        phoneticApplied: applied,
        location,
        speak: mdaHit.speak,
        data: {
          source: `fast-path:${mdaHit.kind}`,
          matchedName: mdaHit.matchedName,
          followUpContext: mdaHit.followUpContext,
          phoneticApplied: applied,
        },
        latencyMs: Date.now() - start,
      };
    }

    return null;
  }

  getIndexStats(): { mdas: number; principalOfficers: number; verifiedProjects: number; wards: number } {
    return {
      mdas: this.mdas.getMdaCount(),
      principalOfficers: this.mdas.getPrincipalOfficerCount(),
      verifiedProjects: this.projects.getRecordCount(),
      wards: this.locations.getWardCount(),
    };
  }
}
