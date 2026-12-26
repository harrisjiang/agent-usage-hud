import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function parseOutDir() {
  const arg = process.argv.slice(2).find((a) => a.startsWith('--out_dir='));
  if (arg) return path.resolve(arg.slice('--out_dir='.length));
  return path.join(os.homedir(), '.gemini', 'config', 'plugins', 'usage-hud');
}

function hexLuminance(hex) {
  const clean = hex.replace(/^#/, '').slice(0, 6);
  const rgb = [0, 2, 4].map((idx) => {
    const c = parseInt(clean.slice(idx, idx + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrastRatio(hexA, hexB) {
  const l1 = hexLuminance(hexA);
  const l2 = hexLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function verifyThemeContrast(themePath) {
  const theme = JSON.parse(fs.readFileSync(themePath, 'utf8'));
  const { seeds, syntax } = theme;
  const checks = [
    ['foreground vs background', seeds.foreground, seeds.background, 4.5],
    ['foreground vs card', seeds.foreground, seeds.card, 4.5],
    ['primaryForeground vs primary', seeds.primaryForeground, seeds.primary, 4.5],
    ['codeForeground vs background', seeds.codeForeground, seeds.background, 3.0],
    ['codeForeground vs card', seeds.codeForeground, seeds.card, 3.0],
    ['link vs background', seeds.link, seeds.background, 3.0],
    ['success vs background', seeds.success, seeds.background, 3.0],
    ['warning vs background', seeds.warning, seeds.background, 3.0],
    ['error vs background', seeds.error, seeds.background, 3.0],
    ['syntax.comment vs background', syntax.comment, seeds.background, 3.0],
  ];
  for (const [label, fg, bg, minRatio] of checks) {
    const ratio = contrastRatio(fg, bg);
    if (ratio < minRatio) {
      throw new Error(`Theme ${theme.id} failed WCAG check (${label}): ${ratio.toFixed(2)} < ${minRatio}`);
    }
  }
}

async function main() {
  const outDir = parseOutDir();

  verifyThemeContrast(path.join(ROOT, 'plugin', 'themes', 'prism-hud-dark.json'));
  verifyThemeContrast(path.join(ROOT, 'plugin', 'themes', 'prism-hud-light.json'));

  const uiBuild = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'ui', 'app.mjs')],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    target: ['es2022'],
    minify: true,
  });

  const uiJs = uiBuild.outputFiles[0].text;
  const safeInlineJs = uiJs.replace(/<\/script/gi, '<\\/script');
  const template = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'template.html'), 'utf8');
  const finalHtml = template.replace('<!-- INLINE_APP_BUNDLE -->', () => `<script>${safeInlineJs}</script>`);

  if (Buffer.byteLength(finalHtml, 'utf8') >= 10 * 1024 * 1024) {
    throw new Error('Bundled app.html exceeds 10 MiB limit');
  }

  fs.mkdirSync(path.join(outDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'dist'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'themes'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'skills', 'usage-hud'), { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'server.mjs')],
    outfile: path.join(outDir, 'bin', 'server.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: ['node22'],
    external: ['node:sqlite'],
    banner: {
      js: "import { createRequire as __hudCreateRequire } from 'node:module'; const require = __hudCreateRequire(import.meta.url);",
    },
  });

  fs.writeFileSync(path.join(outDir, 'dist', 'app.html'), finalHtml, 'utf8');
  fs.copyFileSync(path.join(ROOT, 'plugin', 'plugin.json'), path.join(outDir, 'plugin.json'));
  fs.copyFileSync(path.join(ROOT, 'plugin', 'mcp_config.json'), path.join(outDir, 'mcp_config.json'));
  fs.copyFileSync(path.join(ROOT, 'plugin', 'assets', 'logo.svg'), path.join(outDir, 'assets', 'logo.svg'));
  fs.copyFileSync(
    path.join(ROOT, 'plugin', 'themes', 'prism-hud-dark.json'),
    path.join(outDir, 'themes', 'prism-hud-dark.json'),
  );
  fs.copyFileSync(
    path.join(ROOT, 'plugin', 'themes', 'prism-hud-light.json'),
    path.join(outDir, 'themes', 'prism-hud-light.json'),
  );
  fs.copyFileSync(
    path.join(ROOT, 'plugin', 'skills', 'usage-hud', 'SKILL.md'),
    path.join(outDir, 'skills', 'usage-hud', 'SKILL.md'),
  );

  // Build native macOS bottom mini status bar + launcher when on darwin with swiftc
  if (process.platform === 'darwin' && fs.existsSync('/usr/bin/swiftc')) {
    const swiftSrc = path.join(ROOT, 'src', 'macos', 'UsageHudBar.swift');
    const barBin = path.join(outDir, 'bin', 'usage-hud-bar');
    const launcherDest = path.join(outDir, 'bin', 'hud-bar');
    execFileSync(
      '/usr/bin/swiftc',
      ['-O', '-swift-version', '5', swiftSrc, '-o', barBin, '-framework', 'AppKit', '-framework', 'WebKit'],
      { stdio: 'pipe' },
    );
    fs.chmodSync(barBin, 0o755);
    fs.copyFileSync(path.join(ROOT, 'scripts', 'hud-bar.sh'), launcherDest);
    fs.chmodSync(launcherDest, 0o755);
  }

  const readme = [
    '# Agent Usage HUD (`usage-hud`)',
    '',
    'Tri-provider token quota & context telemetry HUD (Gemini · Claude · Codex) + macOS floating mini bar.',
    '',
    '- **Side Pane**: Click `+` in the right pane header → **Usage HUD**',
    '- **Global View**: Click **Usage HUD** in the left sidebar',
    '- **macOS Mini Bar**: `~/.gemini/config/plugins/usage-hud/bin/hud-bar {start|stop|restart|status|enable-autostart|disable-autostart}`',
    '- **Source Repo**: https://github.com/harrisjiang/agent-usage-hud',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'README.md'), readme, 'utf8');

  console.log(`Built usage-hud -> ${outDir}`);
}

await main();
