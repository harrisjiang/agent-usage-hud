---
name: usage-hud
description: Open and manage the Tri-Provider Agent Usage HUD (Gemini/Antigravity, Claude Code, OpenAI Codex) and native macOS bottom status bar. Use when the user asks to check token quota percentages, 5h/7d reset countdowns, active session context window size (CTX), live 5m TPM, cache hit rate, 7d model share, or to start, stop, restart, or inspect the macOS floating status bar.
---

# Usage HUD (`usage-hud`)

`usage-hud` provides unified, read-only local token telemetry across **Gemini (Antigravity)**, **Claude Code**, and **OpenAI Codex** as both an interactive Antigravity MCP App and a native macOS bottom mini status bar.

## 1. Opening the Interactive HUD

Call the `open_usage_hud` MCP tool on server `usage-hud_hud`:

- Default active provider: `{}`
- Target a specific provider tab directly:
  - `{"provider": "gemini"}`
  - `{"provider": "claude"}`
  - `{"provider": "codex"}`

The tool opens or updates the **Usage HUD** panel in the right side pane (and returns a compact text summary of all three providers' 5h/7d quota percentages, reset countdowns, and max-CTX active sessions).

> Note: `poll_usage` and `update_calibration` are app-only UI endpoints (`visibility: ["app"]`). Users can calibrate official quota percentages, adjust 5h/7d budgets, switch `EN` / `中文`, or customize Long-Bar metrics directly inside the HUD's **Calibration & Parameters** drawer.

## 2. Managing the macOS Floating Bottom Bar

On macOS, the plugin ships a compiled `AppKit` + `WebKit` bottom status bar managed by `hud-bar`:

```bash
~/.gemini/config/plugins/usage-hud/bin/hud-bar status
~/.gemini/config/plugins/usage-hud/bin/hud-bar start
~/.gemini/config/plugins/usage-hud/bin/hud-bar restart
~/.gemini/config/plugins/usage-hud/bin/hud-bar stop
~/.gemini/config/plugins/usage-hud/bin/hud-bar enable-autostart
~/.gemini/config/plugins/usage-hud/bin/hud-bar disable-autostart
```

- **Mini Mode (default)**: Displays compact quota percentages (`GEM`, `CLD`, `CDX`) with per-metric status lights (`ice` / `warn` / `crit`).
- **Expanded Long-Bar Mode**: Click `◂` on the right edge of the bar to expand leftward and reveal configured metrics (`5h`, `7d`, `ctx`, `tpm`, `24h`, `hit`, plus reset countdowns).
- **Provider Drill-Down**: Click `GEM`, `CLD`, or `CDX` on the bar to open the popover directly on that provider's tab, or right-click the bar to toggle metrics and docking position.

## 3. CLI Snapshot Inspection

When you only need raw JSON telemetry in a shell pipeline without opening a UI view:

```bash
node ~/.gemini/config/plugins/usage-hud/bin/server.mjs --json
```
