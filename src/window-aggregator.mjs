export const ACTIVE_SESSION_WINDOW_MS = 12 * 3600 * 1000;

export function round1(val) {
  return Math.round(val * 10) / 10;
}

export function parseNonNegNumber(val) {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : 0;
}

export function cleanPromptSnippet(raw, maxChars = 42) {
  if (typeof raw !== 'string') return null;
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  if (/^\/[a-z0-9_-]+(?:\s|$)/i.test(clean)) return null;
  return Array.from(clean).slice(0, maxChars).join('');
}

function stripInternalSessionFields(info) {
  const { _lastActivityMs, _mtimeMs, _excludedFromActive, ...pub } = info;
  return pub;
}

export function aggregateProviderSnapshot({
  provider,
  conversations,
  config = {},
  nowMs = Date.now(),
  familyLabels = {},
  defaultLimit5h = 5_000_000,
  defaultLimit7d = 45_000_000,
  contextRef = 200_000,
  warnCtx = 150_000,
  critCtx = 185_000,
  official5h = null,
  official7d = null,
  monthlyQuota = null,
  costUsd7d = null,
  meta = {},
}) {
  const cacheWeight =
    typeof config.cacheWeight === 'number' && Number.isFinite(config.cacheWeight)
      ? Math.max(0, Math.min(1, config.cacheWeight))
      : 0.1;
  const modelWeights = { ...(config.modelWeights || {}) };
  const limit5h = parseNonNegNumber(config.limit5h) || defaultLimit5h;
  const limit7d = parseNonNegNumber(config.limit7d) || defaultLimit7d;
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

  for (const conv of conversations) {
    if (!conv.steps || conv.steps.length === 0) continue;

    const last = conv.steps[conv.steps.length - 1];
    let sumIn = 0;
    let sumCache = 0;
    for (const s of conv.steps) {
      sumIn += s.inputTokens;
      sumCache += s.cacheReadTokens;
    }
    const promptTotal = sumIn + sumCache;
    const rawCtx =
      typeof conv.overrideContextTokens === 'number'
        ? conv.overrideContextTokens
        : last.inputTokens + last.cacheReadTokens;
    const justCompacted = Boolean(conv.justCompacted);
    const contextWindowTokens = justCompacted
      ? Math.min(rawCtx, conv.compactedCapTokens || 25_000)
      : rawCtx;
    const lastActivityMs = Math.max(last.tsMs, conv.lastExtraTsMs || 0);

    sessionInfos.push({
      conversationId: conv.convId,
      title: conv.title || `#${String(conv.convId).slice(0, 6)}`,
      model: last.model,
      modelLabel: familyLabels[last.family] || last.model || 'Unknown',
      contextWindowTokens,
      lastOutputTokens: last.outputTokens,
      cacheHitRate: promptTotal > 0 ? round1((sumCache / promptTotal) * 100) : 0,
      turns: conv.steps.length,
      justCompacted,
      lastActiveAt: new Date(lastActivityMs).toISOString(),
      _lastActivityMs: lastActivityMs,
      _mtimeMs: conv.mtimeMs || lastActivityMs,
      _excludedFromActive: Boolean(conv.isSubagent),
    });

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
          label: familyLabels[step.family] || step.model || 'Other',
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

  const buildWindowStats = (acc, limitTokens, calibrated, resetInfo, officialOverride) => {
    const effectiveTokens = Math.round(acc.effectiveTokens);
    const totalPrompt = acc.inputTokens + acc.cacheReadTokens;
    const cacheHitRate = totalPrompt > 0 ? round1((acc.cacheReadTokens / totalPrompt) * 100) : 0;
    let quotaPct = limitTokens > 0 ? round1((effectiveTokens / limitTokens) * 100) : 0;
    let nextReleaseInSec = resetInfo.nextReleaseInSec;
    let resetCalibrated = resetInfo.resetCalibrated;
    let official = false;

    if (officialOverride && typeof officialOverride.usedPercent === 'number') {
      quotaPct = round1(Math.max(0, officialOverride.usedPercent));
      official = true;
      if (typeof officialOverride.nextReleaseInSec === 'number') {
        nextReleaseInSec = officialOverride.nextReleaseInSec;
        resetCalibrated = true;
      }
    }

    return {
      inputTokens: acc.inputTokens,
      cacheReadTokens: acc.cacheReadTokens,
      outputTokens: acc.outputTokens,
      effectiveTokens,
      limitTokens,
      calibrated: calibrated || official,
      official,
      quotaPct,
      cacheHitRate,
      turns: acc.turns,
      nextReleaseInSec,
      resetCalibrated,
    };
  };

  const reset5h = resolveResetTimer(config.resetAt5hMs, earliest5hTsMs, 5 * 3600 * 1000);
  const reset7d = resolveResetTimer(effectiveResetAt7dMs, earliest7dTsMs, weekMs);

  const window5h = {
    ...buildWindowStats(acc5h, limit5h, calibrated5h, reset5h, official5h),
    burnRatePerHour: Math.round(acc5h.effectiveTokens / 5),
  };
  const window7d = {
    ...buildWindowStats(acc7d, limit7d, calibrated7d, reset7d, official7d),
    cycleStartAt: activeCycleStart7dMs !== null ? new Date(activeCycleStart7dMs).toISOString() : null,
  };

  const mainSessions = sessionInfos.filter((s) => !s._excludedFromActive);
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
    warnCount: recentActive.filter((s) => s.contextWindowTokens >= warnCtx).length,
    critCount: recentActive.filter((s) => s.contextWindowTokens >= critCtx).length,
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
    provider,
    generatedAt: new Date(nowMs).toISOString(),
    contextRef,
    warnCtx,
    critCtx,
    cacheWeight,
    costUsd7d: typeof costUsd7d === 'number' ? Math.round(costUsd7d * 100) / 100 : null,
    monthlyQuota: monthlyQuota || null,
    meta,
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
