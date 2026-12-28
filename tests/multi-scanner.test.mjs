import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMultiProviderScanner } from '../src/multi-scanner.mjs';
import { createClaudeScanner } from '../src/providers/claude-scanner.mjs';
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

test('reads Claude Desktop plan-usage-history.json and .claude.json cachedUsageUtilization, adds post-snapshot local turns, and expires stale samples', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-claude-official-'));
  const claudeDir = path.join(root, '.claude');
  const desktopDir = path.join(root, 'Library', 'Application Support', 'Claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  fs.mkdirSync(desktopDir, { recursive: true });

  const nowMs = Date.parse('2026-12-26T16:00:00Z');
  const sampleTsMs = Date.parse('2026-12-26T12:00:00Z'); // 4h ago (inside 5h window)

  // Case 1: Only Claude Desktop plan-usage-history.json exists (zero local Claude Code projects!)
  fs.writeFileSync(
    path.join(desktopDir, 'plan-usage-history.json'),
    JSON.stringify({
      version: 2,
      samples: [
        { t: sampleTsMs - 86400_000, org: 'org-1', u: { fh: 0, sd: 6 } },
        { t: sampleTsMs, org: 'org-1', u: { fh: 3, sd: 7, xu: 100 } },
      ],
    }),
  );

  const scanner = createClaudeScanner({ claudeDir });
  const snapDesktopOnly = scanner.scan({}, nowMs);
  assert.equal(snapDesktopOnly.window5h.quotaPct, 3);
  assert.equal(snapDesktopOnly.window5h.official, true);
  assert.equal(snapDesktopOnly.window7d.quotaPct, 7);
  assert.equal(snapDesktopOnly.window7d.official, true);

  // Case 2: Local Claude Code turn AFTER sampleTsMs adds incremental delta on top of official 3%
  const projDir = path.join(claudeDir, 'projects', '-Users-test-app');
  fs.mkdirSync(projDir, { recursive: true });
  fs.writeFileSync(
    path.join(projDir, 'sess-1.jsonl'),
    [
      // Turn BEFORE sampleTsMs (already counted inside official fh=3% / sd=7%) -> must NOT be double-added
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-26T11:30:00Z',
        message: {
          id: 'msg_before',
          model: 'claude-opus-5-5',
          usage: {
            input_tokens: 400_000,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 100_000,
          },
        },
      }),
      // Turn AFTER sampleTsMs: 500_000 effective tokens = +10% of 5_000_000 5h default limit
      JSON.stringify({
        type: 'assistant',
        timestamp: '2026-12-26T13:00:00Z',
        message: {
          id: 'msg_after',
          model: 'claude-opus-5-5',
          usage: {
            input_tokens: 400_000,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 100_000,
          },
        },
      }),
    ].join('\n'),
  );

  const snapWithDelta = scanner.scan({}, nowMs);
  assert.equal(snapWithDelta.window5h.quotaPct, 13);
  assert.equal(snapWithDelta.window5h.official, true);
  // 7d delta = 500_000 / 45_000_000 = 1.11% -> 7 + 1.11 = 8.1%
  assert.equal(snapWithDelta.window7d.quotaPct, 8.1);
  assert.equal(snapWithDelta.window7d.official, true);

  // Case 3: Newer .claude.json cachedUsageUtilization overrides older plan-usage-history.json and supplies resets_at
  fs.writeFileSync(
    claudeJsonPath,
    JSON.stringify({
      cachedUsageUtilization: {
        fetchedAtMs: Date.parse('2026-12-26T15:00:00Z'),
        utilization: {
          five_hour: {
            utilization: 18,
            utilization_precise: 18.4,
            resets_at: '2026-12-26T18:00:00Z', // +7200s from nowMs
          },
          seven_day: {
            utilization: 24,
            utilization_precise: 24.2,
            resets_at: '2026-12-28T16:00:00Z', // +172800s from nowMs
          },
        },
      },
    }),
  );

  const snapClaudeJson = scanner.scan({}, nowMs);
  assert.equal(snapClaudeJson.window5h.quotaPct, 18.4);
  assert.equal(snapClaudeJson.window5h.official, true);
  assert.equal(snapClaudeJson.window5h.nextReleaseInSec, 7200);
  assert.equal(snapClaudeJson.window5h.resetCalibrated, true);
  assert.equal(snapClaudeJson.window7d.quotaPct, 24.2);
  assert.equal(snapClaudeJson.window7d.nextReleaseInSec, 172800);

  // Case 4: Advance time +6h so both 5h official sources expire -> falls back cleanly to local 5h (0%) while 7d stays valid
  const futureMs = Date.parse('2026-12-26T22:00:00Z');
  const snapExpired5h = scanner.scan({}, futureMs);
  assert.equal(snapExpired5h.window5h.official, false);
  assert.equal(snapExpired5h.window5h.quotaPct, 0);
  assert.equal(snapExpired5h.window7d.official, true);
  assert.equal(snapExpired5h.window7d.quotaPct, 24.2);
});

test('fetches Codex Enterprise monthly individualLimit via app-server RPC, caches in dataDir, and exposes usedPct + remainingPct', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-codex-monthly-'));
  const brainDir = path.join(root, 'brain');
  const claudeDir = path.join(root, 'claude');
  const codexDir = path.join(root, 'codex');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(codexDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const nowMs = Date.parse('2026-12-28T00:00:00Z');
  const resetsAtSec = Math.floor((nowMs + 4 * 86400_000) / 1000); // +345600s

  // Create a lightweight mock `codex` executable handling `app-server` JSON-RPC over stdio
  const mockCodexBin = path.join(root, 'mock-codex.mjs');
  const counterFile = path.join(root, 'rpc-calls.txt');
  fs.writeFileSync(
    mockCodexBin,
    [
      `#!${process.execPath}`,
      `import fs from 'node:fs';`,
      `import readline from 'node:readline';`,
      `fs.appendFileSync(${JSON.stringify(counterFile)}, '1\\n');`,
      `const rl = readline.createInterface({ input: process.stdin });`,
      `rl.on('line', (line) => {`,
      `  const msg = JSON.parse(line);`,
      `  if (msg.method === 'initialize') {`,
      `    process.stdout.write(JSON.stringify({ id: msg.id, result: { userAgent: 'mock' } }) + '\\n');`,
      `  } else if (msg.method === 'account/rateLimits/read') {`,
      `    process.stdout.write(JSON.stringify({`,
      `      id: msg.id,`,
      `      result: {`,
      `        rateLimits: {`,
      `          limitId: 'codex',`,
      `          primary: null,`,
      `          secondary: null,`,
      `          individualLimit: {`,
      `            unit: 'credit',`,
      `            limit: '18750',`,
      `            used: '834.566176',`,
      `            remainingPercent: 96,`,
      `            resetsAt: ${resetsAtSec}`,
      `          },`,
      `          planType: 'enterprise'`,
      `        }`,
      `      }`,
      `    }) + '\\n');`,
      `  }`,
      `});`,
    ].join('\n'),
    { mode: 0o755 },
  );

  const multi = createMultiProviderScanner({
    brainDir,
    claudeDir,
    codexDir,
    dataDir,
    codexAppServerBin: mockCodexBin,
  });

  await multi.refresh(nowMs);
  const cfg = createCalibrationStore({ dataDir }).load();
  const snap = multi.scan(cfg, nowMs);
  const mq = snap.providers.codex.monthlyQuota;

  assert.ok(mq, 'Expected monthlyQuota on codex snapshot');
  assert.equal(mq.official, true);
  assert.equal(mq.unit, 'credit');
  assert.equal(mq.limit, 18750);
  assert.equal(mq.used, 834.6);
  assert.equal(mq.usedPct, 4.5);
  assert.equal(mq.usedPctInt, 4);
  assert.equal(mq.remainingPct, 96);
  assert.equal(mq.nextReleaseInSec, 345600);
  assert.equal(mq.resetCalibrated, true);

  // Cache file lives in dataDir (keeping codexDir untouched!) and prevents redundant RPC within TTL
  assert.equal(fs.existsSync(path.join(dataDir, 'codex-rate-limits.json')), true);
  assert.equal(fs.readdirSync(codexDir).length, 0);
  await multi.refresh(nowMs + 10_000);
  const callLines = fs.readFileSync(counterFile, 'utf8').trim().split('\n');
  assert.equal(callLines.length, 1);
});
