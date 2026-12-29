import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { createMultiProviderScanner } from './multi-scanner.mjs';
import {
  createCalibrationStore,
  PROVIDER_IDS,
  parseQuotaExhaustedError,
} from './calibration-store.mjs';

export const APP_URI = 'ui://usage-hud/app.html';

const RESOURCE_META = {
  ui: { prefersBorder: false },
  'com.google.antigravity/ui': { scrollable: false },
};

function formatCompactTokens(n) {
  const val = Number(n) || 0;
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1)}k`;
  return String(Math.round(val));
}

function formatSecShort(sec) {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return 'idle';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d${h}h`;
  if (h > 0) return `${h}h${m}m`;
  return `${Math.max(1, m)}m`;
}

function formatProviderBrief(label, pSnap, pCfg = {}) {
  if (!pSnap) return `${label}: —`;
  if (pSnap.monthlyQuota) {
    const mq = pSnap.monthlyQuota;
    return `${label} MO ${mq.usedPct}% (${mq.remainingPct}% left, ${formatSecShort(mq.nextReleaseInSec)}) · CTX ${formatCompactTokens(pSnap.activeSession.contextWindowTokens)}`;
  }
  if (pCfg.planMode === 'enterprise') {
    return `${label} 7d ${pSnap.window7d.quotaPct}% (${formatSecShort(pSnap.window7d.nextReleaseInSec)}) · CTX ${formatCompactTokens(pSnap.activeSession.contextWindowTokens)}`;
  }
  return `${label} 5h ${pSnap.window5h.quotaPct}% / 7d ${pSnap.window7d.quotaPct}% · CTX ${formatCompactTokens(pSnap.activeSession.contextWindowTokens)}`;
}

function formatSummaryText(snap, config = {}) {
  const provs = snap.providers || {};
  const pCfgs = config.providers || {};
  return [
    'Usage HUD',
    formatProviderBrief('Gemini', provs.gemini || snap, pCfgs.gemini || config),
    formatProviderBrief('Claude', provs.claude, pCfgs.claude),
    formatProviderBrief('Codex', provs.codex, pCfgs.codex),
  ].join(' | ');
}

function buildPreviewConfig(baseCfg, args = {}) {
  const target = PROVIDER_IDS.includes(args.provider)
    ? args.provider
    : PROVIDER_IDS.includes(args.activeProvider)
      ? args.activeProvider
      : baseCfg.activeProvider || 'gemini';

  const curTargetCfg = baseCfg.providers?.[target] || baseCfg;
  const patchedTarget = {
    ...curTargetCfg,
    ...(args.cacheWeight !== undefined && args.cacheWeight !== ''
      ? { cacheWeight: Number(args.cacheWeight) }
      : {}),
    ...(args.modelWeights && typeof args.modelWeights === 'object'
      ? { modelWeights: { ...(curTargetCfg.modelWeights || {}), ...args.modelWeights } }
      : {}),
  };

  return {
    ...baseCfg,
    providers: {
      ...(baseCfg.providers || {}),
      [target]: patchedTarget,
    },
  };
}

function extractUsageByProvider(snap) {
  const out = {};
  for (const pid of PROVIDER_IDS) {
    const ps = snap.providers?.[pid];
    if (ps) {
      out[pid] = {
        effective5h: ps.window5h.effectiveTokens,
        effective7d: ps.window7d.effectiveTokens,
      };
    }
  }
  return {
    effective5h: snap.window5h.effectiveTokens,
    effective7d: snap.window7d.effectiveTokens,
    providers: out,
  };
}

export function createHudMcpServer({
  brainDir,
  summariesDbPath,
  claudeDir,
  codexDir,
  dataDir,
  appHtmlPath,
}) {
  const scanner = createMultiProviderScanner({
    brainDir,
    summariesDbPath,
    claudeDir,
    codexDir,
    dataDir,
  });
  const calibrationStore = createCalibrationStore({ dataDir });

  const server = new Server(
    { name: 'usage-hud', version: '2.0.0' },
    { capabilities: { tools: {}, resources: {} } },
  );

  async function buildResult(warning = null) {
    await scanner.refresh();
    const config = calibrationStore.load();
    const snap = scanner.scan(config);
    const structuredContent = {
      ...snap,
      config,
      warning,
    };
    return {
      content: [{ type: 'text', text: formatSummaryText(snap, config) }],
      structuredContent,
    };
  }

  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: APP_URI,
        name: 'Usage HUD',
        description: 'Live Gemini, Claude & Codex token quota telemetry, reset countdown, and context HUD.',
        mimeType: 'text/html;profile=mcp-app',
        _meta: RESOURCE_META,
      },
    ],
  }));

  server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
    if (req.params.uri !== APP_URI) {
      throw new Error(`Unknown resource URI: ${req.params.uri}`);
    }
    const rawHtml = fs.readFileSync(appHtmlPath, 'utf8');
    const initialData = (await buildResult(null)).structuredContent;
    const safeJson = JSON.stringify(initialData).replace(/</g, '\\u003c');
    const bootstrapTag = `<script id="hud-init">window.__INITIAL_HUD_SNAPSHOT__=${safeJson};</script>`;
    const html = rawHtml.includes('</head>')
      ? rawHtml.replace('</head>', () => `${bootstrapTag}</head>`)
      : `${bootstrapTag}${rawHtml}`;
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text: html,
          _meta: RESOURCE_META,
        },
      ],
    };
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'open_usage_hud',
        title: 'Usage HUD',
        description:
          'Open the Tri-Provider Token Usage HUD panel monitoring Gemini (Antigravity), Claude Code, and OpenAI Codex quotas & session context (EN/ZH).',
        inputSchema: {
          type: 'object',
          properties: {
            provider: { type: 'string', enum: ['gemini', 'claude', 'codex'] },
          },
          additionalProperties: true,
        },
        _meta: {
          ui: {
            resourceUri: APP_URI,
            visibility: ['model', 'app'],
          },
          'com.google.antigravity/ui': {
            entrypoints: [
              { type: 'aux_pane', title: 'Usage HUD', hideFloatingComposer: true },
              { type: 'global', title: 'Usage HUD' },
            ],
          },
        },
      },
      {
        name: 'poll_usage',
        title: 'Poll Token Usage',
        description: 'App-only live refresh endpoint for Tri-Provider Token Usage HUD.',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: true,
        },
        _meta: {
          ui: { visibility: ['app'] },
        },
      },
      {
        name: 'update_calibration',
        title: 'Update Quota Calibration',
        description: 'App-only endpoint to calibrate per-provider 5h/7d limits, reset timers, mini bar layout, or language.',
        inputSchema: {
          type: 'object',
          properties: {
            lang: { type: 'string', enum: ['en', 'zh'] },
            provider: { type: 'string', enum: ['gemini', 'claude', 'codex'] },
            activeProvider: { type: 'string', enum: ['gemini', 'claude', 'codex'] },
            enabledProviders: { type: 'array', items: { type: 'string' } },
            miniBarExpanded: { type: 'boolean' },
            miniBarShowReset: { type: 'boolean' },
            miniBarItems: { type: 'array', items: { type: 'string' } },
            planMode: { type: 'string', enum: ['enterprise', 'consumer'] },
            officialPct5h: { type: 'number' },
            officialPct7d: { type: 'number' },
            resetIn5h: { type: 'string' },
            resetIn7d: { type: 'string' },
            limit5h: { type: 'number' },
            limit7d: { type: 'number' },
            cacheWeight: { type: 'number' },
            modelWeights: { type: 'object' },
            cycleStart7dMs: { type: 'number' },
            markExhausted: { type: 'boolean' },
            exhaustedErrorText: { type: 'string' },
            resetDefaults: { type: 'boolean' },
          },
          additionalProperties: true,
        },
        _meta: {
          ui: { visibility: ['app'] },
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args = {} } = req.params;
    if (name === 'open_usage_hud') {
      if (PROVIDER_IDS.includes(args.provider)) {
        calibrationStore.update({ activeProvider: args.provider });
      }
      return await buildResult(null);
    }

    if (name === 'poll_usage') {
      return await buildResult(null);
    }

    if (name === 'update_calibration') {
      await scanner.refresh();
      const baseCfg = calibrationStore.load();
      const previewCfg = buildPreviewConfig(baseCfg, args);
      const targetPid = PROVIDER_IDS.includes(args.provider)
        ? args.provider
        : PROVIDER_IDS.includes(args.activeProvider)
          ? args.activeProvider
          : baseCfg.activeProvider || 'gemini';
      let patchArgs = args;
      if (args.markExhausted && typeof args.exhaustedErrorText === 'string') {
        const parsed = parseQuotaExhaustedError(args.exhaustedErrorText);
        if (parsed.exhaustedAtMs) {
          const histCfg = {
            ...previewCfg,
            providers: {
              ...previewCfg.providers,
              [targetPid]: { ...previewCfg.providers[targetPid], cycleStart7dMs: null, resetAt7dMs: null },
            },
          };
          const histSnap = scanner.scan(histCfg, parsed.exhaustedAtMs);
          const eff7 = histSnap.providers?.[targetPid]?.window7d?.effectiveTokens || 0;
          if (eff7 > 0) {
            patchArgs = { ...args, exhaustedEffective7d: eff7 };
          }
        }
      }
      const preSnap = scanner.scan(previewCfg);
      const { warning } = calibrationStore.update(patchArgs, extractUsageByProvider(preSnap));
      return await buildResult(warning);
    }

    throw new Error(`Unknown tool: ${name}`);
  });

  return server;
}

function parseCliFlag(prefix) {
  const match = process.argv.slice(2).find((arg) => arg.startsWith(`${prefix}=`));
  return match ? match.slice(prefix.length + 1) : null;
}

function safeRealpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && safeRealpath(process.argv[1]) === safeRealpath(currentFile)) {
  const home = os.homedir();
  const brainDir =
    parseCliFlag('--brain_dir') ||
    process.env.USAGE_HUD_BRAIN_DIR ||
    path.join(home, '.gemini', 'antigravity', 'brain');
  const claudeDir =
    parseCliFlag('--claude_dir') ||
    process.env.USAGE_HUD_CLAUDE_DIR ||
    path.join(home, '.claude');
  const codexDir =
    parseCliFlag('--codex_dir') ||
    process.env.USAGE_HUD_CODEX_DIR ||
    path.join(home, '.codex');
  const dataDir =
    parseCliFlag('--data_dir') ||
    process.env.USAGE_HUD_DATA_DIR ||
    path.join(home, '.gemini', 'config', 'plugins', 'usage-hud', '.data');
  const appHtmlPath =
    parseCliFlag('--app_html') ||
    process.env.USAGE_HUD_APP_HTML ||
    path.join(path.dirname(currentFile), '..', 'dist', 'app.html');

  if (process.argv.includes('--json')) {
    const scanner = createMultiProviderScanner({ brainDir, claudeDir, codexDir, dataDir });
    const store = createCalibrationStore({ dataDir });
    await scanner.refresh();
    const cfg = store.load();
    const snap = scanner.scan(cfg);
    process.stdout.write(`${JSON.stringify({ ...snap, config: cfg, warning: null })}\n`);
    process.exit(0);
  }

  if (process.argv.includes('--watch')) {
    const scanner = createMultiProviderScanner({ brainDir, claudeDir, codexDir, dataDir });
    const store = createCalibrationStore({ dataDir });
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    let initialized = false;
    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!initialized) {
        initialized = true;
        await scanner.refresh();
      } else if (!scanner.hasFreshExternalCache()) {
        void scanner.refresh();
      }
      let warning = null;
      if (msg.op === 'update' && msg.args && typeof msg.args === 'object') {
        const baseCfg = store.load();
        const previewCfg = buildPreviewConfig(baseCfg, msg.args);
        const pre = scanner.scan(previewCfg);
        const res = store.update(msg.args, extractUsageByProvider(pre));
        warning = res.warning;
      }
      const cfg = store.load();
      const snap = scanner.scan(cfg);
      process.stdout.write(
        `${JSON.stringify({ id: msg.id ?? null, data: { ...snap, config: cfg, warning } })}\n`,
      );
    }
    process.exit(0);
  } else {
    const srv = createHudMcpServer({ brainDir, claudeDir, codexDir, dataDir, appHtmlPath });
    const transport = new StdioServerTransport();
    await srv.connect(transport);
  }
}
