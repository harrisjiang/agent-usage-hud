import { createUsageScanner } from './usage-scanner.mjs';
import { createClaudeScanner } from './providers/claude-scanner.mjs';
import { createCodexScanner } from './providers/codex-scanner.mjs';
import { PROVIDER_IDS } from './calibration-store.mjs';

export function createMultiProviderScanner({
  brainDir,
  summariesDbPath,
  claudeDir,
  claudeJsonPath,
  claudeDesktopDir,
  codexDir,
  dataDir,
  codexAppServerBin,
}) {
  const geminiScanner = createUsageScanner({ brainDir, summariesDbPath });
  const claudeScanner = createClaudeScanner({ claudeDir, claudeJsonPath, claudeDesktopDir });
  const codexScanner = createCodexScanner({
    codexDir,
    dataDir,
    appServerBin: codexAppServerBin,
  });

  async function refresh(nowMs = Date.now()) {
    await codexScanner.refresh(nowMs);
  }

  function hasFreshExternalCache(nowMs = Date.now()) {
    return codexScanner.hasFreshCache(nowMs);
  }

  function scan(config = {}, nowMs = Date.now()) {
    const activeProvider = PROVIDER_IDS.includes(config.activeProvider)
      ? config.activeProvider
      : 'gemini';

    const gemCfg = config.providers?.gemini || config;
    const cldCfg = config.providers?.claude || {};
    const cdxCfg = config.providers?.codex || {};

    const gemini = geminiScanner.scan(gemCfg, nowMs);
    const claude = claudeScanner.scan(cldCfg, nowMs);
    const codex = codexScanner.scan(cdxCfg, nowMs);

    const providers = { gemini, claude, codex };
    const current = providers[activeProvider] || gemini;

    return {
      ...current,
      generatedAt: new Date(nowMs).toISOString(),
      activeProvider,
      providers,
    };
  }

  return { scan, refresh, hasFreshExternalCache };
}
