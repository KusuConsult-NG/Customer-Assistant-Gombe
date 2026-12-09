/**
 * Gombe State Location & Taxonomy Resolver (in-memory, parsed once at startup).
 *
 * Maps all 11 Gombe State LGAs, senatorial zones, headquarters, postal codes,
 * and registration areas / wards loaded from `data/gombe-polling-units.csv`.
 *
 * Explicitly flags out-of-state mentions (e.g., Bauchi, Plateau, Lagos, Abuja)
 * and ambiguous place names so the assistant never guesses a wrong LGA.
 */

import * as fs from 'fs';
import * as path from 'path';

export interface GombeLgaRecord {
  readonly name: string;
  readonly headquarters: string;
  readonly senatorialZone: 'Gombe Central' | 'Gombe North' | 'Gombe South';
  readonly postalPrefixes: readonly string[];
  readonly majorTowns: readonly string[];
  readonly aliases: readonly string[];
}

export interface LocationResolution {
  readonly lga: GombeLgaRecord | null;
  readonly ward: string | null;
  readonly matchedTerm: string | null;
  readonly matchType: 'lga' | 'town' | 'ward' | 'postal' | 'ambiguous' | 'out_of_state' | 'none';
  readonly candidates?: readonly string[];
  readonly outOfStateName?: string;
}

export const GOMBE_LGAS: readonly GombeLgaRecord[] = [
  {
    name: 'Akko',
    headquarters: 'Kumo',
    senatorialZone: 'Gombe Central',
    postalPrefixes: ['771'],
    majorTowns: ['Kumo', 'Kashere', 'Pindiga', 'Tumu', 'Kalshingi', 'Garko', 'Lawanti'],
    aliases: ['akko lga', 'akko local government'],
  },
  {
    name: 'Balanga',
    headquarters: 'Tallase',
    senatorialZone: 'Gombe South',
    postalPrefixes: ['761'],
    majorTowns: ['Tallase', 'Talasse', 'Bambam', 'Cham', 'Dadiya', 'Gelengu', 'Nyuwar', 'Swa'],
    aliases: ['balanga lga', 'balanga local government'],
  },
  {
    name: 'Billiri',
    headquarters: 'Billiri',
    senatorialZone: 'Gombe South',
    postalPrefixes: ['771'],
    majorTowns: ['Billiri', 'Tanglang', 'Todi', 'Tal', 'Banganje', 'Kalmai', 'Bare'],
    aliases: ['billiri lga', 'billiri local government'],
  },
  {
    name: 'Dukku',
    headquarters: 'Dukku',
    senatorialZone: 'Gombe North',
    postalPrefixes: ['760'],
    majorTowns: ['Dukku', 'Gombe Abba', 'Malala', 'Wuro Tale', 'Jamari', 'Hashidu', 'Kunde'],
    aliases: ['dukku lga', 'dukku local government'],
  },
  {
    name: 'Funakaye',
    headquarters: 'Bajoga',
    senatorialZone: 'Gombe North',
    postalPrefixes: ['762'],
    majorTowns: ['Bajoga', 'Ashaka', 'Ribadu', 'Tongo', 'Jillahi', 'Wawa'],
    aliases: ['funakaye lga', 'funakaye local government'],
  },
  {
    name: 'Gombe',
    headquarters: 'Gombe',
    senatorialZone: 'Gombe North',
    postalPrefixes: ['760'],
    majorTowns: [
      'Gombe Metropolis',
      'Pantami',
      'Tudun Wada',
      'Bolari',
      'Dawaki',
      'Herwagana',
      'Jekadafari',
      'Kumbiya-Kumbiya',
      'Nasarawo',
      'Shamaki',
      'Ajiya',
      'Bajoga Road',
    ],
    aliases: ['gombe lga', 'gombe metropolis', 'gombe town', 'gombe municipal'],
  },
  {
    name: 'Kaltungo',
    headquarters: 'Kaltungo',
    senatorialZone: 'Gombe South',
    postalPrefixes: ['770'],
    majorTowns: ['Kaltungo', 'Tula', 'Awak', 'Kamo', 'Ture', 'Wange', 'Okra'],
    aliases: ['kaltungo lga', 'kaltungo local government'],
  },
  {
    name: 'Kwami',
    headquarters: 'Mallam Sidi',
    senatorialZone: 'Gombe North',
    postalPrefixes: ['760'],
    majorTowns: ['Mallam Sidi', 'Malam Sidi', 'Bojude', 'Doho', 'Gadam', 'Jurara', 'Komfulata', 'Daban Fulani'],
    aliases: ['kwami lga', 'kwami local government'],
  },
  {
    name: 'Nafada',
    headquarters: 'Nafada',
    senatorialZone: 'Gombe North',
    postalPrefixes: ['762'],
    majorTowns: ['Nafada', 'Birin Bolewa', 'Birin Fulani', 'Jigawa', 'Barwo Winde', 'Gudukku'],
    aliases: ['nafada lga', 'nafada local government'],
  },
  {
    name: 'Shongom',
    headquarters: 'Boh',
    senatorialZone: 'Gombe South',
    postalPrefixes: ['770'],
    majorTowns: ['Boh', 'Filiya', 'Burak', 'Gwandum', 'Kushi', 'Lapan', 'Bangunji'],
    aliases: ['shongom lga', 'shongom local government'],
  },
  {
    name: 'Yamaltu/Deba',
    headquarters: 'Deba',
    senatorialZone: 'Gombe Central',
    postalPrefixes: ['761'],
    majorTowns: ['Deba', 'Dadin Kowa', 'Hinna', 'Kwadon', 'Zambuk', 'Lano', 'Shinga', 'Kuri', 'Jagali'],
    aliases: ['yamaltu', 'yamaltu deba', 'yamaltu/deba', 'yamaltu-deba', 'deba lga'],
  },
];

/** Out-of-state names frequently misheard or confused with Gombe (e.g., Bauchi pre-1996 split). */
const OUT_OF_STATE_RE =
  /\b(lagos|abuja|kano|kaduna|bauchi|jos|plateau|maiduguri|borno|yola|adamawa|yobe|damaturu|port\s+harcourt|ibadan|enugu)\b/i;

function resolveDataPath(filename: string): string | null {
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

export class GombeLocationResolver {
  private readonly lgaByKey = new Map<string, GombeLgaRecord>();
  private readonly townToLgas = new Map<string, GombeLgaRecord[]>();
  private readonly wardToLgas = new Map<string, Array<{ lga: GombeLgaRecord; ward: string }>>();
  private readonly postalToLgas = new Map<string, GombeLgaRecord[]>();
  private loaded = false;

  constructor(private readonly pollingUnitsCsvPath?: string) {
    this.initStatic();
    this.loadPollingUnitsCsv();
  }

  private initStatic(): void {
    for (const lga of GOMBE_LGAS) {
      this.lgaByKey.set(lga.name.toLowerCase(), lga);
      for (const alias of lga.aliases) {
        this.lgaByKey.set(alias.toLowerCase(), lga);
      }
      for (const town of [lga.headquarters, ...lga.majorTowns]) {
        const key = town.toLowerCase();
        const list = this.townToLgas.get(key) ?? [];
        if (!list.some((x) => x.name === lga.name)) list.push(lga);
        this.townToLgas.set(key, list);
      }
      for (const prefix of lga.postalPrefixes) {
        const list = this.postalToLgas.get(prefix) ?? [];
        if (!list.some((x) => x.name === lga.name)) list.push(lga);
        this.postalToLgas.set(prefix, list);
      }
    }
  }

  private loadPollingUnitsCsv(): void {
    if (this.loaded) return;
    this.loaded = true;
    const csvPath = this.pollingUnitsCsvPath ?? resolveDataPath('gombe-polling-units.csv');
    if (!csvPath || !fs.existsSync(csvPath)) return;

    try {
      const raw = fs.readFileSync(csvPath, 'utf8');
      const lines = raw.split(/\r?\n/);
      // Header: code,name,lga,registrationArea,inecPortalId
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        if (!line) continue;
        // Parse CSV line handling quoted name column
        const parts = this.parseCsvLine(line);
        if (parts.length < 4) continue;
        const lgaRaw = parts[2].trim();
        const wardRaw = parts[3].trim();
        if (!lgaRaw || !wardRaw) continue;

        const lga = this.findLgaByRawName(lgaRaw);
        if (!lga) continue;

        const wardKey = wardRaw.toLowerCase();
        const existing = this.wardToLgas.get(wardKey) ?? [];
        if (!existing.some((x) => x.lga.name === lga.name && x.ward.toLowerCase() === wardKey)) {
          existing.push({ lga, ward: wardRaw });
          this.wardToLgas.set(wardKey, existing);
        }
      }
    } catch {
      // Non-fatal: static 11-LGA taxonomy remains available
    }
  }

  private parseCsvLine(line: string): string[] {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === ',' && !inQuotes) {
        out.push(cur);
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur);
    return out;
  }

  private findLgaByRawName(raw: string): GombeLgaRecord | null {
    const key = raw.toLowerCase().replace(/\s+/g, ' ').trim();
    const direct = this.lgaByKey.get(key);
    if (direct) return direct;
    if (key.includes('yamaltu') || key === 'deba') return this.lgaByKey.get('yamaltu/deba') ?? null;
    return null;
  }

  getWardCount(): number {
    return this.wardToLgas.size;
  }

  /**
   * Resolve any Gombe LGA, town, ward, or 6-digit Gombe postal code from a free-text query.
   */
  resolve(text: string): LocationResolution {
    const clean = (text ?? '').trim();
    if (!clean) return { lga: null, ward: null, matchedTerm: null, matchType: 'none' };
    const lower = clean.toLowerCase();

    // 1. Check explicit LGA names & aliases (longest first to prefer "Yamaltu/Deba" over "Gombe")
    const lgaKeys = [...this.lgaByKey.keys()].sort((a, b) => b.length - a.length);
    for (const key of lgaKeys) {
      // Avoid matching bare "gombe" when user just says "Gombe State" unless specifically "Gombe LGA" / "Gombe metropolis"
      if (key === 'gombe' && /\bgombe\s+state\b/i.test(clean) && !/\bgombe\s+(lga|local\s+government|metropolis|town|municipal)\b/i.test(clean)) {
        continue;
      }
      const re = new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(lower)) {
        const lga = this.lgaByKey.get(key)!;
        return { lga, ward: null, matchedTerm: lga.name, matchType: 'lga' };
      }
    }

    // 2. Check major towns / communities
    const townKeys = [...this.townToLgas.keys()].sort((a, b) => b.length - a.length);
    for (const townKey of townKeys) {
      if (townKey === 'gombe') continue;
      if (townKey.length < 3) continue;
      const re = new RegExp(`\\b${townKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(lower)) {
        const lgas = this.townToLgas.get(townKey)!;
        if (lgas.length === 1) {
          return { lga: lgas[0], ward: null, matchedTerm: townKey, matchType: 'town' };
        }
        return {
          lga: null,
          ward: null,
          matchedTerm: townKey,
          matchType: 'ambiguous',
          candidates: lgas.map((x) => x.name),
        };
      }
    }

    // 3. Check wards / registration areas from INEC polling units CSV
    const wardKeys = [...this.wardToLgas.keys()].sort((a, b) => b.length - a.length);
    for (const wardKey of wardKeys) {
      if (wardKey.length < 4 || wardKey === 'gombe') continue;
      const re = new RegExp(`\\b${wardKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(lower)) {
        const matches = this.wardToLgas.get(wardKey)!;
        const uniqueLgas = [...new Set(matches.map((m) => m.lga.name))];
        if (uniqueLgas.length === 1) {
          return { lga: matches[0].lga, ward: matches[0].ward, matchedTerm: matches[0].ward, matchType: 'ward' };
        }
        return {
          lga: null,
          ward: matches[0].ward,
          matchedTerm: matches[0].ward,
          matchType: 'ambiguous',
          candidates: uniqueLgas,
        };
      }
    }

    // 4. Check 6-digit Gombe State postal codes (760xxx, 761xxx, 762xxx, 770xxx, 771xxx)
    const postalMatch = /\b(760|761|762|770|771)\d{3}\b/.exec(clean);
    if (postalMatch) {
      const prefix = postalMatch[1];
      const lgas = this.postalToLgas.get(prefix) ?? [];
      if (lgas.length === 1) {
        return { lga: lgas[0], ward: null, matchedTerm: postalMatch[0], matchType: 'postal' };
      }
      if (lgas.length > 1) {
        return {
          lga: null,
          ward: null,
          matchedTerm: postalMatch[0],
          matchType: 'ambiguous',
          candidates: lgas.map((x) => x.name),
        };
      }
    }

    // 5. Flag out-of-state mentions explicitly so the agent never guesses a Gombe place
    const oos = OUT_OF_STATE_RE.exec(clean);
    if (oos) {
      return {
        lga: null,
        ward: null,
        matchedTerm: oos[1],
        matchType: 'out_of_state',
        outOfStateName: oos[1],
      };
    }

    return { lga: null, ward: null, matchedTerm: null, matchType: 'none' };
  }
}

let singletonResolver: GombeLocationResolver | null = null;
export function getGombeLocationResolver(): GombeLocationResolver {
  if (!singletonResolver) singletonResolver = new GombeLocationResolver();
  return singletonResolver;
}
