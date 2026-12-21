const DEFAULT_CONFIG = {
  enabled: true,
  hourlySnapshotEnabled: true,
  recordIntervalMinutes: 60,
  autoRefreshMinutes: 30,
  webhookUrl: 'http://localhost:3000/api/v1/webhooks/wh_a958a8a4425154df85450bc4c0a4b1b1',
  backendBaseUrl: 'http://localhost:3000',
  riskThreshold: 2.5,
  contractThresholds: {},
  pollIntervalSec: 5,
  cooldownSec: 180,
};

const lastAlertByKey = new Map();
let lastHeartbeatSentAt = 0;

async function ensureConfig() {
  const current = await chrome.storage.local.get(Object.keys(DEFAULT_CONFIG));
  const merged = { ...DEFAULT_CONFIG, ...current };
  await chrome.storage.local.set(merged);
  return merged;
}

async function getBackendOrigin(cfg) {
  let baseUrl = (cfg?.backendBaseUrl || 'http://localhost:3000').replace(/\/$/, '');
  if (cfg?.webhookUrl) {
    try {
      baseUrl = new URL(cfg.webhookUrl).origin;
    } catch {}
  }
  return baseUrl;
}

async function syncRemoteConfig({ force = false } = {}) {
  try {
    const cfg = await ensureConfig();
    const baseUrl = await getBackendOrigin(cfg);
    const res = await fetch(`${baseUrl}/api/v1/binance/config`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const c = data?.config;
    if (!c) return { ok: false, error: 'Empty config' };

    const remoteYear = c.updatedAt ? new Date(c.updatedAt).getFullYear() : 1970;
    // 若中控尚未儲存過（預設 1970）且本機已有自訂合約門檻，先自動上傳本機設定作為初始中控值
    if (!force && remoteYear <= 1971 && Object.keys(cfg.contractThresholds || {}).length > 0) {
      await pushRemoteConfig(cfg);
      return { ok: true, seeded: true };
    }

    if (force || remoteYear > 1971) {
      await chrome.storage.local.set({
        enabled: c.enabled ?? true,
        hourlySnapshotEnabled: c.autoSnapshotEnabled ?? true,
        riskThreshold: Number(c.riskThreshold) || 2.5,
        contractThresholds: c.contractThresholds && typeof c.contractThresholds === 'object' ? c.contractThresholds : {},
        pollIntervalSec: Math.max(2, Number(c.pollIntervalSec) || 5),
        cooldownSec: Math.max(10, Number(c.cooldownSec) || 180),
        recordIntervalMinutes: Math.max(1, Number(c.snapshotIntervalMinutes) || 60),
        autoRefreshMinutes: Math.max(0, Number(c.refreshIntervalMinutes ?? 30)),
        remoteConfigSyncedAt: new Date().toISOString(),
        remoteConfigError: '',
      });
    }
    return { ok: true, config: c };
  } catch (err) {
    await chrome.storage.local.set({ remoteConfigError: err.message || '連線失敗' });
    return { ok: false, error: err.message };
  } finally {
    syncRemoteGridDetails().catch(() => {});
  }
}

async function syncRemoteGridDetails() {
  const cfg = await ensureConfig();
  const baseUrl = await getBackendOrigin(cfg);
  const res = await fetch(`${baseUrl}/api/v1/binance/grid-details`);
  if (!res.ok) return;
  const data = await res.json();
  const remote = data?.details;
  if (!remote || typeof remote !== 'object') return;

  const stored = await chrome.storage.local.get(['gridDetailsCache']);
  const local = { ...(stored.gridDetailsCache || {}) };
  let localChanged = false;
  let needPush = false;

  for (const [k, rv] of Object.entries(remote)) {
    if (!rv || typeof rv !== 'object') continue;
    const lv = local[k] || {};
    const merged = {
      ...lv,
      ...rv,
      startPrice: lv.startPrice ?? rv.startPrice ?? null,
      liquidationPrice: lv.liquidationPrice ?? rv.liquidationPrice ?? null,
      strategyId: lv.strategyId ?? rv.strategyId ?? null,
      currentPrice: lv.currentPrice ?? rv.currentPrice ?? null,
    };
    if (
      merged.startPrice !== lv.startPrice ||
      merged.liquidationPrice !== lv.liquidationPrice ||
      merged.strategyId !== lv.strategyId
    ) {
      local[k] = merged;
      localChanged = true;
    }
  }

  for (const [k, lv] of Object.entries(local)) {
    if (!lv || (!lv.startPrice && !lv.liquidationPrice && !lv.strategyId)) continue;
    const rv = remote[k];
    if (!rv || (lv.startPrice && !rv.startPrice) || (lv.strategyId && !rv.strategyId)) {
      needPush = true;
      break;
    }
  }

  if (localChanged) {
    await chrome.storage.local.set({ gridDetailsCache: local });
  }
  if (needPush) {
    await pushRemoteGridDetails(local);
  }
}

async function pushRemoteGridDetails(details) {
  try {
    const cfg = await ensureConfig();
    const baseUrl = await getBackendOrigin(cfg);
    await fetch(`${baseUrl}/api/v1/binance/grid-details`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ details }),
    });
  } catch {}
}

async function pushRemoteConfig(localCfg) {
  try {
    const cfg = localCfg || (await ensureConfig());
    const baseUrl = await getBackendOrigin(cfg);
    const res = await fetch(`${baseUrl}/api/v1/binance/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: cfg.enabled,
        autoSnapshotEnabled: cfg.hourlySnapshotEnabled,
        riskThreshold: cfg.riskThreshold,
        contractThresholds: cfg.contractThresholds || {},
        pollIntervalSec: cfg.pollIntervalSec,
        cooldownSec: cfg.cooldownSec,
        snapshotIntervalMinutes: cfg.recordIntervalMinutes,
        refreshIntervalMinutes: cfg.autoRefreshMinutes,
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await chrome.storage.local.set({
      remoteConfigSyncedAt: new Date().toISOString(),
      remoteConfigError: '',
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function setupAlarms() {
  const cfg = await ensureConfig();
  chrome.alarms.create('sync_remote_config', { delayInMinutes: 1, periodInMinutes: 1 });
  const recordMin = Math.max(1, Number(cfg.recordIntervalMinutes ?? 60));
  chrome.alarms.create('hourly_profit_snapshot', { delayInMinutes: recordMin, periodInMinutes: recordMin });
  const refreshMin = Number(cfg.autoRefreshMinutes ?? 30);
  if (refreshMin > 0) {
    const interval = Math.max(1, refreshMin);
    chrome.alarms.create('auto_refresh_binance', { delayInMinutes: interval, periodInMinutes: interval });
  } else {
    await chrome.alarms.clear('auto_refresh_binance');
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  await ensureConfig();
  await chrome.storage.local.remove(['attemptedDetailKeys']);
  await setupAlarms();
  await syncRemoteConfig();
});

chrome.runtime.onStartup.addListener(() => {
  setupAlarms();
  syncRemoteConfig();
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.autoRefreshMinutes || changes.recordIntervalMinutes) {
    setupAlarms();
  }
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'sync_remote_config') {
    syncRemoteConfig().catch(() => {});
  } else if (alarm.name === 'hourly_profit_snapshot') {
    captureHourlySnapshot({ manual: false }).catch((err) => {
      console.warn('[HourlySnapshot] error:', err);
    });
  } else if (alarm.name === 'auto_refresh_binance') {
    refreshBinanceTab().catch(() => {});
  }
});

async function refreshBinanceTab() {
  const tabs = await chrome.tabs.query({
    url: ['https://www.binance.com/*', 'https://*.binance.com/*', 'https://binance.bh/*', 'https://*.binance.bh/*'],
  });
  const targetTab = tabs.find((t) => t.active && /futures|trading-bots/i.test(t.url || '')) ||
    tabs.find((t) => /futures|trading-bots/i.test(t.url || '')) ||
    tabs[0];
  if (targetTab?.id) {
    await chrome.tabs.reload(targetTab.id);
    await chrome.storage.local.set({ lastAutoRefreshAt: new Date().toISOString() });
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === 'TRIGGER_ALERT') {
    handleTriggerAlert(msg.payload)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.type === 'UPDATE_STATUS') {
    chrome.storage.local.set({ lastStatus: msg.payload });
    if (Array.isArray(msg.payload?.grids) && msg.payload.grids.length > 0) {
      maybeSendHeartbeat();
    }
    sendResponse({ ok: true });
    return false;
  }
  if (msg.type === 'CAPTURE_SNAPSHOT_NOW') {
    captureHourlySnapshot({ manual: true })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.type === 'SYNC_REMOTE_CONFIG') {
    syncRemoteConfig({ force: Boolean(msg.force) })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.type === 'PUSH_REMOTE_CONFIG') {
    pushRemoteConfig(msg.payload)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
  if (msg.type === 'PUSH_GRID_DETAILS') {
    pushRemoteGridDetails(msg.payload || {})
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  return false;
});

async function maybeSendHeartbeat() {
  const now = Date.now();
  if (now - lastHeartbeatSentAt < 5 * 60 * 1000) return;
  lastHeartbeatSentAt = now;
  try {
    const cfg = await ensureConfig();
    let baseUrl = (cfg.backendBaseUrl || 'http://localhost:3000').replace(/\/$/, '');
    if (cfg.webhookUrl) {
      try {
        baseUrl = new URL(cfg.webhookUrl).origin;
      } catch {}
    }
    await fetch(`${baseUrl}/api/v1/binance/heartbeat`, { method: 'POST' });
  } catch {}
}

async function captureHourlySnapshot({ manual }) {
  const cfg = await ensureConfig();
  if (!manual && !cfg.hourlySnapshotEnabled) {
    return { ok: true, skipped: true, reason: 'disabled' };
  }

  const tabs = await chrome.tabs.query({
    url: ['https://www.binance.com/*', 'https://*.binance.com/*', 'https://binance.bh/*', 'https://*.binance.bh/*'],
  });
  const targetTab = tabs.find((t) => t.active) || tabs[0];

  let grids = [];
  if (targetTab?.id) {
    try {
      const scanRes = await chrome.tabs.sendMessage(targetTab.id, { type: 'SCAN_GRIDS_NOW' });
      grids = scanRes?.grids || [];
    } catch {
      grids = [];
    }
  }
  if (grids.length === 0) {
    const stored = await chrome.storage.local.get(['lastStatus']);
    grids = stored.lastStatus?.grids || [];
  }
  if (grids.length === 0) {
    return { ok: false, error: '目前沒有可紀錄的網格數據' };
  }

  const capturedAt = new Date().toISOString();
  const totalMatchedProfit = Number(
    grids.reduce((sum, g) => sum + (Number.isFinite(g.matchedProfit) ? g.matchedProfit : 0), 0).toFixed(4)
  );

  // 純數據紀錄（不依賴截圖），背景或最小化時皆可穩定執行
  let baseUrl = (cfg.backendBaseUrl || 'http://localhost:3000').replace(/\/$/, '');
  if (cfg.webhookUrl) {
    try {
      baseUrl = new URL(cfg.webhookUrl).origin;
    } catch {}
  }
  const resp = await fetch(`${baseUrl}/api/v1/binance/snapshots`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      capturedAt,
      grids,
    }),
  });

  if (!resp.ok) {
    throw new Error(`後端儲存失敗 HTTP ${resp.status}`);
  }
  const saved = await resp.json();

  const { hourlyLogs = [] } = await chrome.storage.local.get(['hourlyLogs']);
  hourlyLogs.unshift({
    id: saved.snapshot?.id || String(Date.now()),
    capturedAt,
    totalMatchedProfit,
    grids: grids.map((g) => ({
      contract: g.contract,
      matchedProfit: g.matchedProfit,
      totalProfit: g.totalProfit,
      unmatchedProfit: g.unmatchedProfit,
      startPrice: g.startPrice,
    })),
  });
  await chrome.storage.local.set({ hourlyLogs: hourlyLogs.slice(0, 48) });

  return { ok: true, snapshot: saved.snapshot, totalMatchedProfit, gridCount: grids.length };
}

async function handleTriggerAlert(payload) {
  const cfg = await ensureConfig();
  if (!cfg.webhookUrl) {
    return { ok: false, error: 'Missing webhookUrl' };
  }

  const now = Date.now();
  const key = payload.dedupeKey || payload.title;
  const prev = lastAlertByKey.get(key);

  if (!payload.forceTest && prev) {
    const elapsedSec = (now - prev.ts) / 1000;
    const droppedSignificantly =
      typeof payload.riskValue === 'number' &&
      typeof prev.riskValue === 'number' &&
      payload.riskValue <= prev.riskValue - 0.3;

    if (elapsedSec < cfg.cooldownSec && !droppedSignificantly) {
      return { ok: true, skipped: true, reason: 'cooldown' };
    }
  }

  lastAlertByKey.set(key, { ts: now, riskValue: payload.riskValue });

  const res = await fetch(cfg.webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: payload.title,
      message: payload.message,
      severity: payload.severity || 'critical',
      source: 'binance-chrome-monitor',
      metadata: payload.metadata || {},
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return { ok: true, status: res.status };
}
