import {
  App,
  PostMessageTransport,
  McpUiHostStylesSchema,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const PROVIDER_KEYS = ['gemini', 'claude', 'codex'];
const MINI_BAR_ITEM_KEYS = ['5h', '7d', 'ctx', 'tpm', '24h', 'hit'];

const PROVIDER_NAMES = {
  gemini: 'GEMINI',
  claude: 'CLAUDE',
  codex: 'CODEX',
};

const PRIMARY_WEIGHT_KEYS = {
  gemini: 'neon',
  claude: 'opus',
  codex: 'astra',
};

const I18N = {
  en: {
    brand: 'USAGE TELEMETRY',
    syncPrefix: 'SYNC',
    syncing: 'SYNCING…',
    offline: 'STANDALONE',
    q5h: '5H QUOTA',
    q5hEnt: 'MAX SESSION CTX',
    q7d: '7D QUOTA',
    q7dEnt: '7D PERSONAL CAP',
    qMonthly: 'MONTHLY QUOTA',
    q7dLocal: '7D LOCAL QUOTA',
    cal: 'CAL',
    official: 'OFFICIAL',
    est: 'REF',
    liveTag: 'ACTIVE',
    compactedTag: 'COMPACTED',
    compactHint: 'COMPACT SOON',
    compactNow: 'COMPACT NOW',
    rowCompactTag: 'COMPACT',
    cacheLabel: 'CACHE HIT (5H)',
    cacheLabelEnt: '24H WEIGHTED',
    ctxLabel: '5M LIVE TPM',
    ctxLabelEnt: '5M LIVE TPM',
    modelLabel: 'MAX CTX SESSION',
    ioLabel: '5H THROUGHPUT',
    ioLabelEnt: '24H THROUGHPUT',
    ioIn: 'In',
    ioOut: 'Out',
    ioCache: (w) => `Cache (${w}x)`,
    sessionPrefix: 'Session',
    turnsUnit: 'turns',
    activeSummarySub: (total, warn, warnTok) =>
      total > 0 ? `${total} active · ${warn} ≥${warnTok}` : 'Idle (>12h)',
    sessionsTitle: 'ACTIVE SESSIONS (12H)',
    sessionsSub: (warnTok) => `MAX FIRST · ≥${warnTok} COMPACT`,
    emptySessions: 'No active main sessions in last 12h',
    arcsTitle: 'QUOTA & RATE LOAD',
    arcsSub: '5-Hour & 7-Day Rolling Windows',
    arcsSubEnt: '7-Day Cap & 5m TPM Load',
    arcsSubMonthly: 'Monthly Allowance & 7-Day Rolling Window',
    arcsSubMonthlyEnt: 'Monthly Allowance & 5m TPM Load',
    arc5h: '5H WINDOW',
    arc5hEnt: '5M TPM LOAD',
    arc7d: '7D WEEKLY CAP',
    arcMonthly: 'MONTHLY ALLOWANCE',
    compTitle: '5H TOKEN COMPOSITION',
    compTitleEnt: '24H TOKEN COMPOSITION',
    rawPrefix: 'RAW',
    distTitle: '7D MODEL SHARE',
    effPrefix: 'WEIGHTED',
    typeCache: 'Cache Read',
    typeInput: 'Fresh Input',
    typeOutput: 'Model Output',
    empty5h: 'No model activity in window',
    empty7d: 'No model activity in last 7d',
    calTitle: 'CALIBRATION & PARAMETERS',
    calToggle: 'CONFIGURE ▾',
    barLayoutTitle: 'MACOS MINI BAR MODE & PROVIDERS',
    mbExpand: 'Expanded Long Bar',
    minibarTitle: (p) => `LONG-BAR METRICS (${p})`,
    mb5h: '5H Quota',
    mb7d: '7D Quota',
    mbReset: 'Reset Timer',
    mbCtx: 'Max CTX',
    mbTpm: '5m TPM',
    mb24h: '24H Weighted',
    mbHit: 'Cache Hit %',
    calHint: (p) =>
      `Calibrate ${p} ceilings from official percentages (Settings / /usage / /status) or adjust long-bar items.`,
    inpPct5: 'Official 5h Used (%)',
    inpPct7: 'Official 7d Used (%)',
    inpRst5: '5h Reset In (e.g. 2h 15m)',
    inpRst7: '7d Reset In (e.g. 4d 6h)',
    btnCalibrate: 'Calibrate Current Tab',
    inpExhausted: '429 Exhausted Error (Optional)',
    inpExhaustedPh: 'Paste 429 JSON / quotaResetTimeStamp or leave blank',
    btnExhausted: 'Mark 7D Exhausted',
    sincePrefix: (s) => ` · since ${s}`,
    inpLim5: '5h Ceiling (Tokens)',
    inpLim7: '7d Ceiling (Tokens)',
    inpCw: 'Cache Weight (0–1)',
    inpNw: (p) =>
      p === 'claude' ? 'Opus Multiplier' : p === 'codex' ? 'Astra Multiplier' : 'Neon Multiplier',
    btnSaveManual: 'Save Parameters',
    btnReset: 'Reset Tab Defaults',
    idle: 'IDLE',
    resetting: 'RESETTING',
    resetsIn: (t) => `RESETS IN ${t}`,
    slidesIn: (t) => `SLIDES IN ${t}`,
    burst1h: (p, turns) => `1H: ${p} · ${turns} turns`,
    tpmVal: (v) => `${v}/m`,
    avg1hSub: (avg, n) => `1h avg ${avg}/m (${n})`,
    cacheHitSub: (p) => `Cache hit ${p}%`,
    tpmRefSub: (turns) => `REF 3.0M/m · ${turns}t`,
    remPct: (p) => `${p}% LEFT`,
    overPct: (p) => `+${p}% OVER`,
    cost7dSuffix: (usd) => ` · $${usd.toFixed(2)} eq`,
    monthlyDetail: (remPct, usedStr, limStr, unit) =>
      limStr
        ? `Monthly Remaining ${remPct}% · ${usedStr} / ${limStr} ${unit === 'credit' ? 'credits' : unit}`
        : `Monthly Remaining ${remPct}%`,
    errNeedCalInput: 'Enter at least one percentage or reset duration.',
    errMinibarMin: 'Keep at least one metric enabled for this provider.',
    errProvMin: 'Keep at least one provider visible in the mini bar.',
    okCalibrated: 'Calibration saved.',
    okExhausted: 'Marked exhausted & calibrated ceiling.',
    okManual: 'Parameters saved.',
    okReset: 'Defaults restored.',
  },
  zh: {
    brand: 'TOKEN 用量遥测',
    syncPrefix: '同步',
    syncing: '读取中…',
    offline: '离线预览',
    q5h: '5H 限额',
    q5hEnt: '最大会话上下文',
    q7d: '7D 限额',
    q7dEnt: '7D 单人周上限',
    qMonthly: '月度配额',
    q7dLocal: '近 7D 本地配额',
    cal: '已校准',
    official: '官方直读',
    est: '参考值',
    liveTag: '正常',
    compactedTag: '已压缩',
    compactHint: '建议 /compact',
    compactNow: '立即 /compact',
    rowCompactTag: '待压缩',
    cacheLabel: '缓冲率 (5H)',
    cacheLabelEnt: '近 24H 折算消耗',
    ctxLabel: '近 5M 实时 TPM',
    ctxLabelEnt: '近 5M 实时 TPM',
    modelLabel: '最大上下文会话',
    ioLabel: '5H 吞吐明细',
    ioLabelEnt: '近 24H 吞吐明细',
    ioIn: 'In 输入',
    ioOut: 'Out 输出',
    ioCache: (w) => `Cache (${w}x)`,
    sessionPrefix: '当前会话',
    turnsUnit: '轮',
    activeSummarySub: (total, warn, warnTok) =>
      total > 0 ? `${total} 活跃 · ${warn} ≥${warnTok}` : '近 12h 空闲',
    sessionsTitle: '近期活跃会话 (12H)',
    sessionsSub: (warnTok) => `按上下文排序 · ≥${warnTok} 建议压缩`,
    emptySessions: '近 12 小时暂无活跃主会话',
    arcsTitle: '额度与速率负载',
    arcsSub: '5 小时与 7 天窗口',
    arcsSubEnt: '7 天周上限与 5m 速率负载',
    arcsSubMonthly: '月度总额度与近 7 天窗口',
    arcsSubMonthlyEnt: '月度总额度与 5m 速率负载',
    arc5h: '5 小时窗口',
    arc5hEnt: '5M 速率负载',
    arc7d: '7 天周上限',
    arcMonthly: '月度总额度',
    compTitle: '近 5H TOKEN 构成',
    compTitleEnt: '近 24H TOKEN 构成',
    rawPrefix: '原始吞吐',
    distTitle: '近 7D 模型占比',
    effPrefix: '折算总量',
    typeCache: '缓存命中 (Cache Read)',
    typeInput: '新增输入 (Fresh Input)',
    typeOutput: '模型输出 (Output)',
    empty5h: '窗口内暂无调用记录',
    empty7d: '近 7 天暂无调用记录',
    calTitle: '额度校准与参数设置',
    calToggle: '展开配置 ▾',
    barLayoutTitle: 'MACOS 迷你栏模式与监控来源',
    mbExpand: '展开完整长条模式',
    minibarTitle: (p) => `长条展开显示项 (${p})`,
    mb5h: '5H 限额',
    mb7d: '7D 额度',
    mbReset: '重置倒计时',
    mbCtx: '最大上下文',
    mbTpm: '5m 速率',
    mb24h: '24H 折算',
    mbHit: '缓冲率 %',
    calHint: (p) =>
      `对照 ${p} 官方已用百分比（Settings / /usage / /status）填入，一键校准当前模型上限与倒计时。`,
    inpPct5: '官方 5h 已用 (%)',
    inpPct7: '官方 7d 已用 (%)',
    inpRst5: '5h 多久后重置 (如 2h 15m)',
    inpRst7: '7d 多久后重置 (如 4d 6h)',
    btnCalibrate: '校准当前模型',
    inpExhausted: '429 耗尽报错信息（可选）',
    inpExhaustedPh: '粘贴 429 JSON / quotaResetTimeStamp 或留空',
    btnExhausted: '标记 7D 已耗尽并校准',
    sincePrefix: (s) => ` · 自 ${s}`,
    inpLim5: '手动 5h 上限',
    inpLim7: '手动 7d 上限',
    inpCw: '缓存折算权重 (0–1)',
    inpNw: (p) =>
      p === 'claude' ? 'Opus 模型倍率' : p === 'codex' ? 'Astra 模型倍率' : 'Neon 模型倍率',
    btnSaveManual: '保存参数',
    btnReset: '恢复当前模型默认',
    idle: '窗口空闲',
    resetting: '即将重置',
    resetsIn: (t) => `${t} 后重置`,
    slidesIn: (t) => `${t} 后滑出`,
    burst1h: (p, turns) => `近1h吞吐 ${p} · ${turns}轮`,
    tpmVal: (v) => `${v}/分`,
    avg1hSub: (avg, n) => `1h均值 ${avg}/分 (${n}轮)`,
    cacheHitSub: (p) => `缓冲率 ${p}%`,
    tpmRefSub: (turns) => `警戒 3.0M/分 · ${turns}轮`,
    remPct: (p) => `剩余 ${p}%`,
    overPct: (p) => `超额 +${p}%`,
    cost7dSuffix: (usd) => ` · 等价 $${usd.toFixed(2)}`,
    monthlyDetail: (remPct, usedStr, limStr, unit) =>
      limStr
        ? `月度剩余 ${remPct}% · ${usedStr} / ${limStr} ${unit === 'credit' ? '点' : unit}`
        : `月度剩余 ${remPct}%`,
    errNeedCalInput: '请至少填写一项百分比或重置剩余时间',
    errMinibarMin: '当前模型在长条模式下至少需保留一项指标',
    errProvMin: '迷你状态栏至少需要启用一个模型来源',
    okCalibrated: '已完成校准并持久化保存',
    okExhausted: '已标记耗尽并自动校准上限与重置周期',
    okManual: '已保存手动参数',
    okReset: '已恢复默认参数',
  },
};

const MODEL_TONES = {
  neon: 'var(--seg-1)',
  opus: 'var(--seg-1)',
  astra: 'var(--seg-1)',
  carbon: 'var(--seg-2)',
  sonnet: 'var(--seg-2)',
  gpt5: 'var(--seg-2)',
  helium: 'var(--seg-3)',
  haiku: 'var(--seg-3)',
  o_series: 'var(--seg-3)',
  hydrogen: 'var(--seg-4)',
  review: 'var(--seg-4)',
  other: 'var(--seg-5)',
};

const $ = (id) => document.getElementById(id);

let currentLang = 'en';
let currentProvider = 'gemini';
let currentEnabledProviders = ['gemini', 'claude', 'codex'];
let currentMiniBarExpanded = false;
let currentMiniBarShowReset = true;
let latestData = null;
let lastSyncClientMs = Date.now();
let formInitializedForProvider = null;

function t() {
  return I18N[currentLang] || I18N.en;
}

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return String(Math.round(v));
}

function fmtCommaNumber(n, decimals = 0) {
  const num = Number(n);
  if (!Number.isFinite(num)) return null;
  const fixed = decimals > 0 ? num.toFixed(decimals) : String(Math.round(num));
  const [intPart, decPart] = fixed.split('.');
  const withCommas = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decPart !== undefined ? `${withCommas}.${decPart}` : withCommas;
}

function getProviderSnap(data, pid = currentProvider) {
  if (!data) return null;
  return data.providers?.[pid] || (pid === 'gemini' ? data : null);
}

function getProviderConfig(data, pid = currentProvider) {
  const cfg = data?.config;
  if (!cfg) {
    return {
      planMode: pid === 'gemini' ? 'enterprise' : 'consumer',
      miniBarItems: pid === 'gemini' ? ['7d', 'ctx', 'tpm'] : ['5h', '7d', 'ctx'],
      limit5h: 5_000_000,
      limit7d: pid === 'gemini' ? 250_000_000 : 45_000_000,
      cacheWeight: 0.1,
      modelWeights: {},
    };
  }
  return cfg.providers?.[pid] || cfg;
}

function formatCountdown(baseSec, elapsedSec, mode = 'reset') {
  const dict = t();
  if (baseSec === null || baseSec === undefined || !Number.isFinite(baseSec)) {
    return dict.idle;
  }
  const rem = Math.max(0, Math.round(baseSec - elapsedSec));
  if (rem <= 0) return dict.resetting;

  const d = Math.floor(rem / 86400);
  const h = Math.floor((rem % 86400) / 3600);
  const m = Math.floor((rem % 3600) / 60);
  const s = rem % 60;

  const fmt =
    d > 0
      ? `${d}d ${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m`
      : `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  return mode === 'slide' ? dict.slidesIn(fmt) : dict.resetsIn(fmt);
}

function barColor(pct) {
  if (pct >= 95) return 'var(--crit)';
  if (pct >= 80) return 'var(--warn)';
  return 'var(--signal)';
}

function shortModelName(label) {
  if (!label || label === '—') return '—';
  return String(label)
    .replace(/^Gemini\s+4\s+/i, '')
    .replace(/^Claude\s+/i, '');
}

function computeProviderSeverityColor(pSnap, pCfg) {
  if (!pSnap) return 'var(--ice)';
  const isEnt = pCfg?.planMode === 'enterprise';
  const pct7 = Number(pSnap.window7d?.quotaPct) || 0;
  const pct5 = Number(pSnap.window5h?.quotaPct) || 0;
  const moPct = pSnap.monthlyQuota ? Number(pSnap.monthlyQuota.usedPct) || 0 : null;
  const maxPct = moPct !== null ? moPct : isEnt ? pct7 : Math.max(pct5, pct7);
  const ctx = Number(pSnap.activeSession?.contextWindowTokens) || 0;
  const warnCtx = pSnap.warnCtx || 220_000;
  const critCtx = pSnap.critCtx || 340_000;
  if (maxPct >= 95 || ctx >= critCtx) return 'var(--crit)';
  if (maxPct >= 80 || ctx >= warnCtx) return 'var(--warn)';
  return 'var(--ice)';
}

function renderProviderTabs() {
  for (const pid of PROVIDER_KEYS) {
    $('prov-' + pid).classList.toggle('active', currentProvider === pid);
    const pSnap = getProviderSnap(latestData, pid);
    const pCfg = getProviderConfig(latestData, pid);
    if (!pSnap) continue;
    $('dot-' + pid).style.background = computeProviderSeverityColor(pSnap, pCfg);
    if (pSnap.monthlyQuota) {
      const moInt =
        typeof pSnap.monthlyQuota.usedPctInt === 'number'
          ? pSnap.monthlyQuota.usedPctInt
          : Math.round(Number(pSnap.monthlyQuota.usedPct) || 0);
      $('meta-' + pid).textContent = `MO ${moInt}%`;
      continue;
    }
    const p7 = Math.round(Number(pSnap.window7d?.quotaPct) || 0);
    if (pCfg?.planMode === 'enterprise') {
      $('meta-' + pid).textContent = `7D ${p7}%`;
    } else {
      const p5 = Math.round(Number(pSnap.window5h?.quotaPct) || 0);
      $('meta-' + pid).innerHTML = `${p5}%<span class="meta-sep">·</span>${p7}%`;
    }
  }
}

function syncMiniBarChips() {
  const pCfg = getProviderConfig(latestData, currentProvider);
  const items = Array.isArray(pCfg?.miniBarItems)
    ? pCfg.miniBarItems
    : currentProvider === 'gemini'
      ? ['7d', 'ctx', 'tpm']
      : ['5h', '7d', 'ctx'];
  const set = new Set(items);
  for (const key of MINI_BAR_ITEM_KEYS) {
    $('mb-item-' + key).classList.toggle('active', set.has(key));
  }
  $('mb-item-reset').classList.toggle('active', Boolean(currentMiniBarShowReset));
  $('mb-expand-toggle').classList.toggle('active', Boolean(currentMiniBarExpanded));

  const provSet = new Set(currentEnabledProviders);
  for (const pid of PROVIDER_KEYS) {
    $('mb-prov-' + pid).classList.toggle('active', provSet.has(pid));
  }
}

function applyStaticLabels() {
  const dict = t();
  const pCfg = getProviderConfig(latestData, currentProvider);
  const pSnap = getProviderSnap(latestData, currentProvider);
  const isEnt = pCfg?.planMode === 'enterprise';
  const hasMonthly = Boolean(pSnap?.monthlyQuota);
  const warnTokStr = fmtTokens(pSnap?.warnCtx || 220_000);
  const pTitle = PROVIDER_NAMES[currentProvider] || 'GEMINI';

  document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : 'en';
  $('lang-en').classList.toggle('active', currentLang === 'en');
  $('lang-zh').classList.toggle('active', currentLang === 'zh');
  $('mode-ent').classList.toggle('active', isEnt);
  $('mode-pro').classList.toggle('active', !isEnt);

  $('lbl-brand').textContent = dict.brand;
  $('lbl-5h-title').textContent = isEnt ? dict.q5hEnt : hasMonthly ? dict.q7dLocal : dict.q5h;
  $('lbl-7d-title').textContent = hasMonthly ? dict.qMonthly : isEnt ? dict.q7dEnt : dict.q7d;
  $('lbl-cache').textContent = isEnt ? dict.cacheLabelEnt : dict.cacheLabel;
  $('lbl-ctx').textContent = isEnt ? dict.ctxLabelEnt : dict.ctxLabel;
  $('lbl-model').textContent = dict.modelLabel;
  $('lbl-io').textContent = isEnt ? dict.ioLabelEnt : dict.ioLabel;
  $('lbl-sessions-title').textContent = dict.sessionsTitle;
  $('lbl-sessions-sub').textContent = dict.sessionsSub(warnTokStr);
  $('lbl-arcs-title').textContent = dict.arcsTitle;
  $('lbl-arcs-sub').textContent = hasMonthly
    ? isEnt
      ? dict.arcsSubMonthlyEnt
      : dict.arcsSubMonthly
    : isEnt
      ? dict.arcsSubEnt
      : dict.arcsSub;
  $('lbl-comp-title').textContent = isEnt ? dict.compTitleEnt : dict.compTitle;
  $('lbl-dist-title').textContent = dict.distTitle;
  $('lbl-cal-title').textContent = dict.calTitle;
  $('lbl-cal-toggle').textContent = dict.calToggle;
  $('lbl-bar-layout').textContent = dict.barLayoutTitle;
  $('lbl-mb-expand').textContent = dict.mbExpand;
  $('lbl-minibar-title').textContent = dict.minibarTitle(pTitle);
  $('lbl-mb-5h').textContent = dict.mb5h;
  $('lbl-mb-7d').textContent = dict.mb7d;
  $('lbl-mb-reset').textContent = dict.mbReset;
  $('lbl-mb-ctx').textContent = dict.mbCtx;
  $('lbl-mb-tpm').textContent = dict.mbTpm;
  $('lbl-mb-24h').textContent = dict.mb24h;
  $('lbl-mb-hit').textContent = dict.mbHit;
  $('lbl-cal-hint').textContent = dict.calHint(pTitle);
  $('lbl-inp-pct5').textContent = dict.inpPct5;
  $('lbl-inp-pct7').textContent = dict.inpPct7;
  $('lbl-inp-rst5').textContent = dict.inpRst5;
  $('lbl-inp-rst7').textContent = dict.inpRst7;
  $('btn-calibrate').textContent = dict.btnCalibrate;
  $('lbl-inp-exhausted').textContent = dict.inpExhausted;
  $('inp-exhausted-err').placeholder = dict.inpExhaustedPh;
  $('btn-exhausted').textContent = dict.btnExhausted;
  $('lbl-inp-lim5').textContent = dict.inpLim5;
  $('lbl-inp-lim7').textContent = dict.inpLim7;
  $('lbl-inp-cw').textContent = dict.inpCw;
  $('lbl-inp-nw').textContent = dict.inpNw(currentProvider);
  $('btn-save-manual').textContent = dict.btnSaveManual;
  $('btn-reset').textContent = dict.btnReset;
  syncMiniBarChips();
  renderProviderTabs();
}

function renderActiveSessionsList(el, sessions, warnCtx, critCtx) {
  const dict = t();
  if (!Array.isArray(sessions) || sessions.length === 0) {
    el.innerHTML = `<div class="session-row"><span class="session-sub">${escapeHtml(dict.emptySessions)}</span></div>`;
    return;
  }

  el.innerHTML = sessions
    .map((s) => {
      const ctx = Number(s.contextWindowTokens) || 0;
      const dotColor = ctx >= critCtx ? 'var(--crit)' : ctx >= warnCtx ? 'var(--warn)' : 'var(--ice)';
      const valColor = ctx >= critCtx ? 'var(--crit)' : ctx >= warnCtx ? 'var(--warn)' : 'var(--ink)';
      let badgeHtml = '';
      if (ctx >= critCtx) {
        badgeHtml = `<span class="tag crit">${escapeHtml(dict.rowCompactTag)}</span>`;
      } else if (ctx >= warnCtx) {
        badgeHtml = `<span class="tag warn">${escapeHtml(dict.rowCompactTag)}</span>`;
      } else if (s.justCompacted) {
        badgeHtml = `<span class="tag cal">${escapeHtml(dict.compactedTag)}</span>`;
      }

      const meta = `${escapeHtml(shortModelName(s.modelLabel))} · ${Number(s.turns) || 0} ${escapeHtml(dict.turnsUnit)}`;
      return `
        <div class="session-row">
          <div class="session-main">
            <span class="session-dot" style="background:${dotColor}"></span>
            <div class="session-text">
              <span class="session-name">${escapeHtml(s.title || '—')}</span>
              <span class="session-sub mono">${meta}</span>
            </div>
          </div>
          <div class="session-right mono">
            ${badgeHtml}
            <span style="color:${valColor}">${fmtTokens(ctx)}</span>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderGaugeBox(el, title, stats, elapsedSec) {
  const dict = t();
  const pct = Number(stats.quotaPct) || 0;
  const clamped = Math.max(0, Math.min(100, pct));
  const r = 37;
  const c = 2 * Math.PI * r;
  const dashOffset = c * (1 - clamped / 100);
  const stroke = barColor(pct);
  const subStatus =
    pct > 100
      ? dict.overPct((pct - 100).toFixed(1))
      : dict.remPct(Math.max(0, 100 - clamped).toFixed(1));

  el.innerHTML = `
    <svg class="gauge-svg" viewBox="0 0 100 100" role="img" aria-label="${title} ${pct.toFixed(1)}%">
      <circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--track)" stroke-width="5" />
      <circle
        cx="50"
        cy="50"
        r="${r}"
        fill="none"
        stroke="${stroke}"
        stroke-width="5"
        stroke-linecap="butt"
        stroke-dasharray="${c.toFixed(2)}"
        stroke-dashoffset="${dashOffset.toFixed(2)}"
        transform="rotate(-90 50 50)"
      />
      <text x="50" y="47" text-anchor="middle" fill="var(--ink)" font-size="13.5" font-weight="600" class="mono">${pct.toFixed(1)}%</text>
      <text x="50" y="61" text-anchor="middle" fill="var(--muted)" font-size="8.5" class="mono">${subStatus}</text>
    </svg>
    <div class="gauge-title">${title}</div>
    <div class="gauge-sub mono">${formatCountdown(stats.nextReleaseInSec, elapsedSec)}</div>
  `;
}

function renderBreakdown(barEl, legendEl, items, emptyText) {
  const total = items.reduce((s, it) => s + it.value, 0);
  if (total <= 0) {
    barEl.innerHTML = `<div class="rail-seg" style="width:100%;background:var(--track)"></div>`;
    legendEl.innerHTML = `<div class="breakdown-row"><span class="breakdown-left">${emptyText}</span><span class="mono">0</span></div>`;
    return;
  }

  barEl.innerHTML = items
    .filter((it) => it.value > 0)
    .map((it) => {
      const w = Math.max(1, (it.value / total) * 100);
      return `<div class="rail-seg" style="width:${w.toFixed(2)}%;background:${it.color}" title="${escapeHtml(it.label)}: ${fmtTokens(it.value)}"></div>`;
    })
    .join('');

  legendEl.innerHTML = items
    .map((it) => {
      const pct = total > 0 ? ((it.value / total) * 100).toFixed(1) : '0.0';
      return `
        <div class="breakdown-row">
          <div class="breakdown-left">
            <span class="swatch" style="background:${it.color}"></span>
            <span>${escapeHtml(it.label)}</span>
          </div>
          <span class="mono">${fmtTokens(it.value)} · ${pct}%</span>
        </div>
      `;
    })
    .join('');
}

function setNotice(text, kind = 'ok') {
  const box = $('cal-notice');
  if (!text) {
    box.style.display = 'none';
    return;
  }
  box.textContent = text;
  box.className = kind === 'warn' ? 'status-msg warn' : 'status-msg';
  box.style.display = 'block';
}

function renderTpmGaugeBox(el, title, liveTpm, turns5m) {
  const dict = t();
  const tpmVal = Math.max(0, Number(liveTpm) || 0);
  const loadPct = (tpmVal / 3_000_000) * 100;
  const clamped = Math.max(0, Math.min(100, loadPct));
  const r = 37;
  const c = 2 * Math.PI * r;
  const dashOffset = c * (1 - clamped / 100);
  const stroke =
    tpmVal >= 2_500_000 ? 'var(--crit)' : tpmVal >= 1_500_000 ? 'var(--warn)' : 'var(--ice)';

  el.innerHTML = `
    <svg class="gauge-svg" viewBox="0 0 100 100" role="img" aria-label="${title} ${loadPct.toFixed(1)}%">
      <circle cx="50" cy="50" r="${r}" fill="none" stroke="var(--track)" stroke-width="5" />
      <circle
        cx="50"
        cy="50"
        r="${r}"
        fill="none"
        stroke="${stroke}"
        stroke-width="5"
        stroke-linecap="butt"
        stroke-dasharray="${c.toFixed(2)}"
        stroke-dashoffset="${dashOffset.toFixed(2)}"
        transform="rotate(-90 50 50)"
      />
      <text x="50" y="47" text-anchor="middle" fill="var(--ink)" font-size="13.5" font-weight="600" class="mono">${loadPct.toFixed(1)}%</text>
      <text x="50" y="61" text-anchor="middle" fill="var(--muted)" font-size="8.5" class="mono">${dict.tpmVal(fmtTokens(tpmVal))}</text>
    </svg>
    <div class="gauge-title">${title}</div>
    <div class="gauge-sub mono">${dict.tpmRefSub(turns5m || 0)}</div>
  `;
}

function updateLiveCountdowns() {
  const pSnap = getProviderSnap(latestData, currentProvider);
  const pCfg = getProviderConfig(latestData, currentProvider);
  if (!pSnap) return;
  const elapsedSec = Math.max(0, (Date.now() - lastSyncClientMs) / 1000);
  const isEnt = pCfg?.planMode === 'enterprise';
  const mq = pSnap.monthlyQuota || null;

  if (mq) {
    $('reset-7d').textContent = formatCountdown(mq.nextReleaseInSec, elapsedSec, 'reset');
    renderGaugeBox(
      $('ring-7d-cell'),
      t().arcMonthly,
      { quotaPct: mq.usedPct, nextReleaseInSec: mq.nextReleaseInSec },
      elapsedSec,
    );
  } else {
    $('reset-7d').textContent = formatCountdown(pSnap.window7d?.nextReleaseInSec, elapsedSec, 'reset');
    renderGaugeBox($('ring-7d-cell'), t().arc7d, pSnap.window7d, elapsedSec);
  }

  if (isEnt) {
    const sessTurns = pSnap.activeSession?.turns || 0;
    $('reset-5h').textContent = `${shortModelName(pSnap.activeSession?.modelLabel)} · ${sessTurns} ${t().turnsUnit}`;
    const w5m = pSnap.window5m || { tpm: 0, turns: 0 };
    renderTpmGaugeBox($('ring-5h-cell'), t().arc5hEnt, w5m.tpm, w5m.turns);
  } else if (mq) {
    $('reset-5h').textContent = formatCountdown(pSnap.window7d?.nextReleaseInSec, elapsedSec, 'slide');
    renderGaugeBox($('ring-5h-cell'), t().arc7d, pSnap.window7d, elapsedSec);
  } else {
    $('reset-5h').textContent = formatCountdown(pSnap.window5h?.nextReleaseInSec, elapsedSec, 'reset');
    renderGaugeBox($('ring-5h-cell'), t().arc5h, pSnap.window5h, elapsedSec);
  }
}

function renderSnapshot(data, fromFreshSync = true) {
  if (!data) return;

  if (fromFreshSync) {
    if (data.config?.lang === 'en' || data.config?.lang === 'zh') {
      currentLang = data.config.lang;
    }
    if (PROVIDER_KEYS.includes(data.activeProvider)) {
      currentProvider = data.activeProvider;
    } else if (PROVIDER_KEYS.includes(data.config?.activeProvider)) {
      currentProvider = data.config.activeProvider;
    }
    if (Array.isArray(data.config?.enabledProviders) && data.config.enabledProviders.length > 0) {
      currentEnabledProviders = [...data.config.enabledProviders];
    }
    if (typeof data.config?.miniBarExpanded === 'boolean') {
      currentMiniBarExpanded = data.config.miniBarExpanded;
    }
    if (typeof data.config?.miniBarShowReset === 'boolean') {
      currentMiniBarShowReset = data.config.miniBarShowReset;
    }
  }

  latestData = data;
  if (fromFreshSync) {
    lastSyncClientMs = Date.now();
  }

  const pSnap = getProviderSnap(data, currentProvider);
  const pCfg = getProviderConfig(data, currentProvider);
  if (!pSnap || !pSnap.window5h || !pSnap.window7d) return;

  applyStaticLabels();
  const dict = t();
  const {
    window5h,
    window7d,
    activeSession,
    activeSessions = [],
    activeSessionSummary,
    byModel7d = [],
    byType5h = {},
  } = pSnap;

  const contextRef = pSnap.contextRef || 400_000;
  const warnCtx = pSnap.warnCtx || 220_000;
  const critCtx = pSnap.critCtx || 340_000;

  const ts = data.generatedAt ? new Date(data.generatedAt) : new Date();
  $('updated-at').textContent = `${dict.syncPrefix} ${ts.toLocaleTimeString('en-GB', { hour12: false })}`;

  // Top primary quota card: Monthly Quota (when present) vs 7D Quota
  const mq = pSnap.monthlyQuota || null;
  if (mq) {
    const moPct = Number(mq.usedPct) || 0;
    const remInt = Math.round(Number(mq.remainingPct) || Math.max(0, 100 - moPct));
    const usedStr = mq.used !== null && mq.used !== undefined ? fmtCommaNumber(mq.used, 1) : null;
    const limStr = mq.limit !== null && mq.limit !== undefined ? fmtCommaNumber(mq.limit, 0) : null;
    $('pct-7d').textContent = `${moPct.toFixed(1)}%`;
    $('pct-7d').style.color = moPct >= 80 ? barColor(moPct) : 'var(--ink)';
    $('bar-7d').style.width = `${Math.max(0, Math.min(100, moPct))}%`;
    $('bar-7d').style.backgroundColor = barColor(moPct);
    $('badge-7d').textContent = dict.official;
    $('badge-7d').className = 'tag cal';
    $('used-7d').textContent = dict.monthlyDetail(remInt, usedStr, limStr, mq.unit || 'credit');
  } else {
    const pct7 = Number(window7d.quotaPct) || 0;
    $('pct-7d').textContent = `${pct7.toFixed(1)}%`;
    $('pct-7d').style.color = pct7 >= 80 ? barColor(pct7) : 'var(--ink)';
    $('bar-7d').style.width = `${Math.max(0, Math.min(100, pct7))}%`;
    $('bar-7d').style.backgroundColor = barColor(pct7);
    $('badge-7d').textContent = window7d.official ? dict.official : window7d.calibrated ? dict.cal : dict.est;
    $('badge-7d').className = window7d.official || window7d.calibrated ? 'tag cal' : 'tag';
    const costStr =
      typeof pSnap.costUsd7d === 'number' && pSnap.costUsd7d > 0 ? dict.cost7dSuffix(pSnap.costUsd7d) : '';
    let sinceStr = '';
    if (window7d.cycleStartAt) {
      const sd = new Date(window7d.cycleStartAt);
      const label = `${sd.getMonth() + 1}/${sd.getDate()} ${String(sd.getHours()).padStart(2, '0')}:${String(sd.getMinutes()).padStart(2, '0')}`;
      sinceStr = dict.sincePrefix(label);
    }
    $('used-7d').textContent = `${fmtTokens(window7d.effectiveTokens)} / ${fmtTokens(window7d.limitTokens)}${costStr}${sinceStr}`;
  }

  // Second card: MAX SESSION CTX (in 7D+CTX mode), 7D LOCAL QUOTA (when Monthly is active in dual mode), or 5H QUOTA
  const isEnt = pCfg?.planMode === 'enterprise';
  if (isEnt) {
    const ctxVal = activeSession?.contextWindowTokens || 0;
    const ctxPct = Math.max(0, Math.min(100, (ctxVal / contextRef) * 100));
    const ctxColor = ctxVal >= critCtx ? 'var(--crit)' : ctxVal >= warnCtx ? 'var(--warn)' : 'var(--signal)';
    $('pct-5h').textContent = fmtTokens(ctxVal);
    $('pct-5h').style.color = ctxVal >= warnCtx ? ctxColor : 'var(--ink)';
    $('bar-5h').style.width = `${ctxPct.toFixed(1)}%`;
    $('bar-5h').style.backgroundColor = ctxColor;
    if (ctxVal >= critCtx) {
      $('badge-5h').textContent = dict.compactNow;
      $('badge-5h').className = 'tag crit';
    } else if (ctxVal >= warnCtx) {
      $('badge-5h').textContent = dict.compactHint;
      $('badge-5h').className = 'tag warn';
    } else if (activeSession?.justCompacted) {
      $('badge-5h').textContent = dict.compactedTag;
      $('badge-5h').className = 'tag cal';
    } else {
      $('badge-5h').textContent = dict.liveTag;
      $('badge-5h').className = 'tag';
    }
    const w1 = pSnap.window1h || { totalPromptTokens: 0, turns: 0 };
    $('used-5h').textContent = dict.burst1h(fmtTokens(w1.totalPromptTokens || 0), w1.turns || 0);
  } else if (mq) {
    const pct7Local = Number(window7d.quotaPct) || 0;
    $('pct-5h').textContent = `${pct7Local.toFixed(1)}%`;
    $('pct-5h').style.color = pct7Local >= 80 ? barColor(pct7Local) : 'var(--ink)';
    $('bar-5h').style.width = `${Math.max(0, Math.min(100, pct7Local))}%`;
    $('bar-5h').style.backgroundColor = barColor(pct7Local);
    $('badge-5h').textContent = window7d.calibrated ? dict.cal : dict.est;
    $('badge-5h').className = window7d.calibrated ? 'tag cal' : 'tag';
    $('used-5h').textContent = `${fmtTokens(window7d.effectiveTokens)} / ${fmtTokens(window7d.limitTokens)}`;
  } else {
    const pct5 = Number(window5h.quotaPct) || 0;
    $('pct-5h').textContent = `${pct5.toFixed(1)}%`;
    $('pct-5h').style.color = pct5 >= 80 ? barColor(pct5) : 'var(--ink)';
    $('bar-5h').style.width = `${Math.max(0, Math.min(100, pct5))}%`;
    $('bar-5h').style.backgroundColor = barColor(pct5);
    $('badge-5h').textContent = window5h.official ? dict.official : window5h.calibrated ? dict.cal : dict.est;
    $('badge-5h').className = window5h.official || window5h.calibrated ? 'tag cal' : 'tag';
    $('used-5h').textContent = `${fmtTokens(window5h.effectiveTokens)} / ${fmtTokens(window5h.limitTokens)}`;
  }

  // Live parameters
  const w24 = pSnap.window24h || window5h;
  const w1 = pSnap.window1h || { totalPromptTokens: 0, turns: 0 };
  const w5m = pSnap.window5m || { tpm: 0, turns: 0 };
  if (isEnt) {
    $('cache-rate-5h').textContent = fmtTokens(w24.effectiveTokens || 0);
    $('cache-rate-session').textContent = dict.cacheHitSub((Number(w24.cacheHitRate) || 0).toFixed(1));
  } else {
    $('cache-rate-5h').textContent = `${(Number(window5h.cacheHitRate) || 0).toFixed(1)}%`;
    $('cache-rate-session').textContent = `${dict.sessionPrefix} ${(Number(activeSession?.cacheHitRate) || 0).toFixed(1)}%`;
  }

  const liveTpm = Number(w5m.tpm) || 0;
  const avg1hTpm = Math.round(((w1.totalPromptTokens || 0) + (w1.outputTokens || 0)) / 60);
  $('ctx-tokens').textContent = dict.tpmVal(fmtTokens(liveTpm));
  $('ctx-tokens').style.color =
    liveTpm >= 2_500_000 ? 'var(--crit)' : liveTpm >= 1_500_000 ? 'var(--warn)' : 'var(--ink)';
  $('session-turns').textContent = dict.avg1hSub(fmtTokens(avg1hTpm), w5m.turns || 0);

  // Max CTX Session cell
  const sessionTitle = activeSession?.title || '—';
  const totalActive = activeSessionSummary?.totalActive ?? activeSessions.length;
  const warnCount =
    activeSessionSummary?.warnCount ??
    activeSessions.filter((s) => (s.contextWindowTokens || 0) >= warnCtx).length;
  $('active-model').textContent = sessionTitle;
  $('last-output').textContent = dict.activeSummarySub(totalActive, warnCount, fmtTokens(warnCtx));
  $('last-output').style.color = warnCount > 0 ? 'var(--warn)' : 'var(--muted)';

  const ioSrc = isEnt ? w24 : window5h;
  $('lbl-io-in').textContent = dict.ioIn;
  $('lbl-io-out').textContent = dict.ioOut;
  $('lbl-io-cache').textContent = dict.ioCache(pSnap.cacheWeight ?? 0.1);
  $('io-in-5h').textContent = fmtTokens(ioSrc.inputTokens);
  $('io-out-5h').textContent = fmtTokens(ioSrc.outputTokens);
  $('cache-5h').textContent = fmtTokens(ioSrc.cacheReadTokens);

  // Active Sessions list
  const fallbackList =
    activeSessions.length > 0
      ? activeSessions
      : activeSession?.conversationId
        ? [activeSession]
        : [];
  renderActiveSessionsList($('sessions-list'), fallbackList, warnCtx, critCtx);

  // Countdowns + Arcs
  updateLiveCountdowns();

  // Composition
  const compSrc = isEnt ? w24 : byType5h;
  const rawTotalComp =
    (compSrc.inputTokens || 0) + (compSrc.cacheReadTokens || 0) + (compSrc.outputTokens || 0);
  $('total-raw-5h').textContent = `${dict.rawPrefix} ${fmtTokens(rawTotalComp)}`;
  renderBreakdown(
    $('type-bar'),
    $('type-legend'),
    [
      { label: dict.typeCache, value: compSrc.cacheReadTokens || 0, color: 'var(--seg-1)' },
      { label: dict.typeInput, value: compSrc.inputTokens || 0, color: 'var(--seg-2)' },
      { label: dict.typeOutput, value: compSrc.outputTokens || 0, color: 'var(--seg-3)' },
    ],
    dict.empty5h,
  );

  // 7d Model Share
  $('total-eff-7d').textContent = `${dict.effPrefix} ${fmtTokens(window7d.effectiveTokens)}`;
  renderBreakdown(
    $('model-bar'),
    $('model-legend'),
    byModel7d.map((m) => ({
      label: `${m.label} (${m.turns})`,
      value: m.effectiveTokens,
      color: MODEL_TONES[m.family] || MODEL_TONES.other,
    })),
    dict.empty7d,
  );

  const drawerOpen = $('cal-drawer').open;
  if (pCfg && (formInitializedForProvider !== currentProvider || !drawerOpen)) {
    $('inp-limit-5h').value = pCfg.limit5h;
    $('inp-limit-7d').value = pCfg.limit7d;
    $('inp-cache-weight').value = pCfg.cacheWeight;
    const wKey = PRIMARY_WEIGHT_KEYS[currentProvider] || 'neon';
    $('inp-neon-weight').value = pCfg.modelWeights?.[wKey] ?? 1;
    formInitializedForProvider = currentProvider;
  }

  if (data.warning) {
    setNotice(data.warning, 'warn');
  }
}

const app = new App({ name: 'UsageHUD', version: '2.0.0' }, {});

function syncHostTheme(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

let hasReceivedData = false;
let pollInFlight = false;
let connectedToHost = false;

app.ontoolinput = () => {
  if (!hasReceivedData) {
    $('updated-at').textContent = t().syncing;
  }
};

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    hasReceivedData = true;
    renderSnapshot(result.structuredContent, true);
  }
};

app.onhostcontextchanged = (ctx) => {
  syncHostTheme(ctx);
};

async function pollNow() {
  if (!connectedToHost || pollInFlight) return;
  pollInFlight = true;
  $('refresh-btn').disabled = true;
  try {
    const res = await app.callServerTool({ name: 'poll_usage', arguments: {} });
    if (res?.structuredContent) {
      hasReceivedData = true;
      renderSnapshot(res.structuredContent, true);
    }
  } catch {
    $('live-dot').style.opacity = '0.4';
  } finally {
    pollInFlight = false;
    $('refresh-btn').disabled = false;
  }
}

async function submitCalibration(args, okMessage) {
  if (!connectedToHost || pollInFlight) return;
  pollInFlight = true;
  try {
    const res = await app.callServerTool({ name: 'update_calibration', arguments: args });
    if (res?.structuredContent) {
      formInitializedForProvider = null;
      renderSnapshot(res.structuredContent, true);
      if (!res.structuredContent.warning && okMessage) {
        setNotice(okMessage, 'ok');
      }
    }
  } catch (err) {
    setNotice(String(err?.message || err), 'warn');
  } finally {
    pollInFlight = false;
  }
}

function selectProviderTab(nextProv) {
  if (!PROVIDER_KEYS.includes(nextProv)) return;
  currentProvider = nextProv;
  formInitializedForProvider = null;
  setNotice('', 'ok');
  if (latestData) {
    renderSnapshot(latestData, false);
  } else {
    applyStaticLabels();
  }
  if (connectedToHost) {
    app.callServerTool({ name: 'update_calibration', arguments: { activeProvider: nextProv } }).catch(() => {});
  }
}

function toggleMiniBarExpanded() {
  currentMiniBarExpanded = !currentMiniBarExpanded;
  syncMiniBarChips();
  submitCalibration({ miniBarExpanded: currentMiniBarExpanded }, null);
}

function toggleEnabledProvider(pid) {
  const set = new Set(currentEnabledProviders);
  if (set.has(pid)) {
    if (set.size <= 1) {
      setNotice(t().errProvMin, 'warn');
      return;
    }
    set.delete(pid);
  } else {
    set.add(pid);
  }
  currentEnabledProviders = PROVIDER_KEYS.filter((p) => set.has(p));
  syncMiniBarChips();
  setNotice('', 'ok');
  submitCalibration({ enabledProviders: currentEnabledProviders }, null);
}

function toggleMiniBarItem(key) {
  const pCfg = getProviderConfig(latestData, currentProvider);
  const curItems = Array.isArray(pCfg?.miniBarItems) ? pCfg.miniBarItems : ['7d'];
  const set = new Set(curItems);
  if (set.has(key)) {
    if (set.size <= 1) {
      setNotice(t().errMinibarMin, 'warn');
      return;
    }
    set.delete(key);
  } else {
    set.add(key);
  }
  const nextItems = MINI_BAR_ITEM_KEYS.filter((k) => set.has(k));
  if (pCfg) pCfg.miniBarItems = nextItems;
  syncMiniBarChips();
  setNotice('', 'ok');
  submitCalibration({ provider: currentProvider, miniBarItems: nextItems }, null);
}

function toggleMiniBarReset() {
  currentMiniBarShowReset = !currentMiniBarShowReset;
  syncMiniBarChips();
  setNotice('', 'ok');
  submitCalibration({ miniBarShowReset: currentMiniBarShowReset }, null);
}

function switchLanguage(nextLang) {
  if (nextLang !== 'en' && nextLang !== 'zh') return;
  currentLang = nextLang;
  applyStaticLabels();
  if (latestData) {
    renderSnapshot(latestData, false);
  }
  if (connectedToHost) {
    app.callServerTool({ name: 'update_calibration', arguments: { lang: nextLang } }).catch(() => {});
  }
}

function switchPlanMode(nextMode) {
  if (nextMode !== 'enterprise' && nextMode !== 'consumer') return;
  const pCfg = getProviderConfig(latestData, currentProvider);
  if (pCfg) pCfg.planMode = nextMode;
  applyStaticLabels();
  if (latestData) {
    renderSnapshot(latestData, false);
  }
  if (connectedToHost) {
    app
      .callServerTool({
        name: 'update_calibration',
        arguments: { provider: currentProvider, planMode: nextMode },
      })
      .catch(() => {});
  }
}

for (const pid of PROVIDER_KEYS) {
  $('prov-' + pid).addEventListener('click', () => selectProviderTab(pid));
  $('mb-prov-' + pid).addEventListener('click', () => toggleEnabledProvider(pid));
}

$('mb-expand-toggle').addEventListener('click', () => toggleMiniBarExpanded());
$('lang-en').addEventListener('click', () => switchLanguage('en'));
$('lang-zh').addEventListener('click', () => switchLanguage('zh'));
$('mode-ent').addEventListener('click', () => switchPlanMode('enterprise'));
$('mode-pro').addEventListener('click', () => switchPlanMode('consumer'));

for (const key of MINI_BAR_ITEM_KEYS) {
  $('mb-item-' + key).addEventListener('click', () => toggleMiniBarItem(key));
}
$('mb-item-reset').addEventListener('click', () => toggleMiniBarReset());

$('refresh-btn').addEventListener('click', () => {
  pollNow();
});

$('btn-calibrate').addEventListener('click', () => {
  const dict = t();
  const p5 = $('inp-pct-5h').value.trim();
  const p7 = $('inp-pct-7d').value.trim();
  const r5 = $('inp-reset-5h').value.trim();
  const r7 = $('inp-reset-7d').value.trim();
  if (!p5 && !p7 && !r5 && !r7) {
    setNotice(dict.errNeedCalInput, 'warn');
    return;
  }
  const payload = { lang: currentLang, provider: currentProvider };
  if (p5) payload.officialPct5h = Number(p5);
  if (p7) payload.officialPct7d = Number(p7);
  if (r5) payload.resetIn5h = r5;
  if (r7) payload.resetIn7d = r7;
  submitCalibration(payload, dict.okCalibrated);
});

$('btn-exhausted').addEventListener('click', () => {
  const errText = $('inp-exhausted-err').value.trim();
  const payload = {
    lang: currentLang,
    provider: currentProvider,
    markExhausted: true,
    ...(errText ? { exhaustedErrorText: errText } : {}),
  };
  submitCalibration(payload, t().okExhausted);
  $('inp-exhausted-err').value = '';
});

$('btn-save-manual').addEventListener('click', () => {
  const wKey = PRIMARY_WEIGHT_KEYS[currentProvider] || 'neon';
  const payload = {
    lang: currentLang,
    provider: currentProvider,
    limit5h: Number($('inp-limit-5h').value),
    limit7d: Number($('inp-limit-7d').value),
    cacheWeight: Number($('inp-cache-weight').value),
    modelWeights: {
      [wKey]: Number($('inp-neon-weight').value) || 1,
    },
  };
  submitCalibration(payload, t().okManual);
});

$('btn-reset').addEventListener('click', () => {
  $('inp-pct-5h').value = '';
  $('inp-pct-7d').value = '';
  $('inp-reset-5h').value = '';
  $('inp-reset-7d').value = '';
  submitCalibration({ resetDefaults: true, provider: currentProvider, lang: currentLang }, t().okReset);
});

async function boot() {
  applyStaticLabels();

  if (typeof window !== 'undefined' && window.__INITIAL_HUD_SNAPSHOT__) {
    hasReceivedData = true;
    renderSnapshot(window.__INITIAL_HUD_SNAPSHOT__, true);
  }

  setInterval(() => {
    if (document.visibilityState !== 'hidden' && latestData) {
      updateLiveCountdowns();
    }
  }, 1000);

  try {
    const rawTransport = new PostMessageTransport(window.parent, window.parent);
    const wrappedTransport = {
      start: () => rawTransport.start(),
      send: (msg, opts) => rawTransport.send(msg, opts),
      close: () => rawTransport.close(),
      get sessionId() {
        return rawTransport.sessionId;
      },
      set onclose(fn) {
        rawTransport.onclose = fn;
      },
      set onerror(fn) {
        rawTransport.onerror = fn;
      },
      set onmessage(fn) {
        rawTransport.onmessage = (msg) => {
          const ctx =
            msg?.result?.hostContext ||
            (msg?.method === 'ui/notifications/host-context-changed' ? msg?.params : null);
          if (ctx?.styles?.variables && typeof ctx.styles.variables === 'object') {
            applyHostStyleVariables(ctx.styles.variables);
            const cleaned = {};
            for (const [k, v] of Object.entries(ctx.styles.variables)) {
              if (McpUiHostStylesSchema.safeParse({ variables: { [k]: v } }).success) {
                cleaned[k] = v;
              }
            }
            ctx.styles.variables = cleaned;
          }
          fn?.(msg);
        };
      },
    };

    await app.connect(wrappedTransport);
    connectedToHost = true;
    syncHostTheme(app.getHostContext());
    setTimeout(() => {
      if (!hasReceivedData) pollNow();
    }, 350);
    setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        pollNow();
      }
    }, 4000);
  } catch {
    if (!hasReceivedData) {
      $('updated-at').textContent = t().offline;
    }
  }
}

boot();
