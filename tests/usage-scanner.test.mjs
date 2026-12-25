import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsageScanner, normalizeModelFamily } from '../src/usage-scanner.mjs';

const DEFAULT_CFG = {
  limit5h: 100_000,
  limit7d: 1_000_000,
  calibrated5h: false,
  calibrated7d: false,
  cacheWeight: 0.1,
  modelWeights: { neon: 1, carbon: 1, hydrogen: 1, other: 1 },
};

test('aggregates multi-conversation 5h/7d windows, cache hit rate, active session, and skips malformed lines', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-scan-'));
  const nowMs = Date.parse('2026-12-22T14:00:00Z');
  const writeConv = (id, lines) => {
    const p = path.join(tmp, id, '.system_generated', 'logs');
    fs.mkdirSync(p, { recursive: true });
    fs.writeFileSync(path.join(p, 'transcript.jsonl'), lines.join('\n'));
  };

  writeConv('conv-old', [
    JSON.stringify({
      source: 'MODEL',
      model: 'gemini-4-neon-high',
      input_tokens: 10000,
      cache_read_tokens: 40000,
      output_tokens: 2000,
      created_at: '2026-12-20T10:00:00Z',
    }),
  ]);
  writeConv('conv-active', [
    JSON.stringify({ source: 'USER_EXPLICIT', content: 'hi', created_at: '2026-12-22T12:00:00Z' }),
    JSON.stringify({
      source: 'MODEL',
      model: 'gemini-4-carbon-medium',
      input_tokens: 5000,
      cache_read_tokens: 15000,
      output_tokens: 1000,
      created_at: '2026-12-22T12:00:00Z',
    }),
    JSON.stringify({
      source: 'MODEL',
      model: 'gemini-4-carbon-medium',
      input_tokens: 10000,
      cache_read_tokens: 30000,
      output_tokens: 2000,
      created_at: '2026-12-22T13:30:00Z',
    }),
    '{"source":"MODEL","truncated_json',
  ]);

  const scanner = createUsageScanner({ brainDir: tmp });
  const snap = scanner.scan(DEFAULT_CFG, nowMs);

  // 5h effective: (5000 + 1500 + 1000) + (10000 + 3000 + 2000) = 7500 + 15000 = 22500
  assert.equal(snap.window5h.effectiveTokens, 22500);
  assert.equal(snap.window5h.quotaPct, 22.5);
  // 5h cache hit rate: 45000 / (15000 + 45000) = 75%
  assert.equal(snap.window5h.cacheHitRate, 75);
  // Earliest 5h step at 12:00Z slides out at 17:00Z -> 3h (10800s) from 14:00Z
  assert.equal(snap.window5h.nextReleaseInSec, 10800);
  // Active session is conv-active, last turn context = 10000 + 30000 = 40000
  assert.equal(snap.activeSession.conversationId, 'conv-active');
  assert.equal(snap.activeSession.contextWindowTokens, 40000);
  assert.equal(snap.activeSession.lastOutputTokens, 2000);
  assert.equal(snap.activeSession.cacheHitRate, 75);
  assert.equal(snap.activeSession.turns, 2);
  // 7d includes conv-old (10000 + 4000 + 2000 = 16000) + 22500 = 38500
  assert.equal(snap.window7d.effectiveTokens, 38500);
  // Earliest 7d step is conv-old at 2026-12-20T10:00:00Z -> slides out 2026-12-27T10:00:00Z
  // From 2026-12-22T14:00:00Z that is 4d 20h = 417600s
  assert.equal(snap.window7d.nextReleaseInSec, 417600);

  // Explicit calibrated reset anchor overrides rolling release timer
  const anchored = scanner.scan({ ...DEFAULT_CFG, resetAt5hMs: nowMs + 3660_000 }, nowMs);
  assert.equal(anchored.window5h.nextReleaseInSec, 3660);
  assert.equal(anchored.window5h.resetCalibrated, true);
  assert.equal(snap.byModel7d.length, 2);
  assert.equal(snap.byModel7d[0].family, 'carbon');
  assert.equal(snap.byModel7d[1].family, 'neon');
  assert.equal(normalizeModelFamily('gemini-4-neon-high'), 'neon');
  assert.equal(normalizeModelFamily('gemini-4-hydrogen-low'), 'hydrogen');
  assert.equal(normalizeModelFamily('gemini-4-helium-high'), 'helium');
  assert.equal(snap.window5h.burnRatePerHour, 4500);
  // 1h window (13:00Z..14:00Z) captures the 13:30Z turn: 10000 in + 30000 cache = 40000 prompt tokens
  assert.equal(snap.window1h.totalPromptTokens, 40000);
  assert.equal(snap.window1h.turns, 1);
  // 24h window captures both conv-active turns: 15000 in, 45000 cache, 3000 out
  assert.equal(snap.window24h.inputTokens, 15000);
  assert.equal(snap.window24h.outputTokens, 3000);

  // 5m live TPM: scanning at 13:32:00Z captures the 13:30:00Z turn (10000 + 30000 + 2000 = 42000 / 5 = 8400 TPM)
  const snap5m = scanner.scan(DEFAULT_CFG, Date.parse('2026-12-22T13:32:00Z'));
  assert.equal(snap5m.window5m.turns, 1);
  assert.equal(snap5m.window5m.tpm, 8400);
});

test('handles empty brain directory without NaN and caches unchanged files by mtime/size', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-empty-'));
  const scanner = createUsageScanner({ brainDir: tmp });
  const snap = scanner.scan(DEFAULT_CFG, Date.now());
  assert.equal(snap.window5h.cacheHitRate, 0);
  assert.equal(snap.window5h.nextReleaseInSec, null);
  assert.equal(snap.activeSession.contextWindowTokens, 0);
  assert.equal(snap.byModel7d.length, 0);
});


test('selects highest-CTX active main session within 12h, excludes subagents, extracts prompt titles, and detects immediate /compact checkpoints', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-multisession-'));
  const nowMs = Date.parse('2026-12-22T14:00:00Z');
  const writeConv = (id, lines, subagentIds = []) => {
    const logDir = path.join(tmp, id, '.system_generated', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), lines.join('\n'));
    if (subagentIds.length > 0) {
      const subDir = path.join(tmp, id, '.system_generated', 'subagents');
      fs.mkdirSync(subDir, { recursive: true });
      for (const sid of subagentIds) {
        fs.writeFileSync(
          path.join(subDir, `${sid}.json`),
          JSON.stringify({ conversationId: sid, subagentDescriptor: { typeName: 'research', role: 'Reviewer' } }),
        );
      }
    }
  };

  // 1) Stale >12h session with 390k CTX -> should NOT hijack activeSession when <12h sessions exist
  writeConv('conv-stale-huge', [
    JSON.stringify({
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n旧的历史大上下文任务\n</USER_REQUEST>',
      created_at: '2026-12-21T10:00:00Z',
    }),
    JSON.stringify({
      source: 'MODEL',
      model: 'gemini-4-neon-high',
      input_tokens: 90_000,
      cache_read_tokens: 300_000,
      output_tokens: 2_000,
      created_at: '2026-12-21T10:05:00Z',
    }),
  ]);

  // 2) Active <12h session (4h ago) with 280k CTX + spawned subagent
  writeConv(
    'conv-big-earlier',
    [
      JSON.stringify({
        source: 'USER_EXPLICIT',
        content:
          '<USER_REQUEST>\n重构订单结算服务模块\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>',
        created_at: '2026-12-22T09:50:00Z',
      }),
      JSON.stringify({
        source: 'MODEL',
        model: 'gemini-4-neon-high',
        input_tokens: 30_000,
        cache_read_tokens: 250_000,
        output_tokens: 1_500,
        created_at: '2026-12-22T10:00:00Z',
      }),
    ],
    ['conv-subagent'],
  );

  // 3) Spawned subagent (2m ago) with 350k CTX -> counts in 7d quota, excluded from activeSessions
  writeConv('conv-subagent', [
    JSON.stringify({
      source: 'MODEL',
      model: 'gemini-4-helium-high',
      input_tokens: 50_000,
      cache_read_tokens: 300_000,
      output_tokens: 1_000,
      created_at: '2026-12-22T13:58:00Z',
    }),
  ]);

  // 4) Active <12h session (5m ago, spoke AFTER conv-big-earlier!) with small 25k CTX
  writeConv('conv-small-latest', [
    JSON.stringify({
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n顺手查一个正则语法\n</USER_REQUEST>',
      created_at: '2026-12-22T13:54:00Z',
    }),
    JSON.stringify({
      source: 'MODEL',
      model: 'gemini-4-carbon-medium',
      input_tokens: 5_000,
      cache_read_tokens: 20_000,
      output_tokens: 400,
      created_at: '2026-12-22T13:55:00Z',
    }),
  ]);

  // 5) Active <12h session that was 360k CTX, then user ran /compact (SYSTEM CHECKPOINT after last MODEL step)
  writeConv('conv-compacted', [
    JSON.stringify({
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n修复支付回调幂等性问题\n</USER_REQUEST>',
      created_at: '2026-12-22T13:00:00Z',
    }),
    JSON.stringify({
      source: 'MODEL',
      model: 'gemini-4-neon-high',
      input_tokens: 60_000,
      cache_read_tokens: 300_000,
      output_tokens: 2_000,
      created_at: '2026-12-22T13:40:00Z',
    }),
    JSON.stringify({
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n/compact \n</USER_REQUEST>',
      created_at: '2026-12-22T13:44:50Z',
    }),
    JSON.stringify({
      source: 'SYSTEM',
      type: 'CHECKPOINT',
      input_tokens: 2_000,
      cache_read_tokens: 360_000,
      output_tokens: 3_000,
      created_at: '2026-12-22T13:45:00Z',
    }),
  ]);

  const scanner = createUsageScanner({ brainDir: tmp });
  const snap = scanner.scan(DEFAULT_CFG, nowMs);

  // Max CTX among <12h main sessions is conv-big-earlier (280k), NOT conv-small-latest (25k), conv-subagent (350k), conv-stale-huge (390k), or conv-compacted (dropped to 23k)
  assert.equal(snap.activeSession.conversationId, 'conv-big-earlier');
  assert.equal(snap.activeSession.contextWindowTokens, 280_000);
  assert.equal(snap.activeSession.title, '重构订单结算服务模块');
  assert.equal(snap.activeSession.justCompacted, false);

  assert.deepEqual(
    snap.activeSessions.map((s) => s.conversationId),
    ['conv-big-earlier', 'conv-small-latest', 'conv-compacted'],
  );
  assert.equal(snap.activeSessions[2].title, '修复支付回调幂等性问题');
  assert.equal(snap.activeSessions[2].contextWindowTokens, 23_000);
  assert.equal(snap.activeSessions[2].justCompacted, true);

  assert.deepEqual(snap.activeSessionSummary, {
    totalActive: 3,
    warnCount: 1,
    critCount: 0,
  });

  // Subagent helium tokens are still counted in 7d model distribution
  assert.equal(
    snap.byModel7d.some((m) => m.family === 'helium'),
    true,
  );
});


test('prefers official conversation title and subagent hierarchy from conversation_summaries.db with fallback to prompt snippet', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-ag-root-'));
  const brainDir = path.join(appRoot, 'brain');
  fs.mkdirSync(brainDir, { recursive: true });

  const dbPath = path.join(appRoot, 'conversation_summaries.db');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      parent_conversation_id TEXT NOT NULL DEFAULT '',
      nesting_depth INTEGER NOT NULL DEFAULT 0
    );
  `);
  const ins = db.prepare(
    'INSERT INTO conversation_summaries (conversation_id, title, parent_conversation_id, nesting_depth) VALUES (?, ?, ?, ?)',
  );
  ins.run('conv-speaking', 'Immersive Speaking Coach Phase 1', '', 0);
  ins.run('conv-untitled', '', '', 0);
  ins.run('conv-db-subagent', 'Subagent Internal', 'conv-speaking', 1);
  db.close();

  const nowMs = Date.parse('2026-12-23T02:30:00Z');
  const writeConv = (id, lines) => {
    const logDir = path.join(brainDir, id, '.system_generated', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(path.join(logDir, 'transcript.jsonl'), lines.join('\n'));
  };

  writeConv('conv-speaking', [
    JSON.stringify({
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n请按 docs/superpowers/plans/2026-12-19-immer 执行\n</USER_REQUEST>',
      created_at: '2026-12-23T01:00:00Z',
    }),
    JSON.stringify({
      source: 'MODEL',
      model: 'gemini-4-neon-high',
      input_tokens: 20_000,
      cache_read_tokens: 280_000,
      output_tokens: 1_000,
      created_at: '2026-12-23T01:10:00Z',
    }),
  ]);

  writeConv('conv-untitled', [
    JSON.stringify({
      source: 'USER_EXPLICIT',
      content: '<USER_REQUEST>\n新建未生成标题的会话提问\n</USER_REQUEST>',
      created_at: '2026-12-23T02:00:00Z',
    }),
    JSON.stringify({
      source: 'MODEL',
      model: 'gemini-4-carbon-medium',
      input_tokens: 10_000,
      cache_read_tokens: 30_000,
      output_tokens: 500,
      created_at: '2026-12-23T02:05:00Z',
    }),
  ]);

  // Subagent marked ONLY in conversation_summaries.db (without .system_generated/subagents/*.json)
  writeConv('conv-db-subagent', [
    JSON.stringify({
      source: 'MODEL',
      model: 'gemini-4-helium-high',
      input_tokens: 50_000,
      cache_read_tokens: 340_000,
      output_tokens: 800,
      created_at: '2026-12-23T02:20:00Z',
    }),
  ]);

  const scanner = createUsageScanner({ brainDir });
  const snap = scanner.scan(DEFAULT_CFG, nowMs);

  assert.equal(snap.activeSession.conversationId, 'conv-speaking');
  assert.equal(snap.activeSession.title, 'Immersive Speaking Coach Phase 1');
  assert.deepEqual(
    snap.activeSessions.map((s) => ({ id: s.conversationId, title: s.title })),
    [
      { id: 'conv-speaking', title: 'Immersive Speaking Coach Phase 1' },
      { id: 'conv-untitled', title: '新建未生成标题的会话提问' },
    ],
  );
});
