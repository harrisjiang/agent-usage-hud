import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMultiProviderScanner } from '../src/multi-scanner.mjs';
import { createCalibrationStore } from '../src/calibration-store.mjs';

test('scans Claude (deduplicating message.id, custom-title, cost-state, subagents, compact_boundary) and Codex (subtracting cached_input_tokens, state_5.sqlite titles, official rate_limits & fallback)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-tri-'));
  const brainDir = path.join(root, 'antigravity', 'brain');
  const claudeDir = path.join(root, 'claude');
  const codexDir = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(brainDir, { recursive: true });
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(codexDir, { recursive: true });

  const nowMs = Date.parse('2026-12-24T05:30:00Z');

  // --- 1. Gemini fixture ---
  const gemLogs = path.join(brainDir, 'gem-1', '.system_generated', 'logs');
  fs.mkdirSync(gemLogs, { recursive: true });
  fs.writeFileSync(
    path.join(gemLogs, 'transcript.jsonl'),
    [
      JSON.stringify({
        source: 'USER_EXPLICIT',
        content: '<USER_REQUEST>\nGemini Task\n</USER_REQUEST>',
        created_at: '2026-12-24T05:00:00Z',
      }),
      JSON.stringify({
        source: 'MODEL',
        model: 'gemini-4-neon-high',
        input_tokens: 10_000,
        cache_read_tokens: 90_000,
        output_tokens: 1_000,
        created_at: '2026-12-24T05:05:00Z',
      }),
    ].join('\n'),
  );

  // --- 2. Claude fixture ---
  const claudeProj = path.join(claudeDir, 'projects', '-Users-test-proj');
  const claudeSubDir = path.join(claudeProj, 'cld-main', 'subagents');
  fs.mkdirSync(claudeSubDir, { recursive: true });

  // Main Claude session: 3 lines sharing msg_1 (streaming blocks!) -> must count ONCE!
  fs.writeFileSync(
    path.join(claudeProj, 'cld-main.jsonl'),
    [
      JSON.stringify({ type: 'user', message: { content: 'debug epd timeout' }, timestamp: '2026-12-24T04:00:00Z' }),
      JSON.stringify({ type: 'custom-title', sessionId: 'cld-main', customTitle: 'SOLO PRO Mfg Debug' }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-24T04:10:00Z',
        message: {
          id: 'msg_1',
          model: 'claude-opus-5-5',
          usage: {
            input_tokens: 1_000,
            cache_creation_input_tokens: 29_000,
            cache_read_input_tokens: 50_000,
            output_tokens: 500,
          },
        },
      }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-24T04:10:02Z',
        message: {
          id: 'msg_1',
          model: 'claude-opus-5-5',
          usage: {
            input_tokens: 1_000,
            cache_creation_input_tokens: 29_000,
            cache_read_input_tokens: 50_000,
            output_tokens: 1_000,
          },
        },
      }),
      JSON.stringify({
        type: 'cost-state',
        sessionId: 'cld-main',
        totalCostUSD: 4.25,
      }),
    ].join('\n'),
  );

  // Claude subagent sidechain with huge 190k CTX -> counts in quota, excluded from activeSessions
  fs.writeFileSync(
    path.join(claudeSubDir, 'agent-1.jsonl'),
    JSON.stringify({
      type: 'assistant',
      isSidechain: true,
      timestamp: '2026-12-24T05:20:00Z',
      message: {
        id: 'msg_sub_1',
        model: 'claude-haiku-5-5',
        usage: {
          input_tokens: 10_000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 180_000,
          output_tokens: 200,
        },
      },
    }),
  );

  // Compacted Claude session (compact_boundary after assistant)
  fs.writeFileSync(
    path.join(claudeProj, 'cld-compacted.jsonl'),
    [
      JSON.stringify({ type: 'custom-title', sessionId: 'cld-compacted', customTitle: 'Compacted Chat' }),
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-24T03:00:00Z',
        message: {
          id: 'msg_old',
          model: 'claude-sonnet-4-5',
          usage: {
            input_tokens: 5_000,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 165_000,
            output_tokens: 400,
          },
        },
      }),
      JSON.stringify({
        type: 'system',
        subtype: 'compact_boundary',
        timestamp: '2026-12-24T03:05:00Z',
      }),
    ].join('\n'),
  );

  // --- 3. Codex fixture ---
  const codexDb = new DatabaseSync(path.join(codexDir, 'state_5.sqlite'));
  codexDb.exec(`
    CREATE TABLE threads (
      id TEXT PRIMARY KEY,
      name TEXT,
      title TEXT,
      model TEXT,
      attached_thread_parent_id TEXT
    );
  `);
  const insThread = codexDb.prepare(
    'INSERT INTO threads (id, name, title, model, attached_thread_parent_id) VALUES (?, ?, ?, ?, ?)',
  );
  insThread.run('cdx-main', 'Add skill', '# Files mentioned\n## My request:\nadd this skill', 'gpt-6-astra', null);
  insThread.run('cdx-child', 'Guardian review', 'Guardian review', 'codex-auto-review', 'cdx-main');
  codexDb.close();

  const codexSessDir = path.join(codexDir, 'sessions', '2026', '12', '24');
  fs.mkdirSync(codexSessDir, { recursive: true });

  // Codex main rollout: OpenAI input_tokens (100_000) ALREADY includes cached_input_tokens (60_000)!
  // Also emits duplicate token_count with same total_tokens (101_000) -> must count ONCE!
  // Includes official rate_limits.primary (12.5%) & secondary (34.0%)!
  const reset5hEpochSec = Math.floor((nowMs + 7200_000) / 1000);
  const reset7dEpochSec = Math.floor((nowMs + 172800_000) / 1000);
  fs.writeFileSync(
    path.join(codexSessDir, 'rollout-2026-12-24-cdx-main.jsonl'),
    [
      JSON.stringify({
        timestamp: '2026-12-24T04:50:00Z',
        type: 'session_meta',
        payload: { id: 'cdx-main', cwd: '/tmp' },
      }),
      JSON.stringify({
        timestamp: '2026-12-24T04:50:01Z',
        type: 'turn_context',
        payload: { model: 'gpt-6-astra' },
      }),
      JSON.stringify({
        timestamp: '2026-12-24T04:55:00Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { total_tokens: 101_000 },
            last_token_usage: {
              input_tokens: 100_000,
              cached_input_tokens: 60_000,
              cache_write_input_tokens: 0,
              output_tokens: 1_000,
              total_tokens: 101_000,
            },
            model_context_window: 258_400,
          },
          rate_limits: {
            plan_type: 'business',
            primary: { used_percent: 12.5, resets_at: reset5hEpochSec },
            secondary: { used_percent: 34.0, resets_at: reset7dEpochSec },
          },
        },
      }),
      // Duplicate token_count event with identical total_tokens -> ignored
      JSON.stringify({
        timestamp: '2026-12-24T04:55:01Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { total_tokens: 101_000 },
            last_token_usage: {
              input_tokens: 100_000,
              cached_input_tokens: 60_000,
              cache_write_input_tokens: 0,
              output_tokens: 1_000,
              total_tokens: 101_000,
            },
            model_context_window: 258_400,
          },
          rate_limits: {
            plan_type: 'business',
            primary: { used_percent: 12.5, resets_at: reset5hEpochSec },
            secondary: { used_percent: 34.0, resets_at: reset7dEpochSec },
          },
        },
      }),
    ].join('\n'),
  );

  // Codex child thread with 200k CTX -> excluded from activeSessions
  fs.writeFileSync(
    path.join(codexSessDir, 'rollout-2026-12-24-cdx-child.jsonl'),
    [
      JSON.stringify({
        timestamp: '2026-12-24T05:10:00Z',
        type: 'session_meta',
        payload: { id: 'cdx-child', cwd: '/tmp' },
      }),
      JSON.stringify({
        timestamp: '2026-12-24T05:11:00Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: { total_tokens: 200_500 },
            last_token_usage: {
              input_tokens: 200_000,
              cached_input_tokens: 150_000,
              output_tokens: 500,
              total_tokens: 200_500,
            },
          },
          rate_limits: { plan_type: 'business', primary: null, secondary: null },
        },
      }),
    ].join('\n'),
  );

  const cfg = createCalibrationStore({ dataDir }).load();
  const multi = createMultiProviderScanner({ brainDir, claudeDir, codexDir });
  const snap = multi.scan(cfg, nowMs);

  // Top-level aliases activeProvider ('gemini')
  assert.equal(snap.activeProvider, 'gemini');
  assert.equal(snap.providers.gemini.activeSession.contextWindowTokens, 100_000);

  // Claude assertions:
  const cld = snap.providers.claude;
  // cld-main deduplicated msg_1: freshIn = 1000 + 29000 = 30000, cacheRead = 50000, out = 1000 -> CTX = 80000
  // cld-compacted dropped to <= 25000; agent-1 excluded from activeSessions!
  assert.equal(cld.activeSession.conversationId, 'cld-main');
  assert.equal(cld.activeSession.title, 'SOLO PRO Mfg Debug');
  assert.equal(cld.activeSession.contextWindowTokens, 80_000);
  assert.equal(cld.activeSessions.length, 2);
  assert.equal(cld.activeSessions[1].justCompacted, true);
  assert.equal(cld.activeSessions[1].contextWindowTokens, 25_000);
  assert.equal(cld.costUsd7d, 4.25);
  // Both cld-main (opus) and agent-1 (haiku) & cld-compacted (sonnet) appear in 7d model buckets
  assert.equal(cld.byModel7d.length, 3);

  // Codex assertions:
  const cdx = snap.providers.codex;
  // cdx-child excluded from activeSessions; cdx-main selected with title 'Add skill' and CTX 100_000
  assert.equal(cdx.activeSession.conversationId, 'cdx-main');
  assert.equal(cdx.activeSession.title, 'Add skill');
  assert.equal(cdx.activeSession.contextWindowTokens, 100_000);
  // freshInput for cdx-main = 100_000 - 60_000 = 40_000; cdx-child = 200_000 - 150_000 = 50_000 -> total 5h inputTokens = 90_000!
  assert.equal(cdx.window5h.inputTokens, 90_000);
  assert.equal(cdx.window5h.cacheReadTokens, 210_000);
  // Official rate_limits applied directly!
  assert.equal(cdx.window5h.quotaPct, 12.5);
  assert.equal(cdx.window5h.official, true);
  assert.equal(cdx.window5h.nextReleaseInSec, 7200);
  assert.equal(cdx.window7d.quotaPct, 34.0);
  assert.equal(cdx.window7d.official, true);
  assert.equal(cdx.window7d.nextReleaseInSec, 172800);
});
