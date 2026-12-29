import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = createRequire(import.meta.url)('node:sqlite'));
} catch {
  DatabaseSync = null;
}

export const FAMILY_LABELS = {
  neon: 'Gemini 4 Neon',
  carbon: 'Gemini 4 Carbon',
  helium: 'Gemini 4 Helium',
  hydrogen: 'Gemini 4 Hydrogen',
  other: 'Other Models',
};

export const ACTIVE_SESSION_WINDOW_MS = 12 * 3600 * 1000;

export function normalizeModelFamily(modelId = '') {
  const lower = String(modelId).toLowerCase();
  if (lower.includes('neon')) return 'neon';
  if (lower.includes('carbon')) return 'carbon';
  if (lower.includes('helium')) return 'helium';
  if (lower.includes('hydrogen')) return 'hydrogen';
  return 'other';
}

function round1(val) {
  return Math.round(val * 10) / 10;
}

function parseNonNegNumber(val) {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

export function extractPromptTitle(rawContent) {
  if (typeof rawContent !== 'string' || !rawContent.trim()) return null;
  const tagMatch = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i.exec(rawContent);
  const body = tagMatch ? tagMatch[1] : rawContent;
  const clean = body.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  if (/^\/[a-z0-9_-]+(?:\s|$)/i.test(clean)) return null;
  return Array.from(clean).slice(0, 42).join('');
}

function parseTranscriptData(rawText, fallbackMs) {
  const steps = [];
  let title = null;
  let trailingCheckpoint = null;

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

    if (!title && rec.source === 'USER_EXPLICIT' && typeof rec.content === 'string') {
      title = extractPromptTitle(rec.content);
    }

    if (rec.type === 'CHECKPOINT') {
      const parsedCpTs = rec.created_at ? Date.parse(rec.created_at) : Number.NaN;
      trailingCheckpoint = {
        outputTokens: parseNonNegNumber(rec.output_tokens),
        tsMs: Number.isFinite(parsedCpTs) ? parsedCpTs : fallbackMs,
      };
      continue;
    }

    if (rec.source !== 'MODEL') continue;

    const hasTokenField =
      typeof rec.input_tokens === 'number' ||
      typeof rec.cache_read_tokens === 'number' ||
      typeof rec.output_tokens === 'number';
    if (!hasTokenField) continue;

    const inputTokens = parseNonNegNumber(rec.input_tokens);
    const cacheReadTokens = parseNonNegNumber(rec.cache_read_tokens);
    const outputTokens = parseNonNegNumber(rec.output_tokens);
    const parsedTs = rec.created_at ? Date.parse(rec.created_at) : Number.NaN;
    const tsMs = Number.isFinite(parsedTs) ? parsedTs : fallbackMs;
    const model = typeof rec.model === 'string' && rec.model.trim() ? rec.model.trim() : null;
    const family = normalizeModelFamily(model || '');

    steps.push({
      inputTokens,
      cacheReadTokens,
      outputTokens,
      tsMs,
      model,
      family,
    });
    trailingCheckpoint = null;
  }

  return { steps, title, trailingCheckpoint };
}

function collectSpawnedSubagents(convDir) {
  const subDir = path.join(convDir, '.system_generated', 'subagents');
  let files;
  try {
    files = fs.readdirSync(subDir);
  } catch {
    return [];
  }
  const ids = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(subDir, f), 'utf8'));
      if (typeof parsed?.conversationId === 'string' && parsed.conversationId) {
        ids.push(parsed.conversationId);
        continue;
      }
    } catch {
      // Fallback to filename stem
    }
    ids.push(f.slice(0, -5));
  }
  return ids;
}

export function createUsageScanner({ brainDir, summariesDbPath }) {
  const fileCache = new Map();
  const resolvedDbPath =
    summariesDbPath || (brainDir ? path.join(path.dirname(brainDir), 'conversation_summaries.db') : null);
  let cachedDbStamp = null;
  let cachedSummaryCatalog = { titleMap: new Map(), dbSubagentIds: new Set() };

  function loadSummaryCatalog() {
    if (!DatabaseSync || !resolvedDbPath) {
      return { titleMap: new Map(), dbSubagentIds: new Set() };
    }
    let dbStat;
    try {
      dbStat = fs.statSync(resolvedDbPath);
    } catch {
      cachedDbStamp = null;
      cachedSummaryCatalog = { titleMap: new Map(), dbSubagentIds: new Set() };
      return cachedSummaryCatalog;
    }
    if (!dbStat.isFile()) {
      return { titleMap: new Map(), dbSubagentIds: new Set() };
    }

    let walMtime = 0;
    let walSize = 0;
    try {
      const walStat = fs.statSync(`${resolvedDbPath}-wal`);
      walMtime = walStat.mtimeMs;
      walSize = walStat.size;
    } catch {
      // No WAL file present
    }

    const stamp = `${dbStat.mtimeMs}:${dbStat.size}:${walMtime}:${walSize}`;
    if (stamp === cachedDbStamp) {
      return cachedSummaryCatalog;
    }

    let db = null;
    try {
      db = new DatabaseSync(resolvedDbPath, { readOnly: true });
      const rows = db
        .prepare(
          'SELECT conversation_id, title, parent_conversation_id, nesting_depth FROM conversation_summaries',
        )
        .all();
      const titleMap = new Map();
      const dbSubagentIds = new Set();
      for (const row of rows) {
        const cid = typeof row.conversation_id === 'string' ? row.conversation_id : '';
        if (!cid) continue;
        const cleanTitle =
          typeof row.title === 'string' ? row.title.replace(/\s+/g, ' ').trim() : '';
        if (cleanTitle) {
          titleMap.set(cid, cleanTitle);
        }
        const hasParent =
          typeof row.parent_conversation_id === 'string' && row.parent_conversation_id.trim() !== '';
        const depth = Number(row.nesting_depth) || 0;
        if (hasParent || depth > 0) {
          dbSubagentIds.add(cid);
        }
      }
      cachedDbStamp = stamp;
      cachedSummaryCatalog = { titleMap, dbSubagentIds };
    } catch {
      // Keep previous or empty catalog if SQLite is transiently unavailable
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close errors
      }
    }

    return cachedSummaryCatalog;
  }

  function loadConversations() {
    if (!brainDir || !fs.existsSync(brainDir)) {
      fileCache.clear();
      return { conversations: [], subagentIds: new Set() };
    }

    let entries;
    try {
      entries = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      return { conversations: [], subagentIds: new Set() };
    }

    const seenPaths = new Set();
    const conversations = [];
    const subagentIds = new Set();

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const convId = entry.name;
      if (convId.startsWith('.')) continue;

      const convDir = path.join(brainDir, convId);
      for (const sid of collectSpawnedSubagents(convDir)) {
        subagentIds.add(sid);
      }

      const transcriptPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
      let stat;
      try {
        stat = fs.statSync(transcriptPath);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;

      seenPaths.add(transcriptPath);
      const cached = fileCache.get(transcriptPath);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        conversations.push(cached);
        continue;
      }

      let rawText = '';
      try {
        rawText = fs.readFileSync(transcriptPath, 'utf8');
      } catch {
        continue;
      }

      const { steps, title, trailingCheckpoint } = parseTranscriptData(rawText, stat.mtimeMs);
      const record = {
        convId,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        steps,
        title,
        trailingCheckpoint,
      };
      fileCache.set(transcriptPath, record);
      conversations.push(record);
    }

    for (const key of fileCache.keys()) {
      if (!seenPaths.has(key)) {
        fileCache.delete(key);
      }
    }

    const { titleMap, dbSubagentIds } = loadSummaryCatalog();
    for (const sid of dbSubagentIds) {
      subagentIds.add(sid);
    }

    return { conversations, subagentIds, titleMap };
  }

  function buildSessionInfo(conv, officialTitle) {
    const last = conv.steps[conv.steps.length - 1];
    let sumIn = 0;
    let sumCache = 0;
    for (const s of conv.steps) {
      sumIn += s.inputTokens;
      sumCache += s.cacheReadTokens;
    }
    const promptTotal = sumIn + sumCache;
    const rawCtx = last.inputTokens + last.cacheReadTokens;
    const justCompacted = Boolean(conv.trailingCheckpoint);
    const contextWindowTokens = justCompacted
      ? Math.min(rawCtx, 20_000 + conv.trailingCheckpoint.outputTokens)
      : rawCtx;
    const lastActivityMs = justCompacted
      ? Math.max(last.tsMs, conv.trailingCheckpoint.tsMs)
      : last.tsMs;

    return {
      conversationId: conv.convId,
      title: officialTitle || conv.title || `#${conv.convId.slice(0, 6)}`,
      model: last.model,
      modelLabel: FAMILY_LABELS[last.family] || last.model || 'Unknown',
      contextWindowTokens,
      lastOutputTokens: last.outputTokens,
      cacheHitRate: promptTotal > 0 ? round1((sumCache / promptTotal) * 100) : 0,
      turns: conv.steps.length,
      justCompacted,
      lastActiveAt: new Date(lastActivityMs).toISOString(),
      _lastActivityMs: lastActivityMs,
      _mtimeMs: conv.mtimeMs,
    };
  }

  function stripInternalSessionFields(info) {
    const { _lastActivityMs, _mtimeMs, ...pub } = info;
    return pub;
  }

  function scan(config = {}, nowMs = Date.now()) {
    const cacheWeight =
      typeof config.cacheWeight === 'number' && Number.isFinite(config.cacheWeight)
        ? Math.max(0, Math.min(1, config.cacheWeight))
        : 0.1;
    const modelWeights = {
      neon: 1,
      carbon: 1,
      helium: 1,
      hydrogen: 1,
      other: 1,
      ...(config.modelWeights || {}),
    };
    const limit5h = parseNonNegNumber(config.limit5h) || 5_000_000;
    const limit7d = parseNonNegNumber(config.limit7d) || 250_000_000;
    const calibrated5h = Boolean(config.calibrated5h);
    const calibrated7d = Boolean(config.calibrated7d);

    const weekMs = 7 * 86400 * 1000;
    const cutoff5m = nowMs - 5 * 60 * 1000;
    const cutoff1h = nowMs - 3600 * 1000;
    const cutoff5h = nowMs - 5 * 3600 * 1000;
    const cutoff24h = nowMs - 24 * 3600 * 1000;
    const cutoff7d = nowMs - weekMs;
    const cutoffActiveSessions = nowMs - ACTIVE_SESSION_WINDOW_MS;

    // Resolve rolling or anchored 7-day cycle start & next reset timestamp automatically
    let activeCycleStart7dMs = null;
    let effectiveResetAt7dMs =
      typeof config.resetAt7dMs === 'number' && Number.isFinite(config.resetAt7dMs) && config.resetAt7dMs > 0
        ? Math.round(config.resetAt7dMs)
        : null;

    if (effectiveResetAt7dMs !== null && nowMs >= effectiveResetAt7dMs) {
      let latestStart = effectiveResetAt7dMs;
      while (latestStart + weekMs <= nowMs) {
        latestStart += weekMs;
      }
      activeCycleStart7dMs = latestStart;
      effectiveResetAt7dMs = latestStart + weekMs;
    } else if (
      typeof config.cycleStart7dMs === 'number' &&
      Number.isFinite(config.cycleStart7dMs) &&
      config.cycleStart7dMs > 0 &&
      config.cycleStart7dMs <= nowMs
    ) {
      activeCycleStart7dMs = Math.round(config.cycleStart7dMs);
    }

    const effectiveCutoff7d =
      activeCycleStart7dMs !== null ? Math.max(cutoff7d, activeCycleStart7dMs) : cutoff7d;

    const acc5m = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, effectiveTokens: 0, turns: 0 };
    const acc1h = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, effectiveTokens: 0, turns: 0 };
    const acc5h = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, effectiveTokens: 0, turns: 0 };
    const acc24h = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, effectiveTokens: 0, turns: 0 };
    const acc7d = { inputTokens: 0, cacheReadTokens: 0, outputTokens: 0, effectiveTokens: 0, turns: 0 };
    let earliest5hTsMs = null;
    let earliest7dTsMs = null;

    const modelBuckets7d = new Map();
    const sessionInfos = [];

    const { conversations, subagentIds, titleMap } = loadConversations();

    for (const conv of conversations) {
      if (conv.steps.length === 0) continue;
      sessionInfos.push(buildSessionInfo(conv, titleMap.get(conv.convId)));

      for (const step of conv.steps) {
        const mult =
          typeof modelWeights[step.family] === 'number' && Number.isFinite(modelWeights[step.family])
            ? Math.max(0, modelWeights[step.family])
            : 1;
        const stepEff = (step.inputTokens + step.cacheReadTokens * cacheWeight + step.outputTokens) * mult;
        const hasAnyTokens = step.inputTokens + step.cacheReadTokens + step.outputTokens > 0;

        if (step.tsMs >= effectiveCutoff7d) {
          acc7d.inputTokens += step.inputTokens;
          acc7d.cacheReadTokens += step.cacheReadTokens;
          acc7d.outputTokens += step.outputTokens;
          acc7d.effectiveTokens += stepEff;
          acc7d.turns += 1;

          if (hasAnyTokens && (earliest7dTsMs === null || step.tsMs < earliest7dTsMs)) {
            earliest7dTsMs = step.tsMs;
          }

          const prev = modelBuckets7d.get(step.family) || {
            family: step.family,
            label: FAMILY_LABELS[step.family] || FAMILY_LABELS.other,
            effectiveTokens: 0,
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
            turns: 0,
          };
          prev.effectiveTokens += stepEff;
          prev.inputTokens += step.inputTokens;
          prev.cacheReadTokens += step.cacheReadTokens;
          prev.outputTokens += step.outputTokens;
          prev.turns += 1;
          modelBuckets7d.set(step.family, prev);
        }

        if (step.tsMs >= cutoff24h) {
          acc24h.inputTokens += step.inputTokens;
          acc24h.cacheReadTokens += step.cacheReadTokens;
          acc24h.outputTokens += step.outputTokens;
          acc24h.effectiveTokens += stepEff;
          acc24h.turns += 1;
        }

        if (step.tsMs >= cutoff5h) {
          acc5h.inputTokens += step.inputTokens;
          acc5h.cacheReadTokens += step.cacheReadTokens;
          acc5h.outputTokens += step.outputTokens;
          acc5h.effectiveTokens += stepEff;
          acc5h.turns += 1;

          if (hasAnyTokens && (earliest5hTsMs === null || step.tsMs < earliest5hTsMs)) {
            earliest5hTsMs = step.tsMs;
          }
        }

        if (step.tsMs >= cutoff1h) {
          acc1h.inputTokens += step.inputTokens;
          acc1h.cacheReadTokens += step.cacheReadTokens;
          acc1h.outputTokens += step.outputTokens;
          acc1h.effectiveTokens += stepEff;
          acc1h.turns += 1;
        }

        if (step.tsMs >= cutoff5m) {
          acc5m.inputTokens += step.inputTokens;
          acc5m.cacheReadTokens += step.cacheReadTokens;
          acc5m.outputTokens += step.outputTokens;
          acc5m.effectiveTokens += stepEff;
          acc5m.turns += 1;
        }
      }
    }

    const resolveResetTimer = (anchorMs, earliestTsMs, windowSpanMs) => {
      if (typeof anchorMs === 'number' && Number.isFinite(anchorMs) && anchorMs > nowMs) {
        return {
          nextReleaseInSec: Math.max(0, Math.round((anchorMs - nowMs) / 1000)),
          resetCalibrated: true,
        };
      }
      if (earliestTsMs !== null) {
        return {
          nextReleaseInSec: Math.max(0, Math.round((earliestTsMs + windowSpanMs - nowMs) / 1000)),
          resetCalibrated: false,
        };
      }
      return { nextReleaseInSec: null, resetCalibrated: false };
    };

    const buildWindowStats = (acc, limitTokens, calibrated, resetInfo) => {
      const effectiveTokens = Math.round(acc.effectiveTokens);
      const totalPrompt = acc.inputTokens + acc.cacheReadTokens;
      const cacheHitRate = totalPrompt > 0 ? round1((acc.cacheReadTokens / totalPrompt) * 100) : 0;
      const quotaPct = limitTokens > 0 ? round1((effectiveTokens / limitTokens) * 100) : 0;
      return {
        inputTokens: acc.inputTokens,
        cacheReadTokens: acc.cacheReadTokens,
        outputTokens: acc.outputTokens,
        effectiveTokens,
        limitTokens,
        calibrated,
        quotaPct,
        cacheHitRate,
        turns: acc.turns,
        nextReleaseInSec: resetInfo.nextReleaseInSec,
        resetCalibrated: resetInfo.resetCalibrated,
      };
    };

    const reset5h = resolveResetTimer(config.resetAt5hMs, earliest5hTsMs, 5 * 3600 * 1000);
    const reset7d = resolveResetTimer(effectiveResetAt7dMs, earliest7dTsMs, weekMs);

    const window5h = {
      ...buildWindowStats(acc5h, limit5h, calibrated5h, reset5h),
      burnRatePerHour: Math.round(acc5h.effectiveTokens / 5),
    };
    const window7d = {
      ...buildWindowStats(acc7d, limit7d, calibrated7d, reset7d),
      cycleStartAt: activeCycleStart7dMs !== null ? new Date(activeCycleStart7dMs).toISOString() : null,
    };

    const mainSessions = sessionInfos.filter((s) => !subagentIds.has(s.conversationId));
    const candidateBase = mainSessions.length > 0 ? mainSessions : sessionInfos;
    const recentActive = candidateBase
      .filter((s) => s._lastActivityMs >= cutoffActiveSessions)
      .sort(
        (a, b) =>
          b.contextWindowTokens - a.contextWindowTokens ||
          b._lastActivityMs - a._lastActivityMs ||
          b._mtimeMs - a._mtimeMs,
      );

    let activeSession = {
      conversationId: null,
      title: '—',
      model: null,
      modelLabel: '—',
      contextWindowTokens: 0,
      lastOutputTokens: 0,
      cacheHitRate: 0,
      turns: 0,
      justCompacted: false,
      lastActiveAt: null,
    };
    let activeSessions = [];

    if (recentActive.length > 0) {
      activeSession = stripInternalSessionFields(recentActive[0]);
      activeSessions = recentActive.slice(0, 5).map(stripInternalSessionFields);
    } else if (candidateBase.length > 0) {
      const mostRecent = [...candidateBase].sort(
        (a, b) => b._lastActivityMs - a._lastActivityMs || b._mtimeMs - a._mtimeMs,
      )[0];
      activeSession = stripInternalSessionFields(mostRecent);
      activeSessions = [activeSession];
    }

    const activeSessionSummary = {
      totalActive: recentActive.length,
      warnCount: recentActive.filter((s) => s.contextWindowTokens >= 220_000).length,
      critCount: recentActive.filter((s) => s.contextWindowTokens >= 340_000).length,
    };

    const totalModelEff7d = Array.from(modelBuckets7d.values()).reduce((s, b) => s + b.effectiveTokens, 0);
    const byModel7d = Array.from(modelBuckets7d.values())
      .filter((b) => b.effectiveTokens > 0)
      .sort((a, b) => b.effectiveTokens - a.effectiveTokens)
      .map((b) => ({
        family: b.family,
        label: b.label,
        effectiveTokens: Math.round(b.effectiveTokens),
        turns: b.turns,
        sharePct: totalModelEff7d > 0 ? round1((b.effectiveTokens / totalModelEff7d) * 100) : 0,
      }));

    const total5m = acc5m.inputTokens + acc5m.cacheReadTokens + acc5m.outputTokens;
    const window5m = {
      inputTokens: acc5m.inputTokens,
      cacheReadTokens: acc5m.cacheReadTokens,
      outputTokens: acc5m.outputTokens,
      totalTokens: total5m,
      tpm: Math.round(total5m / 5),
      turns: acc5m.turns,
    };

    const window1h = {
      inputTokens: acc1h.inputTokens,
      cacheReadTokens: acc1h.cacheReadTokens,
      outputTokens: acc1h.outputTokens,
      totalPromptTokens: acc1h.inputTokens + acc1h.cacheReadTokens,
      effectiveTokens: Math.round(acc1h.effectiveTokens),
      turns: acc1h.turns,
    };

    const prompt24h = acc24h.inputTokens + acc24h.cacheReadTokens;
    const window24h = {
      inputTokens: acc24h.inputTokens,
      cacheReadTokens: acc24h.cacheReadTokens,
      outputTokens: acc24h.outputTokens,
      effectiveTokens: Math.round(acc24h.effectiveTokens),
      cacheHitRate: prompt24h > 0 ? round1((acc24h.cacheReadTokens / prompt24h) * 100) : 0,
      turns: acc24h.turns,
    };

    return {
      provider: 'gemini',
      generatedAt: new Date(nowMs).toISOString(),
      contextRef: 400_000,
      warnCtx: 220_000,
      critCtx: 340_000,
      cacheWeight,
      costUsd7d: null,
      meta: {},
      window5m,
      window1h,
      window5h,
      window24h,
      window7d,
      activeSession,
      activeSessions,
      activeSessionSummary,
      byModel7d,
      byType5h: {
        inputTokens: window5h.inputTokens,
        cacheReadTokens: window5h.cacheReadTokens,
        outputTokens: window5h.outputTokens,
      },
    };
  }

  return { scan };
}
