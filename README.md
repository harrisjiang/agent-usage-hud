# Agent Usage HUD (`agent-usage-hud`)

Unified, read-only local token quota, throughput, and context-window telemetry HUD for **Google Antigravity (Gemini)**, **Claude Code**, and **OpenAI Codex** — packaged as an **Antigravity Plugin** (MCP App + bundled skill + WCAG AA `Prism HUD` themes) and a **native macOS floating bottom status bar**.

English | [中文说明](#中文说明)

---

## Highlights

- **Tri-Provider Local Telemetry (`GEMINI` · `CLAUDE` · `CODEX`)**
  - **Gemini (Antigravity)**: Scans `~/.gemini/antigravity/brain/*/transcript.jsonl` + `conversation_summaries.db` (official sidebar titles, subagent filtering, instant `/compact` checkpoint drop, 7D rolling quota & 5m live TPM).
  - **Claude Code & Claude Desktop**: Scans `~/.claude/projects/**/*.jsonl` + `~/.claude/sessions/*.json` (`message.id` streaming deduplication, `5H + 7D` windows, `custom-title`, 7d API-equivalent cost, `compact_boundary` detection), and merges official server plan utilization from `~/Library/Application Support/Claude/plan-usage-history.json` & `~/.claude.json` (`cachedUsageUtilization`) plus post-snapshot local deltas.
  - **OpenAI Codex**: Scans `~/.codex/state_5.sqlite` + `sessions/` & `archived_sessions/` (`rate_limits.primary/secondary` official server `%` + `resets_at` with local `5H + 7D` fallback, `cached_input_tokens` deduplication), and queries the local `codex app-server` (`account/rateLimits/read`, 90s cached) for Enterprise `Monthly Remaining %` + credit balance (`individualLimit`).
- **Two-Stage Native macOS Bottom Status Bar (`usage-hud-bar`)**
  - **Mini Mode (Default)**: Ultra-compact quota percentages only (`GEM ●7D 22% │ CLD ●5H 12% ●7D 18% │ CDX ●5H 4% ●7D 8% │ ◂`) with independent status dots (`ice` / `warn` / `crit`).
  - **Expanded Long-Bar Mode**: Click `◂` to expand leftward in place and reveal per-provider metrics (`5h`, `7d`, `ctx`, `tpm`, `24h`, `hit`, and reset countdowns).
  - **Section-Targeted Popover**: Click `GEM`, `CLD`, or `CDX` to open or switch the interactive HUD directly to that provider's tab; right-click to toggle metrics, visible providers, or screen docking.
- **Native Antigravity Plugin Bundle (`usage-hud`)**
  - Mounts in the **Right Side Pane** (`+ → Usage HUD`), **Left Global Sidebar** (`Usage HUD`), and inline via MCP tool `open_usage_hud`.
  - Ships a bundled `usage-hud` Agent Skill and paired Dark/Light **Prism HUD** UI themes (verified against WCAG AA contrast ratios).
  - Bilingual UI (`EN` / `中文`) and 1-click official quota `%` calibration persisted in `${PLUGIN_DATA}/calibration.json`.

---

## Prerequisites

- **Node.js `>= 22.5.0`** (uses built-in `node:sqlite` for read-only conversation metadata queries).
- **Antigravity Desktop / CLI** (for the MCP App panel, skill, and `Prism HUD` themes).
- **macOS with `/usr/bin/swiftc`** *(optional, macOS only)* — Xcode Command Line Tools (`xcode-select --install`) to compile the native `AppKit` + `WebKit` bottom floating status bar during `npm run deploy`. On Linux/Windows or systems without `swiftc`, the MCP App plugin still builds and deploys cleanly.

---

## Installation & Quick Start

```bash
# 1. Clone the repository
git clone https://github.com/harrisjiang/agent-usage-hud.git
cd agent-usage-hud

# 2. Install build dependencies
npm install

# 3. Build & deploy plugin to ~/.gemini/config/plugins/usage-hud
npm run deploy
```

### Using in Antigravity

1. **Side Pane / Sidebar**: Click `+` in the Antigravity right side pane header → **Usage HUD** (or click **Usage HUD** in the left sidebar).
2. **Agent Prompt**: Ask Antigravity *"Open Usage HUD to check Gemini, Claude, and Codex token quotas"*.
3. **Optional Theme**: Open Antigravity **Customizations → Plugins → Usage HUD** (or **Settings → Appearance → Preset**) to apply the bundled **Prism HUD** Dark/Light theme.
4. **Hot Reloading Updates**: If you re-run `npm run deploy` while Antigravity is already running, reload the `usage-hud_hud` server in **Settings → MCP Servers**.

### Managing the macOS Floating Status Bar

```bash
npm run bar:start         # Start floating bottom bar daemon
npm run bar:status        # Check running PID & autostart state
npm run bar:restart       # Restart after deploying updates
npm run bar:stop          # Stop daemon
npm run bar:autostart:on  # Enable macOS login auto-start (LaunchAgent) & start immediately
npm run bar:autostart:off # Disable macOS login auto-start
```

### CLI JSON Snapshot

```bash
node ~/.gemini/config/plugins/usage-hud/bin/server.mjs --json
```

---

## Repository Structure

```text
agent-usage-hud/
├── src/
│   ├── server.mjs                 # MCP server (open_usage_hud, poll_usage, update_calibration, --json, --watch)
│   ├── multi-scanner.mjs          # Orchestrates Gemini, Claude & Codex scanners
│   ├── usage-scanner.mjs          # Antigravity (Gemini) transcript + SQLite summaries scanner
│   ├── window-aggregator.mjs      # Shared rolling-window & 12h max-CTX session aggregator
│   ├── calibration-store.mjs      # Persistent per-provider calibration & mini-bar config (v1 -> v2 migration)
│   ├── providers/
│   │   ├── claude-scanner.mjs     # Claude Code JSONL + sessions scanner
│   │   └── codex-scanner.mjs      # OpenAI Codex rollout JSONL + state_5.sqlite scanner
│   ├── ui/
│   │   ├── template.html          # Monochrome high-tech HUD layout & styles
│   │   └── app.mjs                # MCP App client, 3-provider tabs, gauges & settings drawer
│   └── macos/
│       └── UsageHudBar.swift      # Native AppKit + WebKit 3-zone expandable macOS status bar
├── plugin/                        # Antigravity plugin manifest, mcp_config.json, skill, logo & WCAG AA themes
├── scripts/
│   ├── build-and-deploy.mjs       # Bundles standalone server + single-file HTML, compiles Swift bar, deploys plugin
│   └── hud-bar.sh                 # macOS status bar daemon manager (start | stop | restart | status)
├── tests/                         # Node test suite (scanner, calibration, MCP server, bundle & Swift bar)
└── docs/
    └── ARCHITECTURE.md            # Data sources, token math, calibration schema & UI architecture
```

---

## Development & Verification

```bash
# Run unit tests, bundle integrity checks, WCAG contrast verification & Swift bar self-test
npm test

# Build to a custom directory without touching ~/.gemini/config/plugins/usage-hud
node scripts/build-and-deploy.mjs --out_dir=/tmp/usage-hud-preview
```

---

## Privacy & Security

- **Strictly Local & Read-Only**: Reads local transcript logs and SQLite metadata in read-only mode.
- **Zero Credential Access**: Never reads `~/.codex/auth.json`, `~/.gemini/config/config.json`, environment API keys, or keychain items, and makes zero external network requests.

---

## 中文说明

`agent-usage-hud` 是面向 **Antigravity (Gemini)**、**Claude Code** 与 **OpenAI Codex** 的三合一本地 Token 额度、吞吐率（TPM）与会话上下文（CTX）监控插件，同时提供 **Antigravity 原生侧边栏/全局面板（MCP App）** 与 **macOS 底部可展开悬浮状态条**。

### 快速安装

```bash
git clone https://github.com/harrisjiang/agent-usage-hud.git
cd agent-usage-hud
npm install
npm run deploy
```

- **打开面板**：在 Antigravity 右侧面板点击 `+ → Usage HUD`，或直接对 Agent 说「打开 Usage HUD 查看当前 Token 额度占比和会话上下文」。
- **macOS 底部迷你状态条**：运行 `npm run bar:start` 启动（或运行 `npm run bar:autostart:on` 开启开机自启并立即启动）；默认以极简模式显示三平台核心配额百分比，点击右侧 `◂` 可向左展开完整监控项，点击 `GEM` / `CLD` / `CDX` 直接跳转对应详情页，右键可自定义显示指标与停靠位置。
- **一键校准与中英切换**：展开面板底部 **Calibration & Parameters（校准与参数设置）** 抽屉即可切换 `EN / 中文`，或输入官方页面当前百分比一键反推个人真实额度上限。

---

## License

[MIT](./LICENSE) © harrisjiang
