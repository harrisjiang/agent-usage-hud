import fs from 'node:fs';
import path from 'node:path';

export const PROVIDER_IDS = Object.freeze(['gemini', 'claude', 'codex']);
export const VALID_MINI_BAR_ITEMS = Object.freeze(['5h', '7d', 'ctx', 'tpm', '24h', 'hit']);

export const DEFAULT_PROVIDER_CONFIGS = Object.freeze({
  gemini: Object.freeze({
    planMode: 'enterprise',
    limit5h: 5_000_000,
    limit7d: 250_000_000,
    calibrated5h: false,
    calibrated7d: false,
    resetAt5hMs: null,
    resetAt7dMs: null,
    cycleStart7dMs: null,
    cacheWeight: 0.1,
    miniBarItems: Object.freeze(['7d', 'ctx', 'tpm']),
    modelWeights: Object.freeze({
      neon: 1,
      carbon: 1,
      helium: 1,
      hydrogen: 1,
      other: 1,
    }),
  }),
  claude: Object.freeze({
    planMode: 'consumer',
    limit5h: 5_000_000,
    limit7d: 45_000_000,
    calibrated5h: false,
    calibrated7d: false,
    resetAt5hMs: null,
    resetAt7dMs: null,
    cycleStart7dMs: null,
    cacheWeight: 0.1,
    miniBarItems: Object.freeze(['5h', '7d', 'ctx']),
    modelWeights: Object.freeze({
      opus: 1,
      sonnet: 1,
      haiku: 0.3,
      other: 1,
    }),
  }),
  codex: Object.freeze({
    planMode: 'consumer',
    limit5h: 5_000_000,
    limit7d: 40_000_000,
    calibrated5h: false,
    calibrated7d: false,
    resetAt5hMs: null,
    resetAt7dMs: null,
    cycleStart7dMs: null,
    cacheWeight: 0.1,
    miniBarItems: Object.freeze(['5h', '7d', 'ctx']),
    modelWeights: Object.freeze({
      astra: 1,
      gpt5: 1,
      o_series: 1,
      review: 0.5,
      other: 1,
    }),
  }),
});

export const DEFAULT_CALIBRATION = Object.freeze({
  version: 2,
  lang: 'en',
  activeProvider: 'gemini',
  enabledProviders: Object.freeze(['gemini', 'claude', 'codex']),
  miniBarExpanded: false,
  miniBarShowReset: true,
  ...DEFAULT_PROVIDER_CONFIGS.gemini,
  providers: DEFAULT_PROVIDER_CONFIGS,
  updatedAt: null,
});

function cloneProviderDefault(pid) {
  const def = DEFAULT_PROVIDER_CONFIGS[pid] || DEFAULT_PROVIDER_CONFIGS.gemini;
  return {
    planMode: def.planMode,
    limit5h: def.limit5h,
    limit7d: def.limit7d,
    calibrated5h: def.calibrated5h,
    calibrated7d: def.calibrated7d,
    resetAt5hMs: def.resetAt5hMs,
    resetAt7dMs: def.resetAt7dMs,
    cycleStart7dMs: def.cycleStart7dMs ?? null,
    cacheWeight: def.cacheWeight,
    miniBarItems: [...def.miniBarItems],
    modelWeights: { ...def.modelWeights },
  };
}

function withActiveAliases(state) {
  const active = PROVIDER_IDS.includes(state.activeProvider) ? state.activeProvider : 'gemini';
  const activeCfg = state.providers[active] || state.providers.gemini;
  return {
    version: 2,
    lang: state.lang,
    activeProvider: active,
    enabledProviders: [...state.enabledProviders],
    miniBarExpanded: Boolean(state.miniBarExpanded),
    miniBarShowReset: Boolean(state.miniBarShowReset),
    planMode: activeCfg.planMode,
    limit5h: activeCfg.limit5h,
    limit7d: activeCfg.limit7d,
    calibrated5h: activeCfg.calibrated5h,
    calibrated7d: activeCfg.calibrated7d,
    resetAt5hMs: activeCfg.resetAt5hMs,
    resetAt7dMs: activeCfg.resetAt7dMs,
    cycleStart7dMs: activeCfg.cycleStart7dMs ?? null,
    cacheWeight: activeCfg.cacheWeight,
    miniBarItems: [...activeCfg.miniBarItems],
    modelWeights: { ...activeCfg.modelWeights },
    providers: {
      gemini: {
        ...state.providers.gemini,
        miniBarItems: [...state.providers.gemini.miniBarItems],
        modelWeights: { ...state.providers.gemini.modelWeights },
      },
      claude: {
        ...state.providers.claude,
        miniBarItems: [...state.providers.claude.miniBarItems],
        modelWeights: { ...state.providers.claude.modelWeights },
      },
      codex: {
        ...state.providers.codex,
        miniBarItems: [...state.providers.codex.miniBarItems],
        modelWeights: { ...state.providers.codex.modelWeights },
      },
    },
    updatedAt: state.updatedAt,
  };
}

function cloneDefaults() {
  return withActiveAliases({
    lang: 'en',
    activeProvider: 'gemini',
    enabledProviders: [...PROVIDER_IDS],
    miniBarExpanded: false,
    miniBarShowReset: true,
    providers: {
      gemini: cloneProviderDefault('gemini'),
      claude: cloneProviderDefault('claude'),
      codex: cloneProviderDefault('codex'),
    },
    updatedAt: null,
  });
}

export function parseDurationToMs(input) {
  if (input === null || input === undefined) return null;
  const s = String(input).trim().toLowerCase();
  if (!s || s === '0' || s === 'auto' || s === 'clear') return 0;

  if (/^\d+(\.\d+)?$/.test(s)) {
    return Math.round(Number(s) * 60 * 1000);
  }

  let totalMs = 0;
  let matched = false;
  const rx =
    /(\d+(?:\.\d+)?)\s*(d|day|days|天|h|hr|hrs|hour|hours|小时|时|m|min|mins|minute|minutes|分|分钟|s|sec|secs|秒)/g;
  let m;
  while ((m = rx.exec(s)) !== null) {
    matched = true;
    const val = Number(m[1]);
    const unit = m[2];
    if (unit.startsWith('d') || unit === '天') totalMs += val * 86400 * 1000;
    else if (unit.startsWith('h') || unit.includes('时')) totalMs += val * 3600 * 1000;
    else if (unit.startsWith('m') || unit.includes('分')) totalMs += val * 60 * 1000;
    else totalMs += val * 1000;
  }

  return matched && totalMs > 0 ? Math.round(totalMs) : null;
}

export function parseQuotaExhaustedError(rawText, nowMs = Date.now()) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { exhaustedAtMs: null, resetAtMs: null };
  }
  const text = rawText.trim();
  let exhaustedAtMs = null;
  let resetAtMs = null;

  // Optional HTTP Date header (exact timestamp when 429 happened)
  const dateHeaderMatch = /"Date"\s*:\s*\[\s*"([^"]+)"\s*\]|^Date:\s*(.+)$/im.exec(text);
  const rawDateStr = dateHeaderMatch ? (dateHeaderMatch[1] || dateHeaderMatch[2] || '').trim() : '';
  if (rawDateStr) {
    const parsedDate = Date.parse(rawDateStr);
    if (Number.isFinite(parsedDate)) exhaustedAtMs = parsedDate;
  }

  // Exact ISO timestamp from Google RPC / JSON
  const tsMatch = /"quotaResetTimeStamp"\s*:\s*"([^"]+)"|"resets_at"\s*:\s*"([^"]+)"/i.exec(text);
  const rawTs = tsMatch ? tsMatch[1] || tsMatch[2] : '';
  if (rawTs) {
    const parsedTs = Date.parse(rawTs);
    if (Number.isFinite(parsedTs)) resetAtMs = parsedTs;
  }

  // Relative delay fallback (quotaResetDelay, retryDelay, or "Resets in ...")
  if (resetAtMs === null) {
    const delayMatch =
      /"quotaResetDelay"\s*:\s*"([^"]+)"|"retryDelay"\s*:\s*"([^"]+)"|resets?\s+in\s+([0-9dhms.\s]+)/i.exec(
        text,
      );
    const rawDelay = delayMatch ? delayMatch[1] || delayMatch[2] || delayMatch[3] : '';
    const durMs = rawDelay ? parseDurationToMs(rawDelay) : null;
    if (durMs && durMs > 0) {
      const anchorMs = exhaustedAtMs !== null ? exhaustedAtMs : nowMs;
      resetAtMs = anchorMs + durMs;
    }
  }

  return { exhaustedAtMs, resetAtMs };
}

function sanitizePositiveInt(val, fallback) {
  const num = Number(val);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : fallback;
}

function sanitizeProviderEntry(pid, rawEntry) {
  const base = cloneProviderDefault(pid);
  if (!rawEntry || typeof rawEntry !== 'object') return base;

  if (rawEntry.planMode === 'enterprise' || rawEntry.planMode === 'consumer') {
    base.planMode = rawEntry.planMode;
  }
  base.limit5h = sanitizePositiveInt(rawEntry.limit5h, base.limit5h);
  base.limit7d = sanitizePositiveInt(rawEntry.limit7d, base.limit7d);
  if (pid === 'gemini' && !rawEntry.planMode && !rawEntry.calibrated7d && base.limit7d === 35_000_000) {
    base.limit7d = 250_000_000;
  }
  base.calibrated5h = Boolean(rawEntry.calibrated5h);
  base.calibrated7d = Boolean(rawEntry.calibrated7d);

  if (
    typeof rawEntry.resetAt5hMs === 'number' &&
    Number.isFinite(rawEntry.resetAt5hMs) &&
    rawEntry.resetAt5hMs > 0
  ) {
    base.resetAt5hMs = Math.round(rawEntry.resetAt5hMs);
  }
  if (
    typeof rawEntry.resetAt7dMs === 'number' &&
    Number.isFinite(rawEntry.resetAt7dMs) &&
    rawEntry.resetAt7dMs > 0
  ) {
    base.resetAt7dMs = Math.round(rawEntry.resetAt7dMs);
  }
  if (
    typeof rawEntry.cycleStart7dMs === 'number' &&
    Number.isFinite(rawEntry.cycleStart7dMs) &&
    rawEntry.cycleStart7dMs > 0
  ) {
    base.cycleStart7dMs = Math.round(rawEntry.cycleStart7dMs);
  }

  const cw = Number(rawEntry.cacheWeight);
  if (Number.isFinite(cw) && cw >= 0 && cw <= 1) {
    base.cacheWeight = Math.round(cw * 1000) / 1000;
  }

  if (Array.isArray(rawEntry.miniBarItems)) {
    const picked = new Set(rawEntry.miniBarItems.map((x) => String(x)));
    const ordered = VALID_MINI_BAR_ITEMS.filter((k) => picked.has(k));
    if (ordered.length > 0) {
      base.miniBarItems = ordered;
    }
  }

  if (rawEntry.modelWeights && typeof rawEntry.modelWeights === 'object') {
    for (const [key, rawW] of Object.entries(rawEntry.modelWeights)) {
      const w = Number(rawW);
      if (Number.isFinite(w) && w >= 0 && w <= 20) {
        base.modelWeights[key] = Math.round(w * 100) / 100;
      }
    }
  }

  return base;
}

function sanitizeConfig(raw) {
  const base = cloneDefaults();
  if (!raw || typeof raw !== 'object') return base;

  const lang = raw.lang === 'zh' || raw.lang === 'en' ? raw.lang : 'en';
  const activeProvider = PROVIDER_IDS.includes(raw.activeProvider) ? raw.activeProvider : 'gemini';

  let enabledProviders = [...PROVIDER_IDS];
  if (Array.isArray(raw.enabledProviders)) {
    const picked = new Set(raw.enabledProviders.map((x) => String(x)));
    const ordered = PROVIDER_IDS.filter((p) => picked.has(p));
    if (ordered.length > 0) {
      enabledProviders = ordered;
    }
  }

  const miniBarExpanded = typeof raw.miniBarExpanded === 'boolean' ? raw.miniBarExpanded : false;
  const miniBarShowReset = typeof raw.miniBarShowReset === 'boolean' ? raw.miniBarShowReset : true;

  // Seamless v1 -> v2 migration: if `raw.providers` is missing, treat `raw` itself as `providers.gemini`
  const hasV2Providers = raw.providers && typeof raw.providers === 'object';
  const geminiSource = hasV2Providers ? raw.providers.gemini : raw;
  const claudeSource = hasV2Providers ? raw.providers.claude : null;
  const codexSource = hasV2Providers ? raw.providers.codex : null;

  return withActiveAliases({
    lang,
    activeProvider,
    enabledProviders,
    miniBarExpanded,
    miniBarShowReset,
    providers: {
      gemini: sanitizeProviderEntry('gemini', geminiSource),
      claude: sanitizeProviderEntry('claude', claudeSource),
      codex: sanitizeProviderEntry('codex', codexSource),
    },
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  });
}

function resolveProviderUsage(currentUsage, targetProvider) {
  if (currentUsage?.providers?.[targetProvider]) {
    return currentUsage.providers[targetProvider];
  }
  return {
    effective5h: Number(currentUsage?.effective5h || 0),
    effective7d: Number(currentUsage?.effective7d || 0),
  };
}

export function createCalibrationStore({ dataDir }) {
  const filePath = path.join(dataDir, 'calibration.json');

  function load() {
    try {
      if (!fs.existsSync(filePath)) return cloneDefaults();
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return sanitizeConfig(raw);
    } catch {
      return cloneDefaults();
    }
  }

  function save(config) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  }

  function update(patch = {}, currentUsage = {}) {
    const prev = load();
    const nowMs = Number.isFinite(currentUsage.nowMs) ? currentUsage.nowMs : Date.now();

    if (patch.resetDefaults) {
      const targetOnly = PROVIDER_IDS.includes(patch.provider) ? patch.provider : null;
      if (targetOnly) {
        prev.providers[targetOnly] = cloneProviderDefault(targetOnly);
        prev.updatedAt = new Date(nowMs).toISOString();
        const next = withActiveAliases(prev);
        save(next);
        return { config: next, warning: null };
      }
      const fresh = cloneDefaults();
      fresh.lang = prev.lang;
      fresh.activeProvider = prev.activeProvider;
      fresh.updatedAt = new Date(nowMs).toISOString();
      const synced = withActiveAliases(fresh);
      save(synced);
      return { config: synced, warning: null };
    }

    const current = prev;
    const isZh = (patch.lang || current.lang) === 'zh';
    const warnings = [];

    if (patch.lang === 'en' || patch.lang === 'zh') {
      current.lang = patch.lang;
    }

    if (PROVIDER_IDS.includes(patch.activeProvider)) {
      current.activeProvider = patch.activeProvider;
    }

    if (Array.isArray(patch.enabledProviders)) {
      const picked = new Set(patch.enabledProviders.map((x) => String(x)));
      const ordered = PROVIDER_IDS.filter((p) => picked.has(p));
      if (ordered.length > 0) {
        current.enabledProviders = ordered;
      } else {
        warnings.push(
          isZh ? '迷你状态栏至少需要启用一个模型来源' : 'Keep at least one provider enabled in the mini bar',
        );
      }
    }

    if (typeof patch.miniBarExpanded === 'boolean') {
      current.miniBarExpanded = patch.miniBarExpanded;
    }

    if (typeof patch.miniBarShowReset === 'boolean') {
      current.miniBarShowReset = patch.miniBarShowReset;
    }

    const targetProvider = PROVIDER_IDS.includes(patch.provider)
      ? patch.provider
      : current.activeProvider;
    const prov = current.providers[targetProvider];
    const provUsage = resolveProviderUsage(currentUsage, targetProvider);

    if (patch.planMode === 'enterprise' || patch.planMode === 'consumer') {
      prov.planMode = patch.planMode;
    }

    if (Array.isArray(patch.miniBarItems)) {
      const picked = new Set(patch.miniBarItems.map((x) => String(x)));
      const ordered = VALID_MINI_BAR_ITEMS.filter((k) => picked.has(k));
      if (ordered.length > 0) {
        prov.miniBarItems = ordered;
      } else {
        warnings.push(
          isZh ? '迷你状态栏至少需要保留一项指标' : 'Keep at least one metric in the mini bar',
        );
      }
    }

    if (patch.limit5h !== undefined && patch.limit5h !== null && patch.limit5h !== '') {
      const num = Number(patch.limit5h);
      if (Number.isFinite(num) && num > 0) {
        prov.limit5h = Math.round(num);
        prov.calibrated5h = true;
      }
    }

    if (patch.limit7d !== undefined && patch.limit7d !== null && patch.limit7d !== '') {
      const num = Number(patch.limit7d);
      if (Number.isFinite(num) && num > 0) {
        prov.limit7d = Math.round(num);
        prov.calibrated7d = true;
      }
    }

    if (patch.cacheWeight !== undefined && patch.cacheWeight !== null && patch.cacheWeight !== '') {
      const cw = Number(patch.cacheWeight);
      if (Number.isFinite(cw) && cw >= 0 && cw <= 1) {
        prov.cacheWeight = Math.round(cw * 1000) / 1000;
      }
    }

    if (patch.modelWeights && typeof patch.modelWeights === 'object') {
      for (const [key, rawW] of Object.entries(patch.modelWeights)) {
        if (rawW !== undefined && rawW !== '') {
          const w = Number(rawW);
          if (Number.isFinite(w) && w >= 0 && w <= 20) {
            prov.modelWeights[key] = Math.round(w * 100) / 100;
          }
        }
      }
    }

    if (patch.resetIn5h !== undefined && patch.resetIn5h !== null && String(patch.resetIn5h).trim() !== '') {
      const dur = parseDurationToMs(patch.resetIn5h);
      if (dur === 0) {
        prov.resetAt5hMs = null;
      } else if (dur > 0) {
        prov.resetAt5hMs = nowMs + dur;
      } else {
        warnings.push(
          isZh
            ? '5h 重置时间格式无效（示例：2h 15m 或 135m）'
            : 'Invalid 5h reset duration (e.g. 2h 15m or 135m)',
        );
      }
    }

    if (patch.resetIn7d !== undefined && patch.resetIn7d !== null && String(patch.resetIn7d).trim() !== '') {
      const dur = parseDurationToMs(patch.resetIn7d);
      if (dur === 0) {
        prov.resetAt7dMs = null;
        prov.cycleStart7dMs = null;
      } else if (dur > 0) {
        prov.resetAt7dMs = nowMs + dur;
      } else {
        warnings.push(
          isZh
            ? '7d 重置时间格式无效（示例：4d 6h 或 36h）'
            : 'Invalid 7d reset duration (e.g. 4d 6h or 36h)',
        );
      }
    }

    if (patch.cycleStart7dMs !== undefined) {
      const cs = Number(patch.cycleStart7dMs);
      if (patch.cycleStart7dMs === null || cs === 0) {
        prov.cycleStart7dMs = null;
      } else if (Number.isFinite(cs) && cs > 0) {
        prov.cycleStart7dMs = Math.round(cs);
      }
    }

    if (patch.markExhausted) {
      const parsedErr = parseQuotaExhaustedError(patch.exhaustedErrorText || '', nowMs);
      const explicitEff7 = Number(patch.exhaustedEffective7d);
      const eff7d =
        Number.isFinite(explicitEff7) && explicitEff7 > 0
          ? explicitEff7
          : Number(provUsage.effective7d || 0);
      if (eff7d > 0) {
        prov.limit7d = Math.max(1, Math.round(eff7d));
        prov.calibrated7d = true;
      } else {
        warnings.push(
          isZh
            ? '暂无可校准的 7d Token 消耗记录'
            : 'No 7d token usage available to calibrate',
        );
      }

      const explicitReset = Number(patch.exhaustedResetAtMs);
      const resetMs =
        Number.isFinite(explicitReset) && explicitReset > 0 ? explicitReset : parsedErr.resetAtMs;
      if (resetMs !== null && Number.isFinite(resetMs) && resetMs > 0) {
        const weekMs = 7 * 86400 * 1000;
        if (resetMs > nowMs) {
          prov.resetAt7dMs = Math.round(resetMs);
        } else {
          // Reset already happened: start counting strictly from that reset timestamp and advance next reset by 7d steps
          let latestStart = Math.round(resetMs);
          while (latestStart + weekMs <= nowMs) {
            latestStart += weekMs;
          }
          prov.cycleStart7dMs = latestStart;
          prov.resetAt7dMs = latestStart + weekMs;
        }
      }
    }

    if (patch.officialPct5h !== undefined && patch.officialPct5h !== null && patch.officialPct5h !== '') {
      const pct = Number(patch.officialPct5h);
      const eff5h = Number(provUsage.effective5h || 0);
      if (!Number.isFinite(pct) || pct <= 0) {
        warnings.push(isZh ? '5h 官方百分比需大于 0' : '5h official % must be > 0');
      } else if (eff5h <= 0) {
        warnings.push(
          isZh
            ? '近 5 小时本地暂无消耗（0 Token），产生至少一轮调用后再按百分比校准'
            : '0 tokens used in 5h window; run at least one turn before calibrating by %',
        );
      } else {
        prov.limit5h = Math.max(1, Math.round(eff5h / (pct / 100)));
        prov.calibrated5h = true;
      }
    }

    if (patch.officialPct7d !== undefined && patch.officialPct7d !== null && patch.officialPct7d !== '') {
      const pct = Number(patch.officialPct7d);
      const eff7d = Number(provUsage.effective7d || 0);
      if (!Number.isFinite(pct) || pct <= 0) {
        warnings.push(isZh ? '7d 官方百分比需大于 0' : '7d official % must be > 0');
      } else if (eff7d <= 0) {
        warnings.push(
          isZh
            ? '近 7 天本地暂无消耗（0 Token），产生至少一轮调用后再按百分比校准'
            : '0 tokens used in 7d window; run at least one turn before calibrating by %',
        );
      } else {
        prov.limit7d = Math.max(1, Math.round(eff7d / (pct / 100)));
        prov.calibrated7d = true;
      }
    }

    current.updatedAt = new Date(nowMs).toISOString();
    const finalCfg = withActiveAliases(current);
    save(finalCfg);

    return {
      config: finalCfg,
      warning: warnings.length > 0 ? warnings.join(isZh ? '；' : '; ') : null,
    };
  }

  return { load, update };
}
