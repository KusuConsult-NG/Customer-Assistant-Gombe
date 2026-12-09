#!/usr/bin/env node
/**
 * Recorded-call replay suite runner (`scripts/replay-cases.json`).
 *
 * Runs against the compiled API artifacts (`apps/api/dist`) so it verifies the
 * exact production build before deploy. Exits non-zero on any regression.
 */

const fs = require('fs');
const path = require('path');

const CASES_PATH = path.resolve(__dirname, 'replay-cases.json');
const { cases } = JSON.parse(fs.readFileSync(CASES_PATH, 'utf8'));

const { FastPathService } = require('../apps/api/dist/knowledge/fast-path/fast-path.service');
const { getGombeLocationResolver } = require('../apps/api/dist/knowledge/fast-path/gombe-locations');
const { checkSafeWriteConfirmation } = require('../apps/api/dist/agent-tools/write-confirmation.guard');
const { isCacheable } = require('../apps/api/dist/telephony/tts-cache.service');

const fastPath = new FastPathService();
const locations = getGombeLocationResolver();

let passed = 0;
let failed = 0;

for (const c of cases) {
  try {
    if (c.type === 'fast_path') {
      const hit = fastPath.lookup(c.organizationId, c.input, { category: 'GOVERNMENT', name: 'Gombe State' });
      if (!hit) throw new Error('expected fast-path hit, got null');
      if (c.expectTier && hit.tier !== c.expectTier) {
        throw new Error(`expected tier=${c.expectTier}, got ${hit.tier}`);
      }
      if (c.expectMaxMs && hit.latencyMs > c.expectMaxMs) {
        throw new Error(`latency ${hit.latencyMs}ms exceeded ${c.expectMaxMs}ms`);
      }
      for (const needle of c.expectContains || []) {
        if (!hit.speak.toLowerCase().includes(needle.toLowerCase())) {
          throw new Error(`expected "${needle}" in speak: "${hit.speak}"`);
        }
      }
    } else if (c.type === 'fast_path_excluded') {
      const hit = fastPath.lookup(c.organizationId, c.input, { category: 'GOVERNMENT', name: 'Gombe State' });
      if (hit !== null) {
        throw new Error(`expected null (excluded), got tier=${hit.tier} speak="${hit.speak}"`);
      }
    } else if (c.type === 'location') {
      const res = locations.resolve(c.input);
      if (res.matchType !== c.expectMatchType) {
        throw new Error(`expected matchType=${c.expectMatchType}, got ${res.matchType}`);
      }
      if (c.expectOutOfStateName && (res.outOfStateName || '').toLowerCase() !== c.expectOutOfStateName.toLowerCase()) {
        throw new Error(`expected outOfStateName=${c.expectOutOfStateName}, got ${res.outOfStateName}`);
      }
    } else if (c.type === 'safe_write') {
      const res = checkSafeWriteConfirmation(c.action, { callerLastUtterance: c.callerLastUtterance });
      if (res.allowed !== c.expectAllowed) {
        throw new Error(`expected allowed=${c.expectAllowed}, got ${res.allowed}`);
      }
    } else if (c.type === 'tts_cache_guard') {
      for (const u of c.utterances) {
        const actual = isCacheable(u.text);
        if (actual !== u.expectCacheable) {
          throw new Error(`isCacheable("${u.text}") = ${actual}, expected ${u.expectCacheable}`);
        }
      }
    }
    console.log(`  PASS  ${c.id}`);
    passed++;
  } catch (err) {
    console.error(`  FAIL  ${c.id}: ${err.message}`);
    failed++;
  }
}

console.log(`\nReplay suite: ${passed} passed, ${failed} failed (total ${cases.length})`);
process.exit(failed > 0 ? 1 : 0);
