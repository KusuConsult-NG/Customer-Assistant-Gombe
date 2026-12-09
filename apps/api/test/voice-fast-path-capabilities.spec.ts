import { normalizePhoneAsr, DEEPGRAM_KEYTERMS } from '../src/knowledge/fast-path/phonetic-normalizer';
import { GombeLocationResolver } from '../src/knowledge/fast-path/gombe-locations';
import { MdaDirectoryIndex, NON_MDA_RE } from '../src/knowledge/fast-path/mda-search';
import { ProjectCatalogIndex, NON_PROJECT_RE } from '../src/knowledge/fast-path/project-search';
import { FastPathService } from '../src/knowledge/fast-path/fast-path.service';
import { VoicePrefetchManager, isInformationalQuery } from '../src/telephony/voice-session';
import { formatForSpeech, sanitizeForTts, appendFollowUpFields } from '../src/agent-tools/spoken-formatter';
import { isCacheable, TtsCacheService } from '../src/telephony/tts-cache.service';
import { checkSafeWriteConfirmation, shouldHoldUnsearchedFactClaim } from '../src/agent-tools/write-confirmation.guard';
import { agentPromptFor } from '../src/agent-tools/agent-tool-catalog';

describe('6 Core Capabilities & Non-Negotiable Rules (Customer-Assistant-Gombe)', () => {
  describe('1. Tiered Deterministic Fast-Path & Guards', () => {
    const locations = new GombeLocationResolver();
    const mdas = new MdaDirectoryIndex();
    const projects = new ProjectCatalogIndex();
    const fastPath = new FastPathService();

    it('resolves Gombe LGAs, towns, wards, postal prefixes, and flags out-of-state names', () => {
      expect(locations.resolve('I live in Kumo').lga?.name).toBe('Akko');
      expect(locations.resolve('Dadin Kowa Dam').lga?.name).toBe('Yamaltu/Deba');
      expect(locations.resolve('Pantami').lga?.name).toBe('Gombe');
      expect(locations.resolve('My postal code is 770101').matchType).toBe('ambiguous');
      const oos = locations.resolve('I am calling from Bauchi');
      expect(oos.matchType).toBe('out_of_state');
      expect(oos.outOfStateName).toBe('Bauchi');
    });

    it('serves MDA & Principal Officer lookups in < 50 ms without inventing unconfirmed leaders', () => {
      expect(mdas.getMdaCount()).toBeGreaterThan(10);
      const gov = fastPath.lookup('org-gombe', 'Who is the Executive Governor of Gombe State?', {
        category: 'GOVERNMENT',
        name: 'Gombe State',
      });
      expect(gov).not.toBeNull();
      expect(gov!.tier).toBe('mda_index');
      expect(gov!.latencyMs).toBeLessThan(50);
      expect(gov!.speak).toContain('Muhammadu Inuwa Yahaya');

      const health = fastPath.lookup('org-gombe', 'Who is the Commissioner for Ministry of Health?', {
        category: 'GOVERNMENT',
        name: 'Gombe State',
      });
      expect(health).not.toBeNull();
      expect(health!.speak).toContain('not confirmed in our records');
    });

    it('enforces NON_MDA_RE and NON_PROJECT_RE so complaints and emergencies are NEVER hijacked', () => {
      expect(NON_MDA_RE.test('My road in Akko is bad and full of potholes')).toBe(true);
      expect(NON_PROJECT_RE.test('There is a fire outbreak right now')).toBe(true);
      expect(
        fastPath.lookup('org-gombe', 'My road in Akko is bad, I want to report it', {
          category: 'GOVERNMENT',
          name: 'Gombe State',
        }),
      ).toBeNull();
      expect(
        fastPath.lookup('org-gombe', 'There is a fire outbreak near Ministry of Health!', {
          category: 'GOVERNMENT',
          name: 'Gombe State',
        }),
      ).toBeNull();
    });

    it('scopes fast-path by tenant/organization', () => {
      expect(
        fastPath.lookup('org-private-shop', 'Who is the Executive Governor of Gombe State?', {
          category: 'RETAIL',
          name: 'Acme Superstore',
          slug: 'acme-superstore',
        }),
      ).toBeNull();
    });

    it('serves verified project records with follow-up fields and admits missing scorecards honestly', () => {
      expect(projects.getRecordCount()).toBeGreaterThanOrEqual(3);
      const hydro = fastPath.lookup('org-gombe', 'Tell me about the Dadin Kowa Dam hydropower project', {
        category: 'GOVERNMENT',
        name: 'Gombe State',
      });
      expect(hydro?.tier).toBe('project_index');
      expect(hydro?.speak).toContain('40 megawatt');
      expect(hydro?.speak).toContain('Yamaltu/Deba');

      const missing = fastPath.lookup('org-gombe', 'What road projects are in Billiri?', {
        category: 'GOVERNMENT',
        name: 'Gombe State',
      });
      expect(missing?.tier).toBe('project_index');
      expect(missing?.speak).toContain('do not have a confirmed list');
      expect(missing?.speak).toContain('Ministry of Budget and Economic Planning');
    });
  });

  describe('2. Phonetic / Phone-ASR Normalization Layer', () => {
    it('normalizes recurring 8kHz phone mishearings before search', () => {
      const r1 = normalizePhoneAsr('What root project is in Bill early?');
      expect(r1.normalized).toBe('What road project is in Billiri?');
      expect(r1.applied.length).toBeGreaterThanOrEqual(2);

      const r2 = normalizePhoneAsr('How do I register on go health?');
      expect(r2.normalized).toContain('GOHEALTH');
    });

    it('keeps Deepgram STT keyterm list short and measured (<= 20)', () => {
      expect(DEEPGRAM_KEYTERMS.length).toBeLessThanOrEqual(20);
      expect(DEEPGRAM_KEYTERMS).toContain('GOHEALTH');
    });
  });

  describe('3. Speculative Prefetch + In-Flight Promise Reuse', () => {
    it('completes fast prefetch within PREFETCH_MAX_MS and reuses in-flight slow promises', async () => {
      const mgr = new VoicePrefetchManager<string>();
      expect(isInformationalQuery('Who is the Governor of Gombe State?')).toBe(true);
      expect(isInformationalQuery('Yes')).toBe(false);
      expect(isInformationalQuery('My road is bad')).toBe(false);

      // Fast hit
      const fast = await mgr.prefetch('org-1', 'Who is the Governor?', async () => 'Governor Yahaya', 500);
      expect(fast.hit).toBe(true);
      expect(fast.value).toBe('Governor Yahaya');

      // Slow search exceeds prefetch cap, then LLM search-knowledge reuses the SAME in-flight promise
      let executions = 0;
      const slowRunner = () => {
        executions++;
        return new Promise<string>((resolve) => setTimeout(() => resolve('rag-answer'), 80));
      };
      const pre = await mgr.prefetch('org-1', 'Tell me about go health plans', slowRunner, 20);
      expect(pre.hit).toBe(false);
      expect(pre.timedOut).toBe(true);

      const { promise, reused } = mgr.getOrRun('org-1', 'Tell me about GOHEALTH plans', slowRunner);
      expect(reused).toBe(true);
      expect(await promise).toBe('rag-answer');
      expect(executions).toBe(1);
    });
  });

  describe('4. Spoken-Ready, Follow-Up-Complete Tool Payloads', () => {
    it('strips markdown/TTS-hostile punctuation and expands abbreviations/honours', () => {
      const raw = '## **Update**\n- Rt. Hon. Abubakar, mni — ₦12,000 (50% complete) https://internal.local/x';
      const spoken = formatForSpeech(raw);
      expect(spoken).not.toMatch(/[#*_`]|https?:\/\//);
      expect(spoken).toContain('Right Honourable');
      expect(spoken).toContain('M N I');
      expect(spoken).toContain('12,000 naira');
      expect(spoken).toContain('50 percent');
      expect(sanitizeForTts('Hello **world** | test')).toBe('Hello world test');
    });

    it('appends follow-up fields in the first payload', () => {
      const s = appendFollowUpFields('Water scheme revived', {
        location: 'Gombe Metropolis',
        status: 'completed',
        statusPct: 100,
        implementingAgency: 'Gombe Water Corporation',
        contact: 'Ministry of Water Resources',
      });
      expect(s).toContain('100 percent complete');
      expect(s).toContain('Gombe Water Corporation');
      expect(s).toContain('Ministry of Water Resources');
    });
  });

  describe('5. TTS Pre-Rendering & PII-Safe Disk Cache', () => {
    it('allows static generic phrases and rejects ALL personalised/PII utterances', () => {
      expect(isCacheable('Thank you for that information.')).toBe(true);
      expect(isCacheable('Welcome to the Gombe State Government Citizen Contact Centre.')).toBe(true);

      expect(isCacheable('Thank you, Musa Ibrahim, for calling.')).toBe(false);
      expect(isCacheable('Your ticket reference is TCK-00412.')).toBe(false);
      expect(isCacheable('We will call 08031234567 shortly.')).toBe(false);
      expect(isCacheable('Email sent to citizen@example.com')).toBe(false);
      expect(isCacheable('Your balance is ₦12,000.')).toBe(false);

      const cache = new TtsCacheService();
      expect(cache.set('Thank you, Amina, reference TCK-9999.', 'voice-1', Buffer.from([1, 2, 3]))).toBe(false);
    });
  });

  describe('6. Non-Negotiable Rules (Safe Writes, Grounding, Prompt Hygiene)', () => {
    it('refuses writes in code when caller last utterance starts with No', () => {
      const denied = checkSafeWriteConfirmation('create_ticket', {
        callerLastUtterance: 'No, that ward is wrong',
      });
      expect(denied.allowed).toBe(false);
      expect(denied.reason).toBe('caller_declined_confirmation');

      const allowed = checkSafeWriteConfirmation('create_ticket', {
        callerLastUtterance: 'Yes, please go ahead',
      });
      expect(allowed.allowed).toBe(true);
    });

    it('holds unsearched factual claims when search-knowledge was not called', () => {
      expect(shouldHoldUnsearchedFactClaim('The Commissioner for Health is Dr. X.', false)).toBe(true);
      expect(shouldHoldUnsearchedFactClaim('The Commissioner for Health is Dr. X.', true)).toBe(false);
    });

    it('enforces silent tool calls and zero contradictory fillers in system prompt', () => {
      const prompt = agentPromptFor({ name: 'Gombe State Citizen Contact Centre' } as any, {
        agentName: 'Sarah',
      } as any);
      expect(prompt).not.toContain('Let me look that up for you');
      expect(prompt).not.toContain('Bari in duba');
      expect(prompt).toContain('Silent Tool Calls');
      expect(prompt).toContain('Knowledge Index ONLY');
    });
  });
});
