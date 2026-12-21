const FIELDS = [
  'enabled',
  'hourlySnapshotEnabled',
  'recordIntervalMinutes',
  'autoRefreshMinutes',
  'webhookUrl',
  'riskThreshold',
  'pollIntervalSec',
  'cooldownSec',
];

let contractThresholds = {};

function renderContractThresholds(detectedSymbols = []) {
  const container = document.getElementById('contractThresholdsList');
  const allSymbols = Array.from(new Set([...Object.keys(contractThresholds), ...detectedSymbols]));

  if (allSymbols.length === 0) {
    container.innerHTML = '<div style="color:#64748b;font-size:11px;">尚未偵測到合約，可於下方手動新增</div>';
    return;
  }

  container.innerHTML = allSymbols
    .map((sym) => {
      const val = contractThresholds[sym] ?? '';
      return `
        <div class="contract-row">
          <span>${sym}</span>
          <input type="number" step="0.1" data-symbol="${sym}" class="contract-threshold-input" placeholder="預設" value="${val}" />
          <button class="secondary small remove-contract-btn" data-symbol="${sym}">清除</button>
        </div>
      `;
    })
    .join('');

  container.querySelectorAll('.remove-contract-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      delete contractThresholds[btn.dataset.symbol];
      renderContractThresholds(detectedSymbols);
    });
  });
}

async function load() {
  const data = await chrome.storage.local.get([
    ...FIELDS,
    'contractThresholds',
    'lastStatus',
    'hourlyLogs',
    'lastAutoRefreshAt',
    'remoteConfigSyncedAt',
    'remoteConfigError',
  ]);

  document.getElementById('enabled').checked = data.enabled ?? true;
  document.getElementById('hourlySnapshotEnabled').checked = data.hourlySnapshotEnabled ?? true;
  document.getElementById('recordIntervalMinutes').value = data.recordIntervalMinutes ?? 60;
  document.getElementById('autoRefreshMinutes').value = data.autoRefreshMinutes ?? 30;
  document.getElementById('webhookUrl').value =
    data.webhookUrl || 'http://localhost:3000/api/v1/webhooks/wh_a958a8a4425154df85450bc4c0a4b1b1';
  try {
    const origin = new URL(document.getElementById('webhookUrl').value).origin;
    const overviewLink = document.querySelector('a[href="http://localhost:3000"]');
    if (overviewLink) overviewLink.href = origin;
  } catch {}
  document.getElementById('riskThreshold').value = data.riskThreshold ?? 2.5;
  document.getElementById('pollIntervalSec').value = data.pollIntervalSec ?? 5;
  document.getElementById('cooldownSec').value = data.cooldownSec ?? 180;

  const syncEl = document.getElementById('syncStatusText');
  if (syncEl) {
    if (data.remoteConfigError) {
      syncEl.innerHTML = `<span style="color:#fbbf24;">中控離線（${data.remoteConfigError}）</span>`;
    } else if (data.remoteConfigSyncedAt) {
      syncEl.innerHTML = `<span style="color:#4ade80;">已連線中控（${new Date(data.remoteConfigSyncedAt).toLocaleTimeString()}）</span>`;
    } else {
      syncEl.textContent = '中控同步：待同步';
    }
  }

  contractThresholds = data.contractThresholds || {};
  const grids = data.lastStatus?.grids || [];
  const detectedSymbols = grids.map((g) => g.symbol).filter(Boolean);
  renderContractThresholds(detectedSymbols);

  const statusBox = document.getElementById('statusBox');
  if (grids.length === 0) {
    statusBox.textContent = '目前未偵測到網格（請確認 Chrome 已開啟幣安「交易機器人 > U 本位網格」分頁）';
  } else {
    // 1. 過濾掉已停止的網格
    // 2. 未初始化（無起始價）排最上面；已初始化依開倉時間（新->舊）排序
    const sortedGrids = [...grids]
      .filter((g) => !g.statusText || !/已終止|已停止|Terminated|Stopped/i.test(g.statusText))
      .sort((a, b) => {
        const aInit = Boolean(a.startPrice);
        const bInit = Boolean(b.startPrice);
        if (aInit !== bInit) return aInit ? 1 : -1;
        return String(b.createdTime || '').localeCompare(String(a.createdTime || ''));
      });

    statusBox.innerHTML = sortedGrids
      .map((g) => {
        const isInit = Boolean(g.startPrice);
        const profitCls = g.matchedProfit >= 0 ? 'ok' : 'warn';
        const orderIdText = g.strategyId ? `#${g.strategyId}` : '待讀取';
        const initBadge = isInit
          ? ''
          : `<span style="background:#7c2d12;color:#fdba74;padding:1px 6px;border-radius:4px;font-size:10px;margin-left:4px;">未初始化</span>`;
        const detailLine = isInit
          ? `起始價 <strong>${g.startPrice}</strong>${g.liquidationPrice ? ` | 強平 ${g.liquidationPrice}` : ''}`
          : `<span style="color:#fbbf24;">⚠️ 請點開此筆「查看明細」抽屜讀取起始價</span>`;
        return `<div style="margin-bottom:6px;border-bottom:1px solid #334155;padding-bottom:5px;">
          <strong>${g.contract}</strong>${initBadge}<br>
          <span style="color:#94a3b8;font-size:10.5px;">單號：${orderIdText}${g.createdTime ? ` | 開倉：${g.createdTime}` : ''}</span><br>
          已配對：<span class="${profitCls}">${g.matchedProfit >= 0 ? '+' : ''}${g.matchedProfit} USDT</span> | 風險：<strong>${g.riskText}</strong><br>
          ${g.priceRange ? `區間 ${g.priceRange}<br>` : ''}<span style="color:#94a3b8">${detailLine}</span>
        </div>`;
      })
      .join('');
  }

  const hourlyBox = document.getElementById('hourlyBox');
  const logs = data.hourlyLogs || [];
  const refreshLine = data.lastAutoRefreshAt
    ? `<div style="color:#94a3b8;font-size:10.5px;margin-bottom:4px;">上次自動重整：${new Date(data.lastAutoRefreshAt).toLocaleString()}</div>`
    : '';
  if (logs.length === 0) {
    hourlyBox.innerHTML = `${refreshLine}尚無紀錄，可點「立即紀錄盈虧」測試。`;
  } else {
    hourlyBox.innerHTML =
      refreshLine +
      logs
        .slice(0, 8)
        .map((l) => {
          const t = new Date(l.capturedAt).toLocaleString();
          return `<div>[${t}] 總已配對：<strong class="ok">${l.totalMatchedProfit >= 0 ? '+' : ''}${l.totalMatchedProfit} USDT</strong></div>`;
        })
        .join('');
  }
}

document.getElementById('addContractBtn').addEventListener('click', () => {
  const sym = document.getElementById('newContractSymbol').value.trim().toUpperCase();
  const val = parseFloat(document.getElementById('newContractVal').value);
  if (!sym || !Number.isFinite(val)) return;
  contractThresholds[sym] = val;
  document.getElementById('newContractSymbol').value = '';
  document.getElementById('newContractVal').value = '';
  renderContractThresholds();
});

document.getElementById('saveBtn').addEventListener('click', async () => {
  const updatedContracts = {};
  document.querySelectorAll('.contract-threshold-input').forEach((input) => {
    const num = parseFloat(input.value);
    if (Number.isFinite(num)) {
      updatedContracts[input.dataset.symbol] = num;
    }
  });
  contractThresholds = updatedContracts;

  const nextCfg = {
    enabled: document.getElementById('enabled').checked,
    hourlySnapshotEnabled: document.getElementById('hourlySnapshotEnabled').checked,
    recordIntervalMinutes: Math.max(1, parseInt(document.getElementById('recordIntervalMinutes').value, 10) || 60),
    autoRefreshMinutes: Math.max(0, parseInt(document.getElementById('autoRefreshMinutes').value, 10) || 0),
    webhookUrl: document.getElementById('webhookUrl').value.trim(),
    riskThreshold: parseFloat(document.getElementById('riskThreshold').value) || 2.5,
    contractThresholds,
    pollIntervalSec: Math.max(2, parseInt(document.getElementById('pollIntervalSec').value, 10) || 5),
    cooldownSec: Math.max(10, parseInt(document.getElementById('cooldownSec').value, 10) || 180),
  };
  await chrome.storage.local.set(nextCfg);
  chrome.runtime.sendMessage({ type: 'PUSH_REMOTE_CONFIG', payload: nextCfg }, () => {
    load();
  });
  document.getElementById('saveBtn').textContent = '✅ 已儲存並同步中控';
  setTimeout(() => (document.getElementById('saveBtn').textContent = '儲存設定'), 1400);
});

document.getElementById('snapshotBtn').addEventListener('click', () => {
  const btn = document.getElementById('snapshotBtn');
  btn.textContent = '儲存中...';
  chrome.runtime.sendMessage({ type: 'CAPTURE_SNAPSHOT_NOW' }, (res) => {
    btn.textContent = '💾 立即紀錄盈虧';
    if (res?.ok) {
      document.getElementById('syncNowLink').addEventListener('click', (e) => {
  e.preventDefault();
  const link = document.getElementById('syncNowLink');
  link.textContent = '同步中...';
  chrome.runtime.sendMessage({ type: 'SYNC_REMOTE_CONFIG', force: true }, (res) => {
    link.textContent = '🔄 立即從中控同步';
    load();
    if (!res?.ok) {
      alert(`❌ 無法連線中控：${res?.error || '請確認 Webhook URL 網域與後端服務'}`);
    }
  });
});

load();
chrome.runtime.sendMessage({ type: 'SYNC_REMOTE_CONFIG' }, () => load());
      alert(`✅ 已紀錄清單獲利！總已配對利潤：${res.totalMatchedProfit} USDT（共 ${res.gridCount} 筆）`);
    } else {
      alert(`❌ 失敗：${res?.error || '未知錯誤'}`);
    }
  });
});

document.getElementById('readDrawerBtn').addEventListener('click', async () => {
  const btn = document.getElementById('readDrawerBtn');
  btn.textContent = '讀取中...';
  const tabs = await chrome.tabs.query({
    url: ['https://www.binance.com/*', 'https://*.binance.com/*', 'https://binance.bh/*', 'https://*.binance.bh/*'],
  });
  const target = tabs.find((t) => t.active) || tabs[0];
  if (!target?.id) {
    btn.textContent = '📥 讀取目前抽屜';
    alert('找不到幣安分頁');
    return;
  }
  chrome.tabs.sendMessage(target.id, { type: 'READ_OPEN_DRAWER_NOW' }, (res) => {
    btn.textContent = '📥 讀取目前抽屜';
    if (res?.ok && res?.detail) {
      document.getElementById('syncNowLink').addEventListener('click', (e) => {
  e.preventDefault();
  const link = document.getElementById('syncNowLink');
  link.textContent = '同步中...';
  chrome.runtime.sendMessage({ type: 'SYNC_REMOTE_CONFIG', force: true }, (res) => {
    link.textContent = '🔄 立即從中控同步';
    load();
    if (!res?.ok) {
      alert(`❌ 無法連線中控：${res?.error || '請確認 Webhook URL 網域與後端服務'}`);
    }
  });
});

load();
chrome.runtime.sendMessage({ type: 'SYNC_REMOTE_CONFIG' }, () => load());
      alert(`✅ 已讀取 ${res.detail.symbol} 開倉價：${res.detail.startPrice ?? '未知'}`);
    } else {
      alert('未偵測到開啟中的網格明細抽屜，請先點開任一筆「查看明細」後再按。');
    }
  });
});

document.getElementById('testBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage(
    {
      type: 'TRIGGER_ALERT',
      payload: {
        forceTest: true,
        title: '⚠️ 幣安網格監控測試',
        message: 'Chrome 擴充功能與 AlertApp 連線正常！',
        severity: 'critical',
      },
    },
    (res) => {
      alert(res?.ok ? '✅ 已發送測試警報到後端與手機！' : `❌ 發送失敗: ${res?.error}`);
    }
  );
});

document.getElementById('clearCacheLink').addEventListener('click', async (e) => {
  e.preventDefault();
  await chrome.storage.local.remove(['gridDetailsCache', 'hourlyLogs', 'lastStatus', 'attemptedDetailKeys']);
  document.getElementById('syncNowLink').addEventListener('click', (e) => {
  e.preventDefault();
  const link = document.getElementById('syncNowLink');
  link.textContent = '同步中...';
  chrome.runtime.sendMessage({ type: 'SYNC_REMOTE_CONFIG', force: true }, (res) => {
    link.textContent = '🔄 立即從中控同步';
    load();
    if (!res?.ok) {
      alert(`❌ 無法連線中控：${res?.error || '請確認 Webhook URL 網域與後端服務'}`);
    }
  });
});

load();
chrome.runtime.sendMessage({ type: 'SYNC_REMOTE_CONFIG' }, () => load());
  alert('✅ 已清除瀏覽器內的網格快取與紀錄，請重新整理幣安分頁。');
});

document.getElementById('syncNowLink').addEventListener('click', (e) => {
  e.preventDefault();
  const link = document.getElementById('syncNowLink');
  link.textContent = '同步中...';
  chrome.runtime.sendMessage({ type: 'SYNC_REMOTE_CONFIG', force: true }, (res) => {
    link.textContent = '🔄 立即從中控同步';
    load();
    if (!res?.ok) {
      alert(`❌ 無法連線中控：${res?.error || '請確認 Webhook URL 網域與後端服務'}`);
    }
  });
});

load();
chrome.runtime.sendMessage({ type: 'SYNC_REMOTE_CONFIG' }, () => load());
