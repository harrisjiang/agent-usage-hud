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

export function createClaudeScanner({ claudeDir }) {
  const fileCache = new Map();

  function scan(config = {}, nowMs = Date.now()) {
    const projectsDir = claudeDir ? path.join(claudeDir, 'projects') : null;
    if (!projectsDir || !fs.existsSync(projectsDir)) {
      fileCache.clear();
      return aggregateProviderSnapshot({
        provider: 'claude',
        conversations: [],
        config,
        nowMs,
        familyLabels: CLAUDE_FAMILY_LABELS,
        defaultLimit5h: 5_000_000,
        defaultLimit7d: 45_000_000,
        contextRef: 200_000,
        warnCtx: 150_000,
        critCtx: 185_000,
        costUsd7d: 0,
      });
    }

    const sessionNames = loadActiveSessionNames(claudeDir);
    const files = walkJsonlFiles(projectsDir);
    const seen = new Set();
    const conversations = [];
    const cutoff7d = nowMs - 7 * 86400 * 1000;
    let costUsd7d = 0;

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
      costUsd7d,
    });
  }

  return { scan };
}
