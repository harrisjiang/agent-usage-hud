import fs from 'node:fs';
import path from 'node:path';
import {
  aggregateProviderSnapshot,
  cleanPromptSnippet,
  parseNonNegNumber,
} from '../window-aggregator.mjs';

export const CLAUDE_FAMILY_LABELS = {
  opus: 'Claude Opus',
  sonnet: 'Claude Sonnet',
  haiku: 'Claude Haiku',
  other: 'Claude Other',
};

const DEFAULT_CLAUDE_WEIGHTS = Object.freeze({
  opus: 1,
  sonnet: 1,
  haiku: 0.3,
  other: 1,
});

export function normalizeClaudeFamily(modelId = '') {
  const lower = String(modelId).toLowerCase();
  if (lower.includes('opus')) return 'opus';
  if (lower.includes('sonnet')) return 'sonnet';
  if (lower.includes('haiku')) return 'haiku';
  return 'other';
}

function walkJsonlFiles(dirPath, acc = []) {
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') && e.name !== '.claude') continue;
    const full = path.join(dirPath, e.name);
    if (e.isDirectory()) {
      walkJsonlFiles(full, acc);
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      acc.push(full);
    }
  }
  return acc;
}

function extractClaudeUserText(msg) {
  if (!msg) return null;
  const content = msg.content;
  if (typeof content === 'string') return cleanPromptSnippet(content);
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        const s = cleanPromptSnippet(block.text);
        if (s) return s;
      }
    }
  }
  return null;
}

function parseClaudeJsonl(rawText, fallbackMs, isSubagentPath) {
  const byMessageKey = new Map();
  let customTitle = null;
  let firstUserPrompt = null;
  let latestCostUsd = null;
  let hasSidechainFlag = isSubagentPath;
  let trailingCompactTsMs = null;
  let anonIdx = 0;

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

    if (rec.isSidechain === true) {
      hasSidechainFlag = true;
    }

    if (rec.type === 'custom-title' && typeof rec.customTitle === 'string' && rec.customTitle.trim()) {
      customTitle = rec.customTitle.trim();
      continue;
    }
    if (!customTitle && rec.type === 'agent-name' && typeof rec.agentName === 'string' && rec.agentName.trim()) {
      customTitle = rec.agentName.trim();
      continue;
    }

    if (!firstUserPrompt && rec.type === 'user' && rec.message) {
      firstUserPrompt = extractClaudeUserText(rec.message);
      continue;
    }

    if (rec.type === 'cost-state' && typeof rec.totalCostUSD === 'number' && Number.isFinite(rec.totalCostUSD)) {
      latestCostUsd = Math.max(0, rec.totalCostUSD);
      continue;
    }

    if (rec.type === 'system' && rec.subtype === 'compact_boundary') {
      const cpTs = rec.timestamp ? Date.parse(rec.timestamp) : Number.NaN;
      trailingCompactTsMs = Number.isFinite(cpTs) ? cpTs : fallbackMs;
      continue;
    }

    if (rec.type !== 'assistant') continue;
    const msg = rec.message;
    if (!msg || typeof msg !== 'object' || !msg.usage || typeof msg.usage !== 'object') continue;

    const u = msg.usage;
    const freshIn =
      parseNonNegNumber(u.input_tokens) + parseNonNegNumber(u.cache_creation_input_tokens);
    const cacheRead = parseNonNegNumber(u.cache_read_input_tokens);
    const out = parseNonNegNumber(u.output_tokens);
    if (freshIn + cacheRead + out <= 0) continue;

    const parsedTs = rec.timestamp ? Date.parse(rec.timestamp) : Number.NaN;
    const tsMs = Number.isFinite(parsedTs) ? parsedTs : fallbackMs;
    const model = typeof msg.model === 'string' && msg.model.trim() ? msg.model.trim() : null;
    const family = normalizeClaudeFamily(model || '');
    const key = typeof msg.id === 'string' && msg.id ? msg.id : `__anon_${anonIdx++}`;

    // Overwrite same message.id while preserving first insertion order in Map
    byMessageKey.set(key, {
      inputTokens: freshIn,
      cacheReadTokens: cacheRead,
      outputTokens: out,
      tsMs,
      model,
      family,
    });
    trailingCompactTsMs = null;
  }

  const steps = Array.from(byMessageKey.values());
  return {
    steps,
    title: customTitle || firstUserPrompt,
    isSubagent: hasSidechainFlag,
    justCompacted: trailingCompactTsMs !== null,
    lastExtraTsMs: trailingCompactTsMs || 0,
    latestCostUsd,
  };
}

function loadActiveSessionNames(claudeDir) {
  if (!claudeDir) return new Map();
  const sessDir = path.join(claudeDir, 'sessions');
  const map = new Map();
  let files;
  try {
    files = fs.readdirSync(sessDir);
  } catch {
    return map;
  }
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try {
      const d = JSON.parse(fs.readFileSync(path.join(sessDir, f), 'utf8'));
      if (typeof d?.sessionId === 'string' && typeof d?.name === 'string' && d.name.trim()) {
        map.set(d.sessionId, d.name.trim());
      }
    } catch {
      // Ignore malformed session runtime file
    }
  }
  return map;
}

function extractUtilizationField(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const pct =
    typeof entry.utilization_precise === 'number' && Number.isFinite(entry.utilization_precise)
      ? entry.utilization_precise
      : typeof entry.utilization === 'number' && Number.isFinite(entry.utilization)
        ? entry.utilization
        : null;
  if (pct === null) return null;
  const parsedReset = entry.resets_at ? Date.parse(entry.resets_at) : Number.NaN;
  return {
    usedPercent: Math.max(0, pct),
    resetsAtMs: Number.isFinite(parsedReset) ? parsedReset : null,
  };
}

function pickValidOfficialCandidate(candidates, nowMs, windowSpanMs) {
  const valid = candidates.filter((c) => {
    if (!c || !Number.isFinite(c.tsMs) || c.tsMs > nowMs + 60_000) return false;
    if (c.resetsAtMs !== null) {
      return c.resetsAtMs > nowMs;
    }
    return nowMs - c.tsMs <= windowSpanMs;
  });
  if (valid.length === 0) return null;
  valid.sort(
    (a, b) =>
      b.tsMs - a.tsMs || (b.resetsAtMs !== null ? 1 : 0) - (a.resetsAtMs !== null ? 1 : 0),
  );
  return valid[0];
}

function sumEffectiveAfter(conversations, afterTsMs, cutoffMs, cacheWeight, modelWeights) {
  let sum = 0;
  for (const conv of conversations) {
    if (!conv.steps) continue;
    for (const step of conv.steps) {
      if (step.tsMs <= afterTsMs || step.tsMs < cutoffMs) continue;
      const mult =
        typeof modelWeights[step.family] === 'number' && Number.isFinite(modelWeights[step.family])
          ? Math.max(0, modelWeights[step.family])
          : 1;
      sum += (step.inputTokens + step.cacheReadTokens * cacheWeight + step.outputTokens) * mult;
    }
  }
  return sum;
}

export function createClaudeScanner({ claudeDir, claudeJsonPath, claudeDesktopDir }) {
  const fileCache = new Map();
  let desktopHistoryCache = { stamp: null, samples: [] };
  let claudeJsonCache = { stamp: null, data: null };

  const parentDir = claudeDir ? path.dirname(claudeDir) : null;
  const resolvedClaudeJsonPath =
    claudeJsonPath !== undefined
      ? claudeJsonPath
      : parentDir
        ? path.join(parentDir, '.claude.json')
        : null;
  const resolvedDesktopHistoryPath =
    claudeDesktopDir !== undefined
      ? claudeDesktopDir
        ? path.join(claudeDesktopDir, 'plan-usage-history.json')
        : null
      : parentDir
        ? path.join(parentDir, 'Library', 'Application Support', 'Claude', 'plan-usage-history.json')
        : null;

  function loadDesktopHistorySamples() {
    if (!resolvedDesktopHistoryPath) return [];
    let st;
    try {
      st = fs.statSync(resolvedDesktopHistoryPath);
    } catch {
      desktopHistoryCache = { stamp: null, samples: [] };
      return [];
    }
    if (!st.isFile()) return [];

    const stamp = `${st.mtimeMs}:${st.size}`;
    if (desktopHistoryCache.stamp === stamp) {
      return desktopHistoryCache.samples;
    }

    try {
      const raw = JSON.parse(fs.readFileSync(resolvedDesktopHistoryPath, 'utf8'));
      const samples = Array.isArray(raw?.samples)
        ? raw.samples
            .filter((s) => s && typeof s.t === 'number' && Number.isFinite(s.t) && s.t > 0 && s.u)
            .map((s) => ({
              tsMs: s.t,
              fh: typeof s.u.fh === 'number' && Number.isFinite(s.u.fh) ? Math.max(0, s.u.fh) : null,
              sd: typeof s.u.sd === 'number' && Number.isFinite(s.u.sd) ? Math.max(0, s.u.sd) : null,
            }))
        : [];
      desktopHistoryCache = { stamp, samples };
    } catch {
      desktopHistoryCache = { stamp, samples: [] };
    }
    return desktopHistoryCache.samples;
  }

  function loadClaudeJsonUtilization() {
    if (!resolvedClaudeJsonPath) return null;
    let st;
    try {
      st = fs.statSync(resolvedClaudeJsonPath);
    } catch {
      claudeJsonCache = { stamp: null, data: null };
      return null;
    }
    if (!st.isFile()) return null;

    const stamp = `${st.mtimeMs}:${st.size}`;
    if (claudeJsonCache.stamp === stamp) {
      return claudeJsonCache.data;
    }

    try {
      const raw = JSON.parse(fs.readFileSync(resolvedClaudeJsonPath, 'utf8'));
      const cu = raw?.cachedUsageUtilization;
      const tsMs = Number(cu?.fetchedAtMs);
      const util = cu?.utilization;
      if (Number.isFinite(tsMs) && tsMs > 0 && util && typeof util === 'object') {
        claudeJsonCache = {
          stamp,
          data: {
            tsMs,
            fiveHour: extractUtilizationField(util.five_hour),
            sevenDay: extractUtilizationField(util.seven_day),
          },
        };
      } else {
        claudeJsonCache = { stamp, data: null };
      }
    } catch {
      claudeJsonCache = { stamp, data: null };
    }
    return claudeJsonCache.data;
  }

  function resolveOfficialOverrides(conversations, config, nowMs) {
    const candidates5h = [];
    const candidates7d = [];

    const samples = loadDesktopHistorySamples();
    let latestSample = null;
    for (const s of samples) {
      if (s.tsMs <= nowMs + 60_000 && (!latestSample || s.tsMs > latestSample.tsMs)) {
        latestSample = s;
      }
    }
    if (latestSample) {
      if (latestSample.fh !== null) {
        candidates5h.push({
          usedPercent: latestSample.fh,
          resetsAtMs: null,
          tsMs: latestSample.tsMs,
        });
      }
      if (latestSample.sd !== null) {
        candidates7d.push({
          usedPercent: latestSample.sd,
          resetsAtMs: null,
          tsMs: latestSample.tsMs,
        });
      }
    }

    const cjUtil = loadClaudeJsonUtilization();
    if (cjUtil) {
      if (cjUtil.fiveHour) {
        candidates5h.push({
          usedPercent: cjUtil.fiveHour.usedPercent,
          resetsAtMs: cjUtil.fiveHour.resetsAtMs,
          tsMs: cjUtil.tsMs,
        });
      }
      if (cjUtil.sevenDay) {
        candidates7d.push({
          usedPercent: cjUtil.sevenDay.usedPercent,
          resetsAtMs: cjUtil.sevenDay.resetsAtMs,
          tsMs: cjUtil.tsMs,
        });
      }
    }

    const span5h = 5 * 3600 * 1000;
    const span7d = 7 * 86400 * 1000;
    const best5h = pickValidOfficialCandidate(candidates5h, nowMs, span5h);
    const best7d = pickValidOfficialCandidate(candidates7d, nowMs, span7d);

    const cacheWeight =
      typeof config.cacheWeight === 'number' && Number.isFinite(config.cacheWeight)
        ? Math.max(0, Math.min(1, config.cacheWeight))
        : 0.1;
    const modelWeights = { ...DEFAULT_CLAUDE_WEIGHTS, ...(config.modelWeights || {}) };
    const limit5h = parseNonNegNumber(config.limit5h) || 5_000_000;
    const limit7d = parseNonNegNumber(config.limit7d) || 45_000_000;

    let official5h = null;
    if (best5h) {
      const postEff5h = sumEffectiveAfter(
        conversations,
        best5h.tsMs,
        nowMs - span5h,
        cacheWeight,
        modelWeights,
      );
      const deltaPct5h = limit5h > 0 ? (postEff5h / limit5h) * 100 : 0;
      official5h = {
        usedPercent: best5h.usedPercent + deltaPct5h,
        nextReleaseInSec:
          best5h.resetsAtMs !== null
            ? Math.max(0, Math.round((best5h.resetsAtMs - nowMs) / 1000))
            : null,
      };
    }

    let official7d = null;
    if (best7d) {
      const postEff7d = sumEffectiveAfter(
        conversations,
        best7d.tsMs,
        nowMs - span7d,
        cacheWeight,
        modelWeights,
      );
      const deltaPct7d = limit7d > 0 ? (postEff7d / limit7d) * 100 : 0;
      official7d = {
        usedPercent: best7d.usedPercent + deltaPct7d,
        nextReleaseInSec:
          best7d.resetsAtMs !== null
            ? Math.max(0, Math.round((best7d.resetsAtMs - nowMs) / 1000))
            : null,
      };
    }

    return { official5h, official7d };
  }

  function scan(config = {}, nowMs = Date.now()) {
    const projectsDir = claudeDir ? path.join(claudeDir, 'projects') : null;
    const conversations = [];
    const cutoff7d = nowMs - 7 * 86400 * 1000;
    let costUsd7d = 0;

    if (!projectsDir || !fs.existsSync(projectsDir)) {
      fileCache.clear();
    } else {
      const sessionNames = loadActiveSessionNames(claudeDir);
      const files = walkJsonlFiles(projectsDir);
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
        const cached = fileCache.get(filePath);
        let rec = cached;
        if (!rec || rec.mtimeMs !== stat.mtimeMs || rec.size !== stat.size) {
          let rawText = '';
          try {
            rawText = fs.readFileSync(filePath, 'utf8');
          } catch {
            continue;
          }
          const convId = path.basename(filePath, '.jsonl');
          const isSubPath = filePath.split(path.sep).includes('subagents');
          const parsed = parseClaudeJsonl(rawText, stat.mtimeMs, isSubPath);
          rec = {
            convId,
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            ...parsed,
            compactedCapTokens: 25_000,
          };
          fileCache.set(filePath, rec);
        }

        const runtimeName = sessionNames.get(rec.convId);
        const enriched = runtimeName && !rec.title ? { ...rec, title: runtimeName } : rec;
        conversations.push(enriched);

        if (
          typeof enriched.latestCostUsd === 'number' &&
          enriched.steps.length > 0 &&
          enriched.steps[enriched.steps.length - 1].tsMs >= cutoff7d
        ) {
          costUsd7d += enriched.latestCostUsd;
        }
      }

      for (const key of fileCache.keys()) {
        if (!seen.has(key)) fileCache.delete(key);
      }
    }

    const { official5h, official7d } = resolveOfficialOverrides(conversations, config, nowMs);

    return aggregateProviderSnapshot({
      provider: 'claude',
      conversations,
      config,
      nowMs,
      familyLabels: CLAUDE_FAMILY_LABELS,
      defaultLimit5h: 5_000_000,
      defaultLimit7d: 45_000_000,
      contextRef: 200_000,
      warnCtx: 150_000,
      critCtx: 185_000,
      official5h,
      official7d,
      costUsd7d,
    });
  }

  return { scan };
}
