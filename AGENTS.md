# AGENTS.md — Non-Negotiable Engineering & Runtime Rules (Customer-Assistant-Gombe)

This file defines the non-negotiable rules governing every AI agent, system prompt, voice pipeline component, and code change in `Customer-Assistant-Gombe`.

---

## Part 1 — Core Capabilities Architecture

1. **Tiered Deterministic Fast-Path Ahead of Vector RAG (5–50 ms vs 1,500+ ms)**
   - Never send every question straight to Qdrant/vector search.
   - Structured in-memory indexes (`apps/api/src/knowledge/fast-path/`) are parsed once at startup from verified JSON/CSV/Markdown files in `data/`:
     - **Entity / Directory Index** (`mda-search.ts`): Gombe MDAs, departments, verified leadership, offices, phones, fees, core services, and principal officers.
     - **Catalog / Records Index** (`project-search.ts`): Verified delivery records filterable by location, category, year, and status, returning a crisp top-3 + total count (or 15-second guided highlight for broad questions).
     - **Location & Taxonomy Resolver** (`gombe-locations.ts`): All 11 Gombe LGAs, senatorial zones, headquarters, postal prefixes, wards/registration areas from `data/gombe-polling-units.csv`, and explicit out-of-state flagging.
   - **Mandatory guard on every fast-path**: Enforce `NON_MDA_RE` / `NON_PROJECT_RE` exclusion filters so citizen complaints ("my road is bad"), emergencies, or transactional requests are NEVER hijacked by lookup indexes, and scope every fast-path by tenant/organization ID.

2. **Phonetic / Phone-ASR Normalization Layer (`phonetic-normalizer.ts`)**
   - Normalize recurring 8kHz phone-line ASR mishearings before search (e.g., `"root project"` → `"road project"`, `"go health"` → `"GOHEALTH"`, Gombe LGA/town phonetic variants).
   - Keep Deepgram STT keyterm/boost lists short and measured (`DEEPGRAM_KEYTERMS`, ≤ 16 terms) — over-boosting inserts local place names into ordinary speech.

3. **Speculative Prefetch + In-Flight Promise Reuse (`apps/api/src/telephony/voice-session.ts`)**
   - For informational utterances, kick off knowledge lookup before the LLM runs (`PREFETCH_MAX_MS ≈ 900 ms`).
   - Fast-path answers complete in 5–50 ms, allowing 1 LLM call instead of 2.
   - Slower RAG searches exceeding `PREFETCH_MAX_MS` remain in flight and are reused when the LLM invokes `search-knowledge`, preventing duplicate searches.

4. **Spoken-Ready, Follow-Up-Complete Tool Payloads (`apps/api/src/agent-tools/spoken-formatter.ts`)**
   - Format tool outputs for speech, not screens: strip markdown bullets/headings/links/TTS-hostile punctuation, expand abbreviations and Nigerian honours (`speakableHonours`).
   - Include key follow-up fields (status %, implementing agency, cost/bundle note, location, contact) in the first response so follow-up questions answer from conversation context with zero extra searches.

5. **TTS Pre-Rendering, PII-Safe Disk Cache & Measured Audio Cadence (`apps/api/src/telephony/tts-cache.service.ts`)**
   - Pre-render static openings, privacy disclosures, and approved short fillers to disk for `< 20 ms` playback.
   - Enforce `isCacheable()` so **zero personalised utterances** (names, phone numbers, ticket refs, emails, IDs, user-specific amounts) ever touch shared disk cache.
   - Strip punctuation TTS engines read aloud, and tune `PREBUFFER_WAIT_MS`, `ENDPOINTING_MS`, and `SENTENCE_GAP_MS` strictly from real logged metrics (`voice_local_turn`, `voice_local_playback_underrun`) — never by guess.

6. **Real-World Release Gates & Auto-Rollback (`scripts/release.sh`, `scripts/deploy.sh`, `scripts/replay-cases.json`)**
   - Gate every deploy with: Green CI (`typecheck` + tests + `build`), pre-deploy DB backup + log archive, live model smoke test per supported language, recorded-call replay suite (`scripts/replay-cases.json` — add every live-call defect permanently), wait for `0` active calls (`GET /api/health` → `activeCalls === 0`) before restarting, and automated post-deploy verification with automatic rollback on failure.

---

## Part 2 — Non-Negotiable Rules (Code & System Prompts)

| Area | Rule to Enforce |
|---|---|
| **Grounding** | **Knowledge index ONLY.** Always search first; answer only from returned records; never invent names, figures, dates, or offices. Enforce in code (`shouldHoldUnsearchedFactClaim`). If missing, say so plainly and offer a human callback in the same turn. |
| **Prompt Hygiene** | **One rule per topic.** Never leave two contradictory instructions in the prompt (the model will flip-flop between calls). |
| **Zero Fluff / Fast Turns** | **Call tools silently.** Never output `"Let me check"`, `"One moment"`, `"Let me look that up"`, or `"Thank you for your question"` before calling a search tool. If fillers are used at all, limit to 1 pre-recorded thank-you only after the caller answered your question, never twice in a call, never on distress. |
| **Safe Writes** | **Confirm before saving.** Never create a ticket, booking, or profile update without a clear `"Yes"` to a read-back (refuse in code via `checkSafeWriteConfirmation` if the caller's last words start with `"No"`). |
| **Voice / Privacy** | Play privacy/recording disclosure before capturing citizen data; never leak internal URLs or PII into prompts, logs, or shared TTS caches (`isCacheable()`); maintain warm failover to a backup voice provider if STT/LLM/TTS fails mid-call. |
| **Change Control** | Single merge queue for core voice/search files; never deploy untested model/provider changes; never skip failing tests to get green CI. |
