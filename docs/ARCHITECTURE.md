# Architecture & Telemetry Specification

`agent-usage-hud` monitors local usage logs across **Gemini (Antigravity)**, **Claude Code**, and **OpenAI Codex** in read-only mode, serving both an **Antigravity MCP App** (`ui://usage-hud/app.html`) and a **native macOS expandable floating status bar** (`usage-hud-bar`).

---

## 1. Design Principles & Privacy Boundaries

- **100% Local & Read-Only**: Scans local transcript JSONL files and read-only SQLite catalogs (`node:sqlite`). Never calls remote cloud billing APIs, never reads OAuth/API credentials (`~/.codex/auth.json`, `~/.gemini/config/config.json`, or macOS Keychain), and never injects code into host processes.
- **Incremental Memoization**: Every scanner caches parsed turn summaries by `(filePath, mtimeMs, size)` so 4-second live polling incurs near-zero CPU and disk overhead.
- **Subagent-Aware Session Ranking**: Spawned subagent transcripts still count toward rolling quota (`5h` / `7d`) and live throughput (`5m TPM`), while `MAX CTX SESSION` and `ACTIVE SESSIONS (12H)` rank only top-level user conversations by `contextWindowTokens` descending.

---

## 2. Provider Data Sources & Token Normalization

All three scanners emit a unified `ProviderSnapshot` structure (`window5m`, `window1h`, `window5h`, `window24h`, `window7d`, `activeSession`, `activeSessions`, `activeSessionSummary`, `byModel7d`, `byType5h`, plus provider-specific metadata).

### 2.1 Gemini — Antigravity (`src/usage-scanner.mjs`)
- **Default root**: `~/.gemini/antigravity/brain`
- **Sources**:
  - `* /.system_generated/logs/transcript.jsonl` (`MODEL` steps and post-turn `SYSTEM` `CHECKPOINT` steps)
  - `conversation_summaries.db` (official sidebar titles via read-only `node:sqlite`, falling back to cleaned `<USER_REQUEST>` prompt snippets)
  - `* /.system_generated/subagents/*.json` & `nesting_depth > 0` (subagent exclusion from active session lists)
- **Compaction detection**: Detects a trailing `SYSTEM` `CHECKPOINT` step after the latest `MODEL` step, immediately dropping reported `contextWindowTokens` to `Math.min(prevCtx, 20_000 + checkpoint.output_tokens)` and setting `justCompacted = true`.
- **Model families**: `neon`, `carbon`, `helium`, `hydrogen`, `other`.
- **Default plan**: `enterprise` (`7D` rolling window default cap `250M`, context thresholds warn `>= 220k`, crit `>= 340k`).

### 2.2 Claude Code & Claude Desktop (`src/providers/claude-scanner.mjs`)
- **Default roots**: `~/.claude`, `~/.claude.json`, and `~/Library/Application Support/Claude/plan-usage-history.json`
- **Sources**:
  - `projects/**/*.jsonl` (excluding `/subagents/` files and `isSidechain === true` from active session lists while preserving their quota tokens)
  - `sessions/*.json` (`sessionId -> name` enrichment, combined with `custom-title` / `agent-name` records)
  - Official server plan utilization snapshots from `~/Library/Application Support/Claude/plan-usage-history.json` (`fh` / `sd` covering Claude Desktop Chats, Cowork, and Claude Code) and `~/.claude.json` (`cachedUsageUtilization.utilization.{five_hour,seven_day}` with `resets_at`), plus incremental local Claude Code turns recorded after the latest snapshot timestamp.
- **Streaming deduplication**: Claude writes multiple streaming `type: "assistant"` lines sharing one `message.id`; the scanner keeps only the final occurrence per `message.id` so tokens are never overcounted.
- **Token mapping**:
  - `freshInputTokens = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0)`
  - `cacheReadTokens = usage.cache_read_input_tokens || 0`
  - `outputTokens = usage.output_tokens || 0`
  - `contextWindowTokens = freshInputTokens + cacheReadTokens` (`contextRef: 200_000`, warn `>= 150k`, crit `>= 185k`)
- **Compaction & cost**: Recognizes `type: "system"` with `subtype === "compact_boundary"` (`justCompacted = true`, capped at `<= 25k`) and sums `cost-state` (`totalCostUSD`) across sessions active in the last 7 days (`costUsd7d`).
- **Model families**: `opus`, `sonnet`, `haiku`, `other`.

### 2.3 OpenAI Codex (`src/providers/codex-scanner.mjs`)
- **Default root**: `~/.codex`
- **Sources**:
  - `state_5.sqlite` (`threads` table via read-only `node:sqlite`, memoized by DB + `-wal` stats; excludes child threads with non-empty `attached_thread_parent_id` from active session lists)
  - `sessions/**/*.jsonl` and `archived_sessions/**/*.jsonl`
- **Deduplication & token math**:
  - Deduplicates consecutive `token_count` events whose `total_token_usage.total_tokens` did not advance.
  - Because Codex `last_token_usage.input_tokens` already includes `cached_input_tokens`, fresh input is computed without double-counting:
    - `cacheReadTokens = last.cached_input_tokens || 0`
    - `freshInputTokens = Math.max(0, (last.input_tokens || 0) - cacheReadTokens) + (last.cache_write_input_tokens || 0)`
    - `outputTokens = last.output_tokens || 0`
    - `contextWindowTokens = last.input_tokens || 0` (`contextRef: 258_400`, warn `>= 160k`, crit `>= 220k`)
- **Official rate-limit & Enterprise Monthly Quota override**:
  - Queries the official local `codex app-server` (`account/rateLimits/read`, cached in `${PLUGIN_DATA}/codex-rate-limits.json` with a 90s TTL, without reading `~/.codex/auth.json`) alongside rollout `rate_limits` events.
  - When Enterprise `individualLimit` (`monthlyQuota`) is present, surfaces official monthly used `%` (`MO 4%` in outer status bars/tabs) and `Monthly Remaining %` + exact credit balance (`used / limit credits` and `resetsAt`) inside the Codex detail view.
  - When `primary.used_percent` (`5h`) or `secondary.used_percent` (`7d`) are present, overrides `window5h` / `window7d` (`official: true`) and falls back to local weighted token budgets when absent.

---

## 3. Shared Calibration Store v2 (`src/calibration-store.mjs`)

Persisted at `${PLUGIN_DATA}/calibration.json` (with automatic v1 -> v2 migration):

- Top-level fields:
  - `lang`: `'en' | 'zh'`
  - `activeProvider`: `'gemini' | 'claude' | 'codex'`
  - `enabledProviders`: non-empty subset of `['gemini', 'claude', 'codex']`
  - `miniBarExpanded`: `boolean` (`false` = compact quota-% Mini Mode; `true` = Expanded Long-Bar Mode)
  - `miniBarShowReset`: `boolean` (shows reset countdowns inside Expanded Long-Bar Mode)
  - `providers`: per-provider `{ planMode, limit5h, limit7d, calibrated5h, calibrated7d, resetAt5hMs, resetAt7dMs, cacheWeight, modelWeights, miniBarItems }`
- **1-Click Official `%` Calibration**: Entering the current percentage shown in an official usage page derives `limit = effectiveTokens / (officialPct / 100)` and stores optional reset countdowns (`resetIn5h` / `resetIn7d`).

---

## 4. Surfaces & Build Pipeline

1. **MCP Server (`src/server.mjs`)**:
   - Exposes `open_usage_hud` (`aux_pane` + `global` entrypoints + model/app visibility) and app-only tools `poll_usage` and `update_calibration` (`visibility: ["app"]`).
   - Supports `--json` (one-shot JSON snapshot) and `--watch` (newline-delimited JSON RPC stream used by the native macOS bar).
2. **Single-File MCP App (`src/ui/template.html` + `src/ui/app.mjs`)**:
   - Bundled with `esbuild` into a CSP-clean (`default-src 'none'` compatible) standalone `dist/app.html` with server-hydrated `window.__INITIAL_HUD_SNAPSHOT__` for zero-flicker initial paint.
3. **Native macOS Floating Status Bar (`src/macos/UsageHudBar.swift`)**:
   - Compiled with `/usr/bin/swiftc` (`AppKit` + `WebKit`) during `npm run deploy` on macOS.
   - Renders independent hit zones (`GEM │ CLD │ CDX │ ◂/▸`), per-metric vector status lights (`ice` / `warn` / `crit`), right-edge-anchored leftward expansion, and right-click context menus synchronized with `calibration.json`.
