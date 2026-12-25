import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  aggregateProviderSnapshot,
  cleanPromptSnippet,
  parseNonNegNumber,
} from '../window-aggregator.mjs';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = createRequire(import.meta.url)('node:sqlite'));
} catch {
  DatabaseSync = null;
}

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

function parseCodexRollout(rawText, fallbackMs, fallbackConvId) {
  let convId = fallbackConvId;
  let currentModel = null;
  let firstUserPrompt = null;
  let lastTotalTokens = -1;
  let latestContextCap = 258_400;
  let latestPrimaryLimit = null;
  let latestSecondaryLimit = null;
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
      if (typeof rl.plan_type === 'string' && rl.plan_type) {
        latestPlanType = rl.plan_type;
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
    latestPlanType,
  };
}

export function createCodexScanner({ codexDir }) {
  const fileCache = new Map();
  let cachedDbStamp = null;
  let cachedThreadMap = new Map();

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

  function scan(config = {}, nowMs = Date.now()) {
    if (!codexDir || !fs.existsSync(codexDir)) {
      fileCache.clear();
      return aggregateProviderSnapshot({
        provider: 'codex',
        conversations: [],
        config,
        nowMs,
        familyLabels: CODEX_FAMILY_LABELS,
        defaultLimit5h: 5_000_000,
        defaultLimit7d: 40_000_000,
        contextRef: 258_400,
        warnCtx: 160_000,
        critCtx: 220_000,
      });
    }

    const threadMap = loadThreadsCatalog();
    const files = [
      ...walkRolloutFiles(path.join(codexDir, 'sessions')),
      ...walkRolloutFiles(path.join(codexDir, 'archived_sessions')),
    ];

    const seen = new Set();
    const conversations = [];
    let bestPrimary = null;
    let bestSecondary = null;
    let planType = null;
    let contextRef = 258_400;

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

    const official5h = resolveOfficialWindow(bestPrimary, nowMs, 5 * 3600 * 1000);
    const official7d = resolveOfficialWindow(bestSecondary, nowMs, 7 * 86400 * 1000);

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
      meta: { planType },
    });
  }

  return { scan };
}
