import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {
  aggregateProviderSnapshot,
  cleanPromptSnippet,
  parseNonNegNumber,
  round1,
} from '../window-aggregator.mjs';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = createRequire(import.meta.url)('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const RPC_CACHE_TTL_MS = 90_000;
const RPC_TIMEOUT_MS = 3_500;

export const CODEX_FAMILY_LABELS = {
  astra: 'GPT-6 Astra',
  gpt5: 'GPT-5 / Codex',
  o_series: 'OpenAI o-Series',
  review: 'Codex Review',
  other: 'OpenAI Other',
};

export function normalizeCodexFamily(modelId = '') {
  const lower = String(modelId).toLowerCase();
  if (lower.includes('astra') || lower.includes('gpt-6')) return 'astra';
  if (lower.includes('review')) return 'review';
  if (lower.includes('gpt-5') || lower.includes('codex')) return 'gpt5';
  if (/^o[134]/.test(lower)) return 'o_series';
  return 'other';
}

function walkRolloutFiles(dirPath, acc = []) {
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dirPath, e.name);
    if (e.isDirectory()) {
      walkRolloutFiles(full, acc);
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      acc.push(full);
    }
  }
  return acc;
}

function cleanCodexThreadTitle(name, rawTitle) {
  if (typeof name === 'string' && name.trim()) {
    return cleanPromptSnippet(name, 42);
  }
  if (typeof rawTitle === 'string' && rawTitle.trim()) {
    const reqMatch = /##\s*My request:\s*([\s\S]*)$/i.exec(rawTitle);
    if (reqMatch && reqMatch[1].trim()) {
      return cleanPromptSnippet(reqMatch[1], 42);
    }
    return cleanPromptSnippet(rawTitle, 42);
  }
  return null;
}

function normalizeIndividualLimit(raw, tsMs) {
  if (!raw || typeof raw !== 'object') return null;
  const limitNum = Number(raw.limit);
  const usedNum = Number(raw.used);
  const rawRem = raw.remainingPercent ?? raw.remaining_percent;
  const rawUsedPctField = raw.usedPercent ?? raw.used_percent;
  const rawResetsAt = raw.resetsAt ?? raw.resets_at;
  const resetsAtSec =
    typeof rawResetsAt === 'number' && Number.isFinite(rawResetsAt) ? rawResetsAt : null;

  let rawUsedPct = null;
  if (Number.isFinite(limitNum) && limitNum > 0 && Number.isFinite(usedNum) && usedNum >= 0) {
    rawUsedPct = Math.max(0, Math.min(100, (usedNum / limitNum) * 100));
  } else if (typeof rawUsedPctField === 'number' && Number.isFinite(rawUsedPctField)) {
    rawUsedPct = Math.max(0, Math.min(100, rawUsedPctField));
  } else if (typeof rawRem === 'number' && Number.isFinite(rawRem)) {
    rawUsedPct = Math.max(0, Math.min(100, 100 - rawRem));
  }

  if (rawUsedPct === null) return null;

  const usedPct = round1(rawUsedPct);
  const remainingPct =
    typeof rawRem === 'number' && Number.isFinite(rawRem)
      ? round1(Math.max(0, Math.min(100, rawRem)))
      : round1(Math.max(0, 100 - rawUsedPct));
  const usedPctInt =
    typeof rawRem === 'number' && Number.isFinite(rawRem)
      ? Math.max(0, Math.min(100, 100 - Math.round(rawRem)))
      : Math.round(rawUsedPct);

  return {
    unit: typeof raw.unit === 'string' && raw.unit.trim() ? raw.unit.trim() : 'credit',
    used: Number.isFinite(usedNum) && usedNum >= 0 ? round1(usedNum) : null,
    limit: Number.isFinite(limitNum) && limitNum > 0 ? round1(limitNum) : null,
    usedPct,
    usedPctInt,
    remainingPct,
    resetsAtSec,
    tsMs,
  };
}

function parseCodexRollout(rawText, fallbackMs, fallbackConvId) {
  let convId = fallbackConvId;
  let currentModel = null;
  let firstUserPrompt = null;
  let lastTotalTokens = -1;
  let latestContextCap = 258_400;
  let latestPrimaryLimit = null;
  let latestSecondaryLimit = null;
  let latestIndividualLimit = null;
  let latestPlanType = null;
  const steps = [];

  const lines = rawText.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== 'object') continue;
    const pl = rec.payload && typeof rec.payload === 'object' ? rec.payload : {};

    if (rec.type === 'session_meta' && typeof pl.id === 'string' && pl.id) {
      convId = pl.id;
      continue;
    }

    if (rec.type === 'turn_context' && typeof pl.model === 'string' && pl.model.trim()) {
      currentModel = pl.model.trim();
      continue;
    }

    if (!firstUserPrompt && rec.type === 'event_msg' && pl.type === 'user_message' && typeof pl.message === 'string') {
      firstUserPrompt = cleanCodexThreadTitle(null, pl.message);
      continue;
    }

    if (rec.type !== 'event_msg' || pl.type !== 'token_count') continue;

    const parsedTs = rec.timestamp ? Date.parse(rec.timestamp) : Number.NaN;
    const tsMs = Number.isFinite(parsedTs) ? parsedTs : fallbackMs;

    const rl = pl.rate_limits;
    if (rl && typeof rl === 'object') {
      const pType = rl.plan_type ?? rl.planType;
      if (typeof pType === 'string' && pType) {
        latestPlanType = pType;
      }
      if (rl.primary && typeof rl.primary.used_percent === 'number' && Number.isFinite(rl.primary.used_percent)) {
        latestPrimaryLimit = {
          usedPercent: rl.primary.used_percent,
          resetsAtSec: typeof rl.primary.resets_at === 'number' ? rl.primary.resets_at : null,
          tsMs,
        };
      }
      if (
        rl.secondary &&
        typeof rl.secondary.used_percent === 'number' &&
        Number.isFinite(rl.secondary.used_percent)
      ) {
        latestSecondaryLimit = {
          usedPercent: rl.secondary.used_percent,
          resetsAtSec: typeof rl.secondary.resets_at === 'number' ? rl.secondary.resets_at : null,
          tsMs,
        };
      }
      const indiv = normalizeIndividualLimit(rl.individual_limit ?? rl.individualLimit, tsMs);
      if (indiv) {
        latestIndividualLimit = indiv;
      }
    }

    const info = pl.info;
    if (!info || typeof info !== 'object' || !info.last_token_usage) continue;

    if (typeof info.model_context_window === 'number' && info.model_context_window > 0) {
      latestContextCap = info.model_context_window;
    }

    const totalNow = parseNonNegNumber(info.total_token_usage?.total_tokens);
    if (totalNow > 0 && totalNow === lastTotalTokens) {
      continue;
    }
    if (totalNow > 0) {
      lastTotalTokens = totalNow;
    }

    const last = info.last_token_usage;
    const rawIn = parseNonNegNumber(last.input_tokens);
    const cacheRead = Math.min(rawIn, parseNonNegNumber(last.cached_input_tokens));
    const freshIn = Math.max(0, rawIn - cacheRead) + parseNonNegNumber(last.cache_write_input_tokens);
    const out = parseNonNegNumber(last.output_tokens);
    if (freshIn + cacheRead + out <= 0) continue;

    steps.push({
      inputTokens: freshIn,
      cacheReadTokens: cacheRead,
      outputTokens: out,
      tsMs,
      model: currentModel,
      family: normalizeCodexFamily(currentModel || ''),
    });
  }

  return {
    convId,
    steps,
    firstUserPrompt,
    latestContextCap,
    latestPrimaryLimit,
    latestSecondaryLimit,
    latestIndividualLimit,
    latestPlanType,
  };
}

function discoverDefaultCodexBin(codexDir, explicitBin) {
  if (typeof explicitBin === 'string' && explicitBin.trim()) {
    return explicitBin.trim();
  }
  if (explicitBin === false || process.env.USAGE_HUD_DISABLE_CODEX_RPC === '1') {
    return null;
  }
  const defaultHomeCodex = path.join(os.homedir(), '.codex');
  if (!codexDir || path.resolve(codexDir) !== path.resolve(defaultHomeCodex)) {
    return null;
  }
  const candidates = [
    '/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex',
    '/opt/homebrew/bin/codex',
    '/usr/local/bin/codex',
  ];
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK);
      return c;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function queryAppServerRateLimits(binPath) {
  return new Promise((resolve) => {
    let settled = false;
    let proc = null;
    let rl = null;

    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        rl?.close();
      } catch {
        // Ignore
      }
      try {
        proc?.kill();
      } catch {
        // Ignore
      }
      resolve(val);
    };

    const timer = setTimeout(() => finish(null), RPC_TIMEOUT_MS);
    timer.unref?.();

    try {
      proc = spawn(binPath, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
      proc.unref?.();
    } catch {
      finish(null);
      return;
    }

    proc.on('error', () => finish(null));
    proc.on('exit', () => finish(null));
    proc.stdin.on('error', () => {});

    rl = readline.createInterface({ input: proc.stdout });
    rl.on('line', (line) => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }
      if (msg?.id === 1) {
        try {
          proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized', params: {} })}\n`);
          proc.stdin.write(
            `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read', params: {} })}\n`,
          );
        } catch {
          finish(null);
        }
      } else if (msg?.id === 2) {
        const res = msg.result;
        const payload = res?.rateLimitsByLimitId?.codex || res?.rateLimits || null;
        finish(payload);
      }
    });

    try {
      proc.stdin.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { clientInfo: { name: 'agent-usage-hud', version: '2.0.0' } },
        })}\n`,
      );
    } catch {
      finish(null);
    }
  });
}

export function createCodexScanner({ codexDir, dataDir, appServerBin }) {
  const fileCache = new Map();
  let cachedDbStamp = null;
  let cachedThreadMap = new Map();

  const resolvedAppServerBin = discoverDefaultCodexBin(codexDir, appServerBin);
  const rpcCachePath = dataDir ? path.join(dataDir, 'codex-rate-limits.json') : null;
  let rpcDiskStamp = null;
  let memRpcState = null;
  let inFlightRefresh = null;

  function loadRpcCache() {
    if (!rpcCachePath) return memRpcState;
    let st;
    try {
      st = fs.statSync(rpcCachePath);
    } catch {
      return memRpcState;
    }
    if (!st.isFile()) return memRpcState;
    const stamp = `${st.mtimeMs}:${st.size}`;
    if (stamp === rpcDiskStamp && memRpcState) return memRpcState;
    try {
      const parsed = JSON.parse(fs.readFileSync(rpcCachePath, 'utf8'));
      if (parsed && typeof parsed.fetchedAtMs === 'number' && parsed.rateLimits) {
        rpcDiskStamp = stamp;
        memRpcState = parsed;
      }
    } catch {
      // Ignore corrupt cache
    }
    return memRpcState;
  }

  function saveRpcCache(state) {
    memRpcState = state;
    if (!rpcCachePath) return;
    try {
      fs.mkdirSync(path.dirname(rpcCachePath), { recursive: true });
      const tmp = `${rpcCachePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      fs.renameSync(tmp, rpcCachePath);
      const st = fs.statSync(rpcCachePath);
      rpcDiskStamp = `${st.mtimeMs}:${st.size}`;
    } catch {
      // Non-fatal
    }
  }

  async function refresh(nowMs = Date.now()) {
    if (!resolvedAppServerBin) return null;
    const existing = loadRpcCache();
    if (existing && nowMs - existing.fetchedAtMs < RPC_CACHE_TTL_MS) {
      return existing;
    }
    if (inFlightRefresh) return inFlightRefresh;

    inFlightRefresh = (async () => {
      try {
        const rateLimits = await queryAppServerRateLimits(resolvedAppServerBin);
        if (rateLimits && typeof rateLimits === 'object') {
          const nextState = { fetchedAtMs: nowMs, rateLimits };
          saveRpcCache(nextState);
          return nextState;
        }
        return existing || null;
      } finally {
        inFlightRefresh = null;
      }
    })();

    return inFlightRefresh;
  }

  function hasFreshCache(nowMs = Date.now()) {
    if (!resolvedAppServerBin) return true;
    const existing = loadRpcCache();
    return Boolean(existing && nowMs - existing.fetchedAtMs < RPC_CACHE_TTL_MS);
  }

  function loadThreadsCatalog() {
    if (!DatabaseSync || !codexDir) return new Map();
    const dbPath = path.join(codexDir, 'state_5.sqlite');
    let dbStat;
    try {
      dbStat = fs.statSync(dbPath);
    } catch {
      cachedDbStamp = null;
      cachedThreadMap = new Map();
      return cachedThreadMap;
    }
    if (!dbStat.isFile()) return new Map();

    let walMtime = 0;
    let walSize = 0;
    try {
      const ws = fs.statSync(`${dbPath}-wal`);
      walMtime = ws.mtimeMs;
      walSize = ws.size;
    } catch {
      // No WAL
    }

    const stamp = `${dbStat.mtimeMs}:${dbStat.size}:${walMtime}:${walSize}`;
    if (stamp === cachedDbStamp) return cachedThreadMap;

    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db
        .prepare('SELECT id, name, title, model, attached_thread_parent_id FROM threads')
        .all();
      const map = new Map();
      for (const r of rows) {
        if (typeof r.id !== 'string' || !r.id) continue;
        map.set(r.id, {
          title: cleanCodexThreadTitle(r.name, r.title),
          model: typeof r.model === 'string' && r.model.trim() ? r.model.trim() : null,
          isChild:
            typeof r.attached_thread_parent_id === 'string' &&
            r.attached_thread_parent_id.trim() !== '',
        });
      }
      cachedDbStamp = stamp;
      cachedThreadMap = map;
    } catch {
      // Keep previous cache on transient lock
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore
      }
    }
    return cachedThreadMap;
  }

  function resolveOfficialWindow(candidate, nowMs, maxAgeMs) {
    if (!candidate) return null;
    if (typeof candidate.resetsAtSec === 'number' && Number.isFinite(candidate.resetsAtSec)) {
      const remMs = candidate.resetsAtSec * 1000 - nowMs;
      if (remMs <= 0) return null;
      return {
        usedPercent: candidate.usedPercent,
        nextReleaseInSec: Math.max(0, Math.round(remMs / 1000)),
      };
    }
    if (nowMs - candidate.tsMs <= maxAgeMs) {
      return {
        usedPercent: candidate.usedPercent,
        nextReleaseInSec: null,
      };
    }
    return null;
  }

  function resolveMonthlyQuota(candidate, nowMs) {
    if (!candidate) return null;
    let nextReleaseInSec = null;
    let resetCalibrated = false;
    if (typeof candidate.resetsAtSec === 'number' && Number.isFinite(candidate.resetsAtSec)) {
      const remMs = candidate.resetsAtSec * 1000 - nowMs;
      if (remMs <= 0) return null;
      nextReleaseInSec = Math.max(0, Math.round(remMs / 1000));
      resetCalibrated = true;
    } else if (nowMs - candidate.tsMs > 31 * 86400 * 1000) {
      return null;
    }
    return {
      official: true,
      unit: candidate.unit,
      used: candidate.used,
      limit: candidate.limit,
      usedPct: candidate.usedPct,
      usedPctInt: candidate.usedPctInt,
      remainingPct: candidate.remainingPct,
      nextReleaseInSec,
      resetCalibrated,
    };
  }

  function scan(config = {}, nowMs = Date.now()) {
    const conversations = [];
    let bestPrimary = null;
    let bestSecondary = null;
    let bestIndividual = null;
    let planType = null;
    let contextRef = 258_400;

    if (!codexDir || !fs.existsSync(codexDir)) {
      fileCache.clear();
    } else {
      const threadMap = loadThreadsCatalog();
      const files = [
        ...walkRolloutFiles(path.join(codexDir, 'sessions')),
        ...walkRolloutFiles(path.join(codexDir, 'archived_sessions')),
      ];

      const seen = new Set();

      for (const filePath of files) {
        let stat;
        try {
          stat = fs.statSync(filePath);
        } catch {
          continue;
        }
        if (!stat.isFile()) continue;

        seen.add(filePath);
        let rec = fileCache.get(filePath);
        if (!rec || rec.mtimeMs !== stat.mtimeMs || rec.size !== stat.size) {
          let rawText = '';
          try {
            rawText = fs.readFileSync(filePath, 'utf8');
          } catch {
            continue;
          }
          const parsed = parseCodexRollout(rawText, stat.mtimeMs, path.basename(filePath, '.jsonl'));
          rec = {
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            ...parsed,
          };
          fileCache.set(filePath, rec);
        }

        if (rec.latestPlanType) planType = rec.latestPlanType;
        if (rec.latestContextCap > 0) contextRef = rec.latestContextCap;
        if (rec.latestPrimaryLimit && (!bestPrimary || rec.latestPrimaryLimit.tsMs > bestPrimary.tsMs)) {
          bestPrimary = rec.latestPrimaryLimit;
        }
        if (rec.latestSecondaryLimit && (!bestSecondary || rec.latestSecondaryLimit.tsMs > bestSecondary.tsMs)) {
          bestSecondary = rec.latestSecondaryLimit;
        }
        if (rec.latestIndividualLimit && (!bestIndividual || rec.latestIndividualLimit.tsMs > bestIndividual.tsMs)) {
          bestIndividual = rec.latestIndividualLimit;
        }

        const metaInfo = threadMap.get(rec.convId);
        const steps =
          metaInfo?.model && rec.steps.some((s) => !s.model)
            ? rec.steps.map((s) =>
                s.model ? s : { ...s, model: metaInfo.model, family: normalizeCodexFamily(metaInfo.model) },
              )
            : rec.steps;

        conversations.push({
          convId: rec.convId,
          mtimeMs: rec.mtimeMs,
          steps,
          title: metaInfo?.title || rec.firstUserPrompt || `#${String(rec.convId).slice(0, 6)}`,
          isSubagent: Boolean(metaInfo?.isChild),
        });
      }

      for (const key of fileCache.keys()) {
        if (!seen.has(key)) fileCache.delete(key);
      }
    }

    const rpcState = loadRpcCache();
    if (rpcState?.rateLimits && typeof rpcState.rateLimits === 'object') {
      const rl = rpcState.rateLimits;
      const rpcTs = rpcState.fetchedAtMs;
      const pType = rl.planType ?? rl.plan_type;
      if (typeof pType === 'string' && pType) planType = pType;

      const pUsed = rl.primary?.usedPercent ?? rl.primary?.used_percent;
      if (typeof pUsed === 'number' && Number.isFinite(pUsed) && (!bestPrimary || rpcTs >= bestPrimary.tsMs)) {
        const pRst = rl.primary?.resetsAt ?? rl.primary?.resets_at;
        bestPrimary = {
          usedPercent: pUsed,
          resetsAtSec: typeof pRst === 'number' ? pRst : null,
          tsMs: rpcTs,
        };
      }

      const sUsed = rl.secondary?.usedPercent ?? rl.secondary?.used_percent;
      if (typeof sUsed === 'number' && Number.isFinite(sUsed) && (!bestSecondary || rpcTs >= bestSecondary.tsMs)) {
        const sRst = rl.secondary?.resetsAt ?? rl.secondary?.resets_at;
        bestSecondary = {
          usedPercent: sUsed,
          resetsAtSec: typeof sRst === 'number' ? sRst : null,
          tsMs: rpcTs,
        };
      }

      const indiv = normalizeIndividualLimit(rl.individualLimit ?? rl.individual_limit, rpcTs);
      if (indiv && (!bestIndividual || rpcTs >= bestIndividual.tsMs)) {
        bestIndividual = indiv;
      }
    }

    const official5h = resolveOfficialWindow(bestPrimary, nowMs, 5 * 3600 * 1000);
    const official7d = resolveOfficialWindow(bestSecondary, nowMs, 7 * 86400 * 1000);
    const monthlyQuota = resolveMonthlyQuota(bestIndividual, nowMs);

    return aggregateProviderSnapshot({
      provider: 'codex',
      conversations,
      config,
      nowMs,
      familyLabels: CODEX_FAMILY_LABELS,
      defaultLimit5h: 5_000_000,
      defaultLimit7d: 40_000_000,
      contextRef,
      warnCtx: Math.round(contextRef * 0.62),
      critCtx: Math.round(contextRef * 0.85),
      official5h,
      official7d,
      monthlyQuota,
      meta: { planType },
    });
  }

  return { scan, refresh, hasFreshCache };
}
