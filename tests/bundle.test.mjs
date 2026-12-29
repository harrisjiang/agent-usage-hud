import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('builds self-contained plugin bundle with valid manifest, CSP-clean HTML, WCAG AA themes, and working standalone stdio binary', async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-plugin-build-'));
  execFileSync(process.execPath, ['scripts/build-and-deploy.mjs', `--out_dir=${outDir}`], {
    cwd: PROJECT_DIR,
    stdio: 'pipe',
  });

  const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'plugin.json'), 'utf8'));
  assert.equal(manifest.name, 'usage-hud');
  assert.equal(manifest.version, '2.0.0');
  assert.equal(manifest.repository, 'https://github.com/harrisjiang/agent-usage-hud');
  assert.equal(fs.existsSync(path.join(outDir, 'node_modules')), false);
  assert.equal(fs.existsSync(path.join(outDir, 'bin', 'server.mjs')), true);
  assert.equal(fs.existsSync(path.join(outDir, 'skills', 'usage-hud', 'SKILL.md')), true);
  const deployedReadme = fs.readFileSync(path.join(outDir, 'README.md'), 'utf8');
  assert.equal(deployedReadme.includes('/Users/'), false);
  assert.equal(fs.existsSync(path.join(outDir, 'bin', 'usage-hud-bar')), true);
  assert.equal(fs.existsSync(path.join(outDir, 'bin', 'hud-bar')), true);
  const barSelfTestRaw = execFileSync(path.join(outDir, 'bin', 'usage-hud-bar'), ['--self_test_bar'], {
    encoding: 'utf8',
  });
  const barSelf = JSON.parse(barSelfTestRaw.trim());
  // Default Mini Mode: quota percentages ONLY (7D for enterprise, 5H+7D for dual-window)
  assert.deepEqual(barSelf.mini, [
    {
      provider: 'gemini',
      label: 'GEM',
      metrics: [{ key: '7d', state: 'ok', text: '7D 22%' }],
    },
    {
      provider: 'claude',
      label: 'CLD',
      metrics: [
        { key: '5h', state: 'ok', text: '5H 12%' },
        { key: '7d', state: 'warn', text: '7D 84%' },
      ],
    },
    {
      provider: 'codex',
      label: 'CDX',
      metrics: [
        { key: '5h', state: 'ok', text: '5H 4%' },
        { key: '7d', state: 'ok', text: '7D 9%' },
      ],
    },
  ]);
  // Expanded Long-Bar Mode: reveals all selected items + reset timers
  assert.equal(barSelf.expanded[0].metrics.length, 3);
  assert.equal(barSelf.expanded[0].metrics[0].text, '7D 22.1% · 3d12h');
  assert.equal(barSelf.expanded[0].metrics[1].state, 'warn');
  assert.equal(barSelf.expanded[0].metrics[2].state, 'crit');
  assert.equal(barSelf.expanded[1].metrics.length, 3);
  assert.equal(barSelf.expanded[1].metrics[2].state, 'warn');
  // Codex Enterprise monthlyQuota: Option B shows MO 4% in mini bar and MO 4.5% · 4d00h in expanded bar
  assert.deepEqual(barSelf.monthlyMini, [
    {
      provider: 'codex',
      label: 'CDX',
      metrics: [{ key: 'mo', state: 'ok', text: 'MO 4%' }],
    },
  ]);
  assert.deepEqual(barSelf.monthlyExpanded, [
    {
      provider: 'codex',
      label: 'CDX',
      metrics: [
        { key: 'mo', state: 'ok', text: 'MO 4.5% · 4d00h' },
        { key: 'ctx', state: 'ok', text: 'CTX 95.0k' },
      ],
    },
  ]);

  const html = fs.readFileSync(path.join(outDir, 'dist', 'app.html'), 'utf8');
  assert.ok(html.length > 1500 && html.length < 10 * 1024 * 1024);
  assert.equal(/<script[^>]+src=/i.test(html), false);
  assert.equal(/<link[^>]+href=["']https?:/i.test(html), false);
  assert.match(html, /5H QUOTA/i);
  assert.match(html, /7D QUOTA/i);
  assert.match(html, /RESETS IN/i);
  assert.match(html, /5M TPM LOAD/i);
  assert.match(html, /缓冲/);
  assert.match(html, /id="io-in-5h"/);
  assert.match(html, /id="io-out-5h"/);
  assert.match(html, /MAX CTX SESSION/);
  assert.match(html, /ACTIVE SESSIONS/);
  assert.match(html, /id="sessions-list"/);
  assert.match(html, /id="minibar-toggles"/);
  assert.match(html, /id="prov-gemini"/);
  assert.match(html, /id="prov-claude"/);
  assert.match(html, /id="prov-codex"/);
  assert.match(html, /id="mb-expand-toggle"/);
  assert.match(html, /id="inp-exhausted-err"/);
  assert.match(html, /id="btn-exhausted"/);
  assert.equal(/text-overflow:\s*ellipsis/i.test(html), false);

  const provTabRuleMatch = html.match(/\.prov-tab\s*\{([^}]*)\}/);
  assert.ok(provTabRuleMatch, 'Expected .prov-tab CSS rule');
  assert.match(provTabRuleMatch[1], /flex-wrap:\s*nowrap/);
  assert.match(provTabRuleMatch[1], /white-space:\s*nowrap/);
  assert.equal(/flex-wrap:\s*wrap/.test(provTabRuleMatch[1]), false);

  // Regression test: inline <script> must parse without $-pattern corruption and emit ui/initialize
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/i);
  assert.ok(scriptMatch, 'Expected inline <script> tag');
  const compiled = new vm.Script(scriptMatch[1], { filename: 'app-inline.js' });
  const postedMessages = [];
  const mockEl = () => ({
    style: {},
    classList: { toggle() {}, add() {}, remove() {} },
    addEventListener() {},
    textContent: '',
    innerHTML: '',
    value: '',
    open: false,
  });
  const elementsById = new Map();
  const getEl = (id) => {
    if (!elementsById.has(id)) elementsById.set(id, mockEl());
    return elementsById.get(id);
  };
  const emptyWin = {
    quotaPct: 0,
    effectiveTokens: 0,
    rawTotalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheHitRate: 0,
    turns: 0,
    tpm: 0,
    nextReleaseInSec: null,
  };
  const makeProvSnap = (p5, p7) => ({
    window5m: emptyWin,
    window1h: emptyWin,
    window5h: { ...emptyWin, quotaPct: p5 },
    window24h: emptyWin,
    window7d: { ...emptyWin, quotaPct: p7 },
    activeSession: { contextWindowTokens: 0, turns: 0, title: '—', modelLabel: '—' },
    activeSessions: [],
    activeSessionSummary: { totalActive: 0, warnCount: 0, critCount: 0 },
    byModel7d: [],
    byType5h: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
  });
  const sandbox = {
    console: { log() {}, debug() {}, warn() {}, error() {} },
    setTimeout: (fn, ms) => (ms <= 50 ? setTimeout(fn, ms) : 1),
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    URL,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Promise,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    requestAnimationFrame: () => 1,
    window: {
      innerWidth: 360,
      __INITIAL_HUD_SNAPSHOT__: {
        generatedAt: new Date().toISOString(),
        activeProvider: 'codex',
        providers: {
          gemini: makeProvSnap(0, 37),
          claude: makeProvSnap(0, 5.5),
          codex: {
            ...makeProvSnap(2.5, 7.0),
            monthlyQuota: {
              official: true,
              unit: 'credit',
              used: 834.6,
              limit: 18750,
              usedPct: 4.5,
              usedPctInt: 4,
              remainingPct: 96,
              nextReleaseInSec: 345600,
              resetCalibrated: true,
            },
          },
        },
        ...makeProvSnap(2.5, 7.0),
        config: {
          lang: 'en',
          activeProvider: 'codex',
          enabledProviders: ['gemini', 'claude', 'codex'],
          miniBarExpanded: false,
          miniBarShowReset: true,
          providers: {
            gemini: { planMode: 'enterprise', miniBarItems: ['7d', 'ctx', 'tpm'] },
            claude: { planMode: 'consumer', miniBarItems: ['5h', '7d', 'ctx'] },
            codex: { planMode: 'consumer', miniBarItems: ['5h', '7d', 'ctx'] },
          },
        },
      },
      parent: { postMessage: (msg) => postedMessages.push(msg) },
      addEventListener() {},
      removeEventListener() {},
    },
    document: {
      visibilityState: 'visible',
      documentElement: {
        style: { setProperty() {} },
        setAttribute() {},
        getAttribute: () => 'dark',
        classList: { contains: () => true },
        getBoundingClientRect: () => ({ height: 480 }),
      },
      body: {},
      head: { appendChild() {} },
      getElementById: (id) => getEl(id),
      createElement: () => mockEl(),
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox.window;
  compiled.runInNewContext(sandbox);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(postedMessages[0]?.method, 'ui/initialize');
  assert.equal(getEl('meta-claude').innerHTML, '0%<span class="meta-sep">·</span>6%');
  assert.equal(/\s·\s/.test(getEl('meta-claude').innerHTML), false);
  assert.equal(getEl('meta-codex').textContent, 'MO 4%');
  assert.match(getEl('used-7d').textContent, /Monthly Remaining 96%/);
  assert.match(getEl('used-7d').textContent, /834\.6\s*\/\s*18,750\s*credits/);

  const darkTheme = JSON.parse(fs.readFileSync(path.join(outDir, 'themes', 'prism-hud-dark.json'), 'utf8'));
  const lightTheme = JSON.parse(fs.readFileSync(path.join(outDir, 'themes', 'prism-hud-light.json'), 'utf8'));
  assert.equal(darkTheme.mode, 'dark');
  assert.equal(lightTheme.mode, 'light');

  // Verify --json CLI flag outputs snapshot JSON for macOS mini bar
  const jsonOut = execFileSync(
    process.execPath,
    [
      path.join(outDir, 'bin', 'server.mjs'),
      '--json',
      `--brain_dir=${outDir}`,
      `--claude_dir=${outDir}`,
      `--codex_dir=${outDir}`,
      `--data_dir=${path.join(outDir, '.data')}`,
    ],
    { encoding: 'utf8' },
  );
  const parsedJson = JSON.parse(jsonOut);
  assert.equal(parsedJson.config.planMode, 'enterprise');
  assert.equal(parsedJson.config.miniBarExpanded, false);
  assert.ok(parsedJson.providers.gemini);
  assert.ok(parsedJson.providers.claude);
  assert.ok(parsedJson.providers.codex);
  assert.equal(typeof parsedJson.window7d.quotaPct, 'number');

  // Verify --watch JSON-line mode responds to poll and update commands
  const watchOut = execFileSync(
    process.execPath,
    [
      path.join(outDir, 'bin', 'server.mjs'),
      '--watch',
      `--brain_dir=${outDir}`,
      `--claude_dir=${outDir}`,
      `--codex_dir=${outDir}`,
      `--data_dir=${path.join(outDir, '.data')}`,
    ],
    {
      input:
        '{"id":1,"op":"poll"}\n{"id":2,"op":"update","args":{"lang":"zh","provider":"claude","activeProvider":"claude","miniBarItems":["5h","7d","tpm"],"miniBarExpanded":true,"miniBarShowReset":false}}\n',
      encoding: 'utf8',
    },
  );
  const watchLines = watchOut.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(watchLines.length, 2);
  assert.equal(watchLines[0].id, 1);
  assert.equal(watchLines[1].data.config.lang, 'zh');
  assert.equal(watchLines[1].data.activeProvider, 'claude');
  assert.equal(watchLines[1].data.config.miniBarExpanded, true);
  assert.deepEqual(watchLines[1].data.config.providers.claude.miniBarItems, ['5h', '7d', 'tpm']);
  assert.equal(watchLines[1].data.config.miniBarShowReset, false);

  // Verify bundled bin/server.mjs runs over real stdio with zero node_modules
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      path.join(outDir, 'bin', 'server.mjs'),
      `--brain_dir=${outDir}`,
      `--claude_dir=${outDir}`,
      `--codex_dir=${outDir}`,
      `--data_dir=${path.join(outDir, '.data')}`,
      `--app_html=${path.join(outDir, 'dist', 'app.html')}`,
    ],
  });
  const client = new Client({ name: 'bundle-smoke', version: '1.0.0' });
  await client.connect(transport);
  const res = await client.callTool({ name: 'open_usage_hud', arguments: {} });
  assert.equal(res.structuredContent.window5h.quotaPct, 0);
  const resource = await client.readResource({ uri: 'ui://usage-hud/app.html' });
  assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app');
  await client.close();

  // Verify hud-bar status & stop detect running usage-hud-bar processes even when hud-bar.pid is missing
  const fakeBarProc = spawn(
    process.execPath,
    ['-e', 'setTimeout(() => {}, 15000)', path.join(outDir, 'bin', 'usage-hud-bar')],
    { stdio: 'ignore' },
  );
  try {
    fs.rmSync(path.join(outDir, '.data', 'hud-bar.pid'), { force: true });
    const statusOut = execFileSync(path.join(outDir, 'bin', 'hud-bar'), ['status'], {
      encoding: 'utf8',
    });
    assert.match(statusOut, /running/i);
    assert.match(statusOut, new RegExp(String(fakeBarProc.pid)));

    const testAgentsDir = path.join(outDir, 'LaunchAgents');
    const testEnv = {
      ...process.env,
      USAGE_HUD_LAUNCH_AGENTS_DIR: testAgentsDir,
      USAGE_HUD_SKIP_LAUNCHCTL: '1',
    };
    const enableOut = execFileSync(path.join(outDir, 'bin', 'hud-bar'), ['enable-autostart'], {
      encoding: 'utf8',
      env: testEnv,
    });
    assert.match(enableOut, /enabled/i);
    const plistPath = path.join(testAgentsDir, 'com.usage-hud.bar.plist');
    assert.equal(fs.existsSync(plistPath), true);
    execFileSync('/usr/bin/plutil', ['-lint', plistPath], { stdio: 'pipe' });

    const statusWithAuto = execFileSync(path.join(outDir, 'bin', 'hud-bar'), ['status'], {
      encoding: 'utf8',
      env: testEnv,
    });
    assert.match(statusWithAuto, /autostart:\s*enabled/i);

    const disableOut = execFileSync(path.join(outDir, 'bin', 'hud-bar'), ['disable-autostart'], {
      encoding: 'utf8',
      env: testEnv,
    });
    assert.match(disableOut, /disabled/i);
    assert.equal(fs.existsSync(plistPath), false);
  } finally {
    fakeBarProc.kill('SIGTERM');
  }
});
