import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createCalibrationStore,
  DEFAULT_CALIBRATION,
  PROVIDER_IDS,
  VALID_MINI_BAR_ITEMS,
} from '../src/calibration-store.mjs';

test('falls back to defaults on missing or corrupt file and calibrates from official percentage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-cal-'));
  fs.writeFileSync(path.join(dir, 'calibration.json'), '{broken-json');

  const store = createCalibrationStore({ dataDir: dir });
  assert.equal(store.load().limit7d, 250_000_000);
  assert.equal(store.load().planMode, 'enterprise');
  assert.equal(store.load().lang, 'en');

  const res = store.update(
    { officialPct5h: 25, officialPct7d: 10, lang: 'zh', resetIn5h: '2h 30m', resetIn7d: '3d 4h' },
    { effective5h: 500_000, effective7d: 2_000_000, nowMs: 1_700_000_000_000 },
  );
  assert.equal(res.warning, null);
  assert.equal(res.config.limit5h, 2_000_000);
  assert.equal(res.config.calibrated5h, true);
  assert.equal(res.config.limit7d, 20_000_000);
  assert.equal(res.config.calibrated7d, true);
  assert.equal(res.config.lang, 'zh');
  assert.equal(res.config.resetAt5hMs, 1_700_000_000_000 + (2 * 3600 + 30 * 60) * 1000);
  assert.equal(res.config.resetAt7dMs, 1_700_000_000_000 + (3 * 86400 + 4 * 3600) * 1000);

  // Reloading from disk returns persisted calibrated values
  const store2 = createCalibrationStore({ dataDir: dir });
  assert.equal(store2.load().limit5h, 2_000_000);
  assert.equal(store2.load().calibrated5h, true);
});

test('rejects calibration when current window usage is 0 without clobbering saved limits and supports resetDefaults', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-cal-zero-'));
  const store = createCalibrationStore({ dataDir: dir });
  const res = store.update({ officialPct5h: 30 }, { effective5h: 0, effective7d: 0 });
  assert.match(res.warning ?? '', /暂无消耗|0/);
  assert.equal(res.config.limit5h, DEFAULT_CALIBRATION.limit5h);
  assert.equal(res.config.calibrated5h, false);

  store.update({ limit5h: 1_234_567, cacheWeight: 0.25 });
  assert.equal(store.load().limit5h, 1_234_567);
  assert.equal(store.load().cacheWeight, 0.25);

  const reset = store.update({ resetDefaults: true });
  assert.equal(reset.config.limit5h, DEFAULT_CALIBRATION.limit5h);
  assert.equal(reset.config.cacheWeight, DEFAULT_CALIBRATION.cacheWeight);
});


test('persists configurable miniBarItems in canonical order and prevents empty mini bar', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-cal-minibar-'));
  const store = createCalibrationStore({ dataDir: dir });

  assert.deepEqual(VALID_MINI_BAR_ITEMS, ['5h', '7d', 'ctx', 'tpm', '24h', 'hit']);
  assert.deepEqual(store.load().miniBarItems, ['7d', 'ctx', 'tpm']);
  assert.equal(store.load().miniBarShowReset, true);

  // Canonical order + ignore unknown tokens + toggle showReset
  const updated = store.update({
    miniBarItems: ['hit', 'ctx', 'bogus', '7d'],
    miniBarShowReset: false,
  });
  assert.equal(updated.warning, null);
  assert.deepEqual(updated.config.miniBarItems, ['7d', 'ctx', 'hit']);
  assert.equal(updated.config.miniBarShowReset, false);

  // Reject empty array: keep existing items and return warning
  const emptyRes = store.update({ miniBarItems: [] });
  assert.match(emptyRes.warning ?? '', /at least one|至少/i);
  assert.deepEqual(emptyRes.config.miniBarItems, ['7d', 'ctx', 'hit']);
  assert.deepEqual(store.load().miniBarItems, ['7d', 'ctx', 'hit']);
});


test('migrates v1 flat calibration into providers.gemini, manages claude/codex independently, and enforces min-1 enabledProviders', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hud-cal-v2-'));
  // Write legacy v1 calibration.json without `providers` map
  fs.writeFileSync(
    path.join(dir, 'calibration.json'),
    JSON.stringify({
      lang: 'zh',
      planMode: 'enterprise',
      limit7d: 350_000_000,
      calibrated7d: true,
      resetAt7dMs: 1_800_000_000_000,
      miniBarItems: ['7d', 'tpm'],
    }),
  );

  const store = createCalibrationStore({ dataDir: dir });
  const loaded = store.load();
  assert.deepEqual(PROVIDER_IDS, ['gemini', 'claude', 'codex']);
  assert.equal(loaded.lang, 'zh');
  assert.equal(loaded.activeProvider, 'gemini');
  assert.equal(loaded.miniBarExpanded, false);
  assert.deepEqual(loaded.enabledProviders, ['gemini', 'claude', 'codex']);

  // Migrated gemini settings preserved
  assert.equal(loaded.providers.gemini.limit7d, 350_000_000);
  assert.equal(loaded.providers.gemini.calibrated7d, true);
  assert.deepEqual(loaded.providers.gemini.miniBarItems, ['7d', 'tpm']);

  // Claude & Codex populated with dual-window defaults
  assert.equal(loaded.providers.claude.planMode, 'consumer');
  assert.deepEqual(loaded.providers.claude.miniBarItems, ['5h', '7d', 'ctx']);
  assert.equal(loaded.providers.codex.planMode, 'consumer');
  assert.deepEqual(loaded.providers.codex.miniBarItems, ['5h', '7d', 'ctx']);

  // Calibrate Claude specifically without touching Gemini
  const claudeCal = store.update(
    {
      provider: 'claude',
      activeProvider: 'claude',
      miniBarExpanded: true,
      officialPct5h: 20,
      officialPct7d: 10,
      miniBarItems: ['5h', '7d', 'tpm'],
    },
    {
      providers: {
        claude: { effective5h: 400_000, effective7d: 3_000_000 },
      },
    },
  );
  assert.equal(claudeCal.warning, null);
  assert.equal(claudeCal.config.activeProvider, 'claude');
  assert.equal(claudeCal.config.miniBarExpanded, true);
  assert.equal(claudeCal.config.providers.claude.limit5h, 2_000_000);
  assert.equal(claudeCal.config.providers.claude.limit7d, 30_000_000);
  assert.deepEqual(claudeCal.config.providers.claude.miniBarItems, ['5h', '7d', 'tpm']);
  assert.equal(claudeCal.config.providers.gemini.limit7d, 350_000_000);

  // Reject empty enabledProviders
  const emptyProv = store.update({ enabledProviders: [] });
  assert.match(emptyProv.warning ?? '', /at least one|至少/i);
  assert.deepEqual(emptyProv.config.enabledProviders, ['gemini', 'claude', 'codex']);
});
