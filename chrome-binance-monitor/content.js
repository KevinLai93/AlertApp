(() => {
  const DEFAULT_CONFIG = {
    enabled: true,
    autoOpenDetails: false,
    riskThreshold: 2.5,
    contractThresholds: {},
    pollIntervalSec: 5,
  };

  let config = { ...DEFAULT_CONFIG };
  let gridDetailsCache = {};
  let cacheReady = false;
  let lastActiveDetailId = null;
  let lastExtractedGrids = [];
  let seenGridsMap = new Map();
  let scrollScanTimer = null;
  let attemptedDetailKeys = new Set();
  let lastAutoDetailAt = 0;
  let isAutoOpening = false;
  let isScanning = false;
  let badgeEl = null;
  let timerId = null;

  function ensureBadge() {
    if (badgeEl && document.body.contains(badgeEl)) return badgeEl;
    badgeEl = document.createElement('div');
    badgeEl.id = 'alertapp-binance-badge';
    badgeEl.style.cssText = [
      'position:fixed',
      'bottom:16px',
      'left:16px',
      'z-index:999999',
      'background:rgba(15,23,42,0.92)',
      'color:#e2e8f0',
      'border:1px solid #334155',
      'border-radius:10px',
      'padding:8px 12px',
      'font-size:12px',
      'font-family:-apple-system,BlinkMacSystemFont,sans-serif',
      'box-shadow:0 4px 16px rgba(0,0,0,0.4)',
      'pointer-events:none',
      'max-width:780px',
      'line-height:1.4',
    ].join(';');
    document.body.appendChild(badgeEl);
    return badgeEl;
  }

  function updateBadge(text, isAlert = false) {
    const el = ensureBadge();
    el.style.borderColor = isAlert ? '#ef4444' : '#334155';
    el.style.background = isAlert ? 'rgba(127,29,29,0.95)' : 'rgba(15,23,42,0.92)';
    el.textContent = text;
  }

  function handleInvalidatedContext() {
    if (timerId) clearInterval(timerId);
    updateBadge('🔄 AlertApp 擴充套件已更新，請重新整理此分頁');
  }

  function safeSendMessage(msg) {
    try {
      if (!chrome.runtime?.id) {
        handleInvalidatedContext();
        return;
      }
      chrome.runtime.sendMessage(msg)?.catch?.(() => {});
    } catch {
      handleInvalidatedContext();
    }
  }

  function safeStorageSet(data) {
    try {
      if (!chrome.runtime?.id) {
        handleInvalidatedContext();
        return;
      }
      chrome.storage.local.set(data)?.catch?.(() => {});
    } catch {
      handleInvalidatedContext();
    }
  }

  /**
   * 透過 TreeWalker 將節點內所有文字節點以空白串接，避免相鄰 div 的數字黏在一起
   */
  function extractSpacedText(root) {
    if (!root) return '';
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const parts = [];
    let node;
    while ((node = walker.nextNode())) {
      const t = (node.nodeValue || '').trim();
      if (t) parts.push(t);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  function parseRiskFromText(text) {
    const match = text.match(/(\d+(?:\.\d+)?)\s*(?:低風險|中風險|高風險|低风险|中风险|高风险|Low|Medium|High)/i);
    if (!match) return null;
    const value = parseFloat(match[1]);
    return Number.isFinite(value) ? { value, raw: match[0].trim() } : null;
  }

  function parseAllUsdtValues(text) {
    const matches = Array.from(text.matchAll(/([+-]?\s*\d+(?:,\d{3})*(?:\.\d+)?)\s*USDT/gi));
    return matches
      .map((m) => parseFloat(m[1].replace(/[\s,]/g, '')))
      .filter((n) => Number.isFinite(n));
  }

  function parsePriceRange(text) {
    if (!text) return null;
    // 跳過日期 (如 2026-11-28)，只匹配有空白分隔或帶小數點的價格區間 (如 120.00 - 160.00)
    const matches = Array.from(text.matchAll(/(\d+(?:,\d{3})*(?:\.\d+)?)\s+-\s+(\d+(?:,\d{3})*(?:\.\d+)?)/g));
    for (const m of matches) {
      const low = parseFloat(m[1].replace(/,/g, ''));
      const high = parseFloat(m[2].replace(/,/g, ''));
      if (Number.isFinite(low) && Number.isFinite(high) && high > low) {
        return { low, high, raw: `${low} - ${high}` };
      }
    }
    return null;
  }

  function extractSymbol(contractText) {
    const m = contractText.match(/([A-Z0-9]{2,20}USDT|[A-Z0-9]{2,20}USDC)/i);
    return m ? m[1].toUpperCase() : contractText.split(/\s+/)[0].toUpperCase();
  }

  function extractDetailViewIfOpen(explicitCacheKey = null) {
    // 優先檢查明確的彈窗/抽屜節點，最後才檢查 body 直接子節點（排除包含主頁面的容器）
    const primaryContainers = Array.from(
      document.querySelectorAll(
        '[role="dialog"], .bn-modal-content, .bn-drawer-content, .bn-drawer, [class*="drawer"], [class*="Drawer"]'
      )
    );
    const portalContainers = Array.from(document.querySelectorAll('body > div')).filter(
      (el) => !el.querySelector('#__APP, main')
    );
    const containers = [...primaryContainers, ...portalContainers];
    const modal = containers.find((el) => {
      if (
        !el ||
        el === document.body ||
        el === document.documentElement ||
        el.id === '__APP' ||
        el.id === 'alertapp-monitor-badge'
      ) {
        return false;
      }
      // 若抽屜已關閉被隱藏（display: none / visibility: hidden），直接跳過
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const t = extractSpacedText(el).slice(0, 40000);
      return (
        /開倉價格|起始價格|網格起始價格|开仓价格|起始价格|网格起始价格|Entry\s*Price/i.test(t) &&
        /預估強平|強平價格|強平價|標記價格|预估强平|强平价格|强平价|标记价格|Mark\s*Price|價格範圍|价格范围|Price\s*Range|策略號碼|策略号码|網格詳情|网格详情/i.test(t)
      );
    });
    const isDetailPage = /strategyId=/i.test(location.href);
    const targetRoot = modal || (isDetailPage ? document.querySelector('main, #__APP') : null);
    if (!targetRoot || targetRoot === document.body) return null;

    // 讀取抽屜前 40000 字元（涵蓋盈虧、倉位與底部網格詳情）
    const bodyText = extractSpacedText(targetRoot).slice(0, 40000).replace(/\s+/g, ' ').trim();
    const isDetailOpen =
      /開倉價格|起始價格|網格起始價格|預估強平價|預估強平價格|網格詳情|策略詳情|開倉|开仓价格|起始价格|网格起始价格|预估强平|网格详情|策略详情|Grid Details|Strategy ID|訂單編號|订单编号|策略號碼|策略号码/i.test(bodyText) &&
      /價格範圍|价格范围|Price Range|標記價格|标记价格|預估強平|预估强平/i.test(bodyText);
    if (!isDetailOpen) return null;

    const symbolMatch = bodyText.match(/([A-Z0-9]{2,20}USDT|[A-Z0-9]{2,20}USDC)\s*(?:永續|永续|Perp)?/i);
    if (!symbolMatch) return null;

    const symbol = symbolMatch[1].toUpperCase();
    const range = parsePriceRange(bodyText);

    const idMatch = bodyText.match(/(?:策略\s*ID|策略號碼|策略号码|訂單編號|Strategy\s*ID|Order\s*ID)\s*[:：]?\s*([0-9]{6,})/i);
    const startMatch = bodyText.match(
      /(?:起始價格|起始价格|開倉價格|開單價格|開倉價|開倉均價|觸發價格|觸發價|Entry\s*Price|Initial\s*Price)(?:\s*\([^)]*\))?\s*[:：]?\s*([0-9,]+(?:\.[0-9]+)?)/i
    );
    const liqMatch = bodyText.match(
      /(?:預估強平價格|預估強平價|強平價格|强平价格|強平價|Liq\.?\s*Price)(?:\s*\([^)]*\))?\s*[:：]?\s*([0-9,]+(?:\.[0-9]+)?)/i
    );
    const markMatch = bodyText.match(
      /(?:標記價格|标记价格|Mark\s*Price)(?:\s*\([^)]*\))?\s*[:：]?\s*([0-9,]+(?:\.[0-9]+)?)/i
    );

    const candidateGrids =
      lastExtractedGrids.length > 0
        ? lastExtractedGrids
        : seenGridsMap.size > 0
          ? Array.from(seenGridsMap.values())
          : extractGridRows();

    let matchedCacheKey = explicitCacheKey;
    const timeMatch = bodyText.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/);
    if (!matchedCacheKey && idMatch) {
      const byId = candidateGrids.find((g) => g.strategyId === idMatch[1]);
      if (byId) matchedCacheKey = byId.cacheKey;
      else {
        matchedCacheKey = Object.keys(gridDetailsCache).find((k) => gridDetailsCache[k]?.strategyId === idMatch[1]) || null;
      }
    }
    if (!matchedCacheKey && timeMatch) {
      const byTime = candidateGrids.find((g) => g.symbol === symbol && g.createdTime === timeMatch[1]);
      if (byTime) matchedCacheKey = byTime.cacheKey;
    }
    if (!matchedCacheKey && range) {
      const matchedGrid =
        candidateGrids.find(
          (g) => g.symbol === symbol && g.highPrice !== null && Math.abs(g.highPrice - range.high) < 0.5
        ) ||
        candidateGrids.find(
          (g) =>
            g.symbol === symbol &&
            g.lowPrice !== null &&
            g.highPrice !== null &&
            range.low >= g.lowPrice &&
            range.high <= g.highPrice
        );
      if (matchedGrid) {
        matchedCacheKey = matchedGrid.cacheKey;
      }
    }
    if (!matchedCacheKey) {
      matchedCacheKey = timeMatch ? `${symbol}_${timeMatch[1]}` : range ? `${symbol}_${range.raw}` : `${symbol}_`;
    }

    const detail = {
      ...(gridDetailsCache[matchedCacheKey] || {}),
      symbol,
      updatedAt: new Date().toISOString(),
    };
    if (timeMatch) detail.createdTime = timeMatch[1];
    if (idMatch) detail.strategyId = idMatch[1];
    else if (lastActiveDetailId) detail.strategyId = lastActiveDetailId;
    if (startMatch) detail.startPrice = parseFloat(startMatch[1].replace(/,/g, ''));
    if (liqMatch) detail.liquidationPrice = parseFloat(liqMatch[1].replace(/,/g, ''));
    if (markMatch) detail.currentPrice = parseFloat(markMatch[1].replace(/,/g, ''));

    if (detail.strategyId || detail.startPrice || detail.liquidationPrice) {
      const prev = gridDetailsCache[matchedCacheKey] || {};
      const changed =
        prev.strategyId !== detail.strategyId ||
        prev.startPrice !== detail.startPrice ||
        prev.liquidationPrice !== detail.liquidationPrice ||
        prev.currentPrice !== detail.currentPrice;
      if (changed) {
        gridDetailsCache[matchedCacheKey] = detail;
        safeStorageSet({ gridDetailsCache });
        safeSendMessage({ type: 'PUSH_GRID_DETAILS', payload: { [matchedCacheKey]: detail } });
        if (detail.startPrice) {
          updateBadge(`✅ 已取得 ${symbol} 開倉價格: ${detail.startPrice}`);
        }
      }
      return detail;
    }
    return null;
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function closeDetailDrawerIfOpen() {
    // 嚴格只找目前可見的「網格明細抽屜」內右上角的關閉 (×) 按鈕，絕不全域亂點或送出鍵盤事件
    const visibleDrawers = Array.from(
      document.querySelectorAll('[role="dialog"], .bn-modal-content, .bn-drawer-content, .bn-drawer')
    ).filter((el) => {
      const s = window.getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || el.getBoundingClientRect().width <= 0) return false;
      const t = (el.textContent || '').slice(0, 500);
      return /合約網格|Futures Grid|開倉價格|盈虧/i.test(t);
    });

    const drawer = visibleDrawers[visibleDrawers.length - 1];
    if (!drawer) return;

    const explicitClose = drawer.querySelector('[aria-label="Close"], .bn-modal-close, .bn-drawer-close');
    if (explicitClose instanceof HTMLElement) {
      explicitClose.click();
      return;
    }

    // 抽屜右上角第一顆位於頂部 (top < 120px) 且偏右側的 × SVG
    const topSvgs = Array.from(drawer.querySelectorAll('svg')).filter((svg) => {
      const rect = svg.getBoundingClientRect();
      return rect.top >= 0 && rect.top < 120 && rect.right > window.innerWidth - 120;
    });
    if (topSvgs.length > 0) {
      const btn = topSvgs[0].closest('button, [role="button"], div, span') || topSvgs[0];
      if (typeof btn.click === 'function') {
        btn.click();
      } else {
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      }
    }
  }

  function findGridRowElements() {
    const candidates = Array.from(
      document.querySelectorAll('.bn-web-table-row, .bn-table-row, table tbody tr, [role="row"]')
    );
    return candidates.filter((row) => {
      if (row.querySelectorAll('[role="columnheader"], th').length > 0) return false;
      const t = row.textContent || '';
      if (t.length < 30 || !/USDT|USDC/i.test(t)) return false;
      // 若該網格已被停止/終止，直接從清單隱藏
      if (/已終止|已停止|已結束|Terminated|Stopped|Cancelled|Expired/i.test(t)) return false;
      const hasRisk = /低風險|中風險|高風險|低风险|中风险|高风险|Low|Medium|High/i.test(t);
      const hasFuturesGrid = /(?:永續|永续|Perp)/i.test(t) && /(?:做多|做空|中性|Long|Short|Neutral)/i.test(t);
      return hasRisk || hasFuturesGrid;
    });
  }

  /**
   * 安全自動讀取單筆「查看明細」（每 30 秒最多自動開 1 筆，開過就不重複）：
   * 1. 嚴格限定在網格列「最後一欄（操作欄）」且必須剛好有 3 個操作圖示時，才點擊中間第 2 個（查看明細）。
   * 2. 絕不點擊第 1 個（停止機器人）或頁面其他區域。
   */
  async function tryAutoOpenNextDetail(grids) {
    const now = Date.now();
    if (isAutoOpening || now - lastAutoDetailAt < 30000) return;

    // 只在畫面上「真的有可見抽屜/彈窗」時才略過（忽略被 display:none 隱藏的舊抽屜）
    const hasVisibleModal = Array.from(
      document.querySelectorAll('[role="dialog"], .bn-modal-content, .bn-drawer-content, .bn-drawer')
    ).some((el) => {
      const s = window.getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
    });
    if (hasVisibleModal) return;

    const targetGrid = grids.find((g) => {
      if (g.startPrice) return false;
      const key = g.cacheKey || `${g.symbol}_${g.priceRange}`;
      if (attemptedDetailKeys.has(key)) return false;
      return true;
    });
    if (!targetGrid) return;

    const rows = findGridRowElements();
    const matchedRow = rows.find((row) => {
      const text = row.textContent || '';
      if (!text.includes(targetGrid.symbol)) return false;
      if (targetGrid.createdTime && text.includes(targetGrid.createdTime.replace(' ', ''))) return true;
      if (targetGrid.createdTime && text.includes(targetGrid.createdTime)) return true;
      return !targetGrid.lowPrice || text.includes(String(targetGrid.lowPrice));
    });
    if (!matchedRow) return;

    // 取該列最後 3 個 SVG 圖示（...、查看明細、...），倒數第 2 個即為「查看明細」
    const svgs = Array.from(matchedRow.querySelectorAll('svg'));
    if (svgs.length < 3) return;
    const tailSvgs = svgs.slice(-3);
    const detailIcon = tailSvgs[1];
    const detailBtn = detailIcon.closest('button, a, [role="button"]') || detailIcon.parentElement || detailIcon;
    const cacheKey = targetGrid.cacheKey || `${targetGrid.symbol}_${targetGrid.priceRange}`;
    attemptedDetailKeys.add(cacheKey);
    lastAutoDetailAt = now;
    isAutoOpening = true;
    safeStorageSet({ attemptedDetailKeys: Array.from(attemptedDetailKeys) });

    try {
      updateBadge(`🔍 AlertApp 自動讀取 ${targetGrid.symbol} 明細（每 30 秒 1 筆）...`);
      if (typeof detailBtn.click === 'function') {
        detailBtn.click();
      } else {
        detailBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      }
      await sleep(2500);
      extractDetailViewIfOpen(cacheKey);
      closeDetailDrawerIfOpen();
    } finally {
      isAutoOpening = false;
    }
  }

  function extractGridRows() {
    const byKey = new Map();
    const rows = findGridRowElements();

    rows.forEach((row, idx) => {
      const spaced = extractSpacedText(row);
      if (!spaced) return;

      const risk = parseRiskFromText(spaced);
      const symbol = extractSymbol(spaced);
      const dirMatch = spaced.match(/(做多|做空|中性|Long|Short|Neutral)\s*(\d+x)/i);
      if (!risk && !dirMatch) return;

      const contract = dirMatch ? `${symbol} 永續 ${dirMatch[1]} ${dirMatch[2]}` : `${symbol} 永續`;
      const direction = dirMatch ? dirMatch[1] : null;
      const leverage = dirMatch ? dirMatch[2] : null;
      const timeMatch = spaced.match(/(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2})/);
      const createdTime = timeMatch ? timeMatch[1] : null;
      const marginModeMatch = spaced.match(/(逐倉|全倉|逐仓|全仓|Isolated|Cross)/i);
      const marginMode = marginModeMatch ? marginModeMatch[1] : null;

      const range = parsePriceRange(spaced);

      const usdtValues = parseAllUsdtValues(spaced);
      const investedMargin = usdtValues.length >= 1 ? usdtValues[0] : null;
      const totalProfit = usdtValues.length >= 2 ? usdtValues[1] : null;
      const fundingFee = usdtValues.length >= 3 ? usdtValues[2] : null;
      const matchedProfit = usdtValues.length >= 4 ? usdtValues[3] : (usdtValues[1] ?? 0);
      const unmatchedProfit = usdtValues.length >= 5 ? usdtValues[4] : null;

      const pctMatches = Array.from(spaced.matchAll(/([+-]?\d+(?:\.\d+)?)%/g)).map((m) => parseFloat(m[1]));
      const totalProfitPct = pctMatches[0] ?? null;
      const fundingFeePct = pctMatches[1] ?? null;
      const matchedProfitPct = pctMatches[2] ?? null;
      const unmatchedProfitPct = pctMatches[3] ?? null;

      const countMatch = spaced.match(
        /%\s+([0-9,]+)(?=\s+(?:\d+[天時分dhm]|\d+(?:,\d{3})*(?:\.\d+)?\s+-\s+\d+))/i
      );
      const matchedCount = countMatch ? parseInt(countMatch[1].replace(/,/g, ''), 10) : null;

      const baseAsset = symbol.replace(/USDT$|USDC$/i, '');
      const qtyMatch = spaced.match(new RegExp(`([0-9,]+(?:\\.[0-9]+)?)\\s*${baseAsset}\\b`, 'i'));
      const positionQty = qtyMatch ? `${qtyMatch[1]} ${baseAsset}` : null;

      const tpSlMatch = spaced.match(/((?:\d+(?:\.\d+)?|--)\s*\/\s*(?:\d+(?:\.\d+)?|--))/);
      const tpSlText = tpSlMatch ? tpSlMatch[1] : null;
      const durationMatch = spaced.match(/(\d+天\s*\d+時\s*\d+分|\d+時\s*\d+分|\d+分|\d+d\s*\d+h\s*\d+m)/i);
      const runningDuration = durationMatch ? durationMatch[1] : null;
      const statusMatch = spaced.match(/(運作中|运行中|Working|Running|已終止|已停止|Terminated|Stopped)/i);
      const statusText = statusMatch ? statusMatch[1] : null;
      const rowKey = row.getAttribute('data-row-key') || row.dataset?.rowKey || null;
      const domStrategyId = rowKey && /^[0-9]{6,}$/.test(rowKey) ? rowKey : null;
      const cacheKey = `${symbol}_${createdTime || range?.raw || idx}`;
      if (statusText && /已終止|已停止|Terminated|Stopped/i.test(statusText)) {
        seenGridsMap.delete(cacheKey);
        return;
      }

      const item = {
        id: cacheKey,
        cacheKey,
        contract,
        symbol,
        direction,
        leverage,
        createdTime,
        marginMode,
        domStrategyId,
        priceRange: range?.raw || '',
        lowPrice: range?.low ?? null,
        highPrice: range?.high ?? null,
        startPrice: range?.low ?? null,
        investedMargin,
        totalProfit,
        totalProfitPct,
        fundingFee,
        fundingFeePct,
        matchedProfit,
        matchedProfitPct,
        unmatchedProfit,
        unmatchedProfitPct,
        matchedCount,
        matchedProfitText: `${matchedProfit >= 0 ? '+' : ''}${matchedProfit} USDT`,
        positionQty,
        tpSlText,
        runningDuration,
        statusText,
        riskValue: risk ? risk.value : null,
        riskText: risk ? risk.raw : '未顯示',
        rawRowText: spaced,
      };

      // 去重：避免固定欄/捲動欄 DOM 重複列出同一筆網格，保留資訊較完整的一筆
      const prev = byKey.get(cacheKey);
      if (!prev || (item.rawRowText.length > prev.rawRowText.length)) {
        byKey.set(cacheKey, item);
      }
    });

    return Array.from(byKey.values());
  }

  function enrichWithBotDetails(grids) {
    if (grids.length === 0) return grids;
    const allCachedValues = Object.values(gridDetailsCache);
    return grids.map((g) => {
      const legacyKey = `${g.symbol}_${g.priceRange}`;
      const sid = g.domStrategyId || g.strategyId || null;
      const legacyCandidate = gridDetailsCache[legacyKey];
      const legacyValid =
        legacyCandidate &&
        (!sid || !legacyCandidate.strategyId || String(legacyCandidate.strategyId) === String(sid)) &&
        (!g.createdTime || !legacyCandidate.createdTime || legacyCandidate.createdTime === g.createdTime)
          ? legacyCandidate
          : null;
      const cached =
        gridDetailsCache[g.cacheKey] ||
        (sid && allCachedValues.find((c) => c?.strategyId && String(c.strategyId) === String(sid))) ||
        (g.createdTime &&
          allCachedValues.find((c) => c?.symbol === g.symbol && c?.createdTime === g.createdTime)) ||
        legacyValid ||
        {};
      const startPrice = cached.startPrice ?? null;
      const strategyId = g.domStrategyId ?? cached.strategyId ?? null;
      const liquidationPrice = cached.liquidationPrice ?? null;
      const currentPrice = cached.currentPrice ?? null;
      const initialized = Boolean(startPrice);
      let positionPercent = null;
      let positionNote = '';
      let vsStartPercent = null;
      if (currentPrice !== null && g.lowPrice !== null && g.highPrice !== null && g.highPrice > g.lowPrice) {
        const pct = ((currentPrice - g.lowPrice) / (g.highPrice - g.lowPrice)) * 100;
        positionPercent = Number(pct.toFixed(1));
        if (pct < 0) positionNote = '已跌破網格下限';
        else if (pct > 100) positionNote = '已突破網格上限';
        else if (pct <= 25) positionNote = '區間低檔';
        else if (pct >= 75) positionNote = '區間高檔';
        else positionNote = '區間中段';
      }
      if (currentPrice !== null && startPrice && startPrice > 0) {
        vsStartPercent = Number((((currentPrice - startPrice) / startPrice) * 100).toFixed(2));
      }
      return {
        ...g,
        initialized,
        strategyId,
        startPrice,
        liquidationPrice,
        currentPrice,
        positionPercent,
        positionNote,
        vsStartPercent,
      };
    });
  }

  function getThresholdForSymbol(symbol) {
    const custom = config.contractThresholds?.[symbol];
    if (typeof custom === 'number' && Number.isFinite(custom)) {
      return custom;
    }
    return config.riskThreshold;
  }

  async function scanOnce() {
    if (!chrome.runtime?.id) {
      handleInvalidatedContext();
      return [];
    }
    if (isScanning) return [];
    isScanning = true;
    try {
      extractDetailViewIfOpen();

      if (!config.enabled) {
        updateBadge('⏸ AlertApp 監控已暫停');
        return [];
      }

      const rawVisible = extractGridRows();
      const nowTs = Date.now();
      if (rawVisible.length > 0) {
        const visibleKeys = new Set(rawVisible.map((item) => item.cacheKey));
        for (const item of rawVisible) {
          seenGridsMap.set(item.cacheKey, { ...item, _seenAt: nowTs });
        }
        // 若畫面上總列數小於 18（無虛擬列表截斷），代表不在畫面上的都已被刪除/停止，立即移除
        // 否則移除超過 15 分鐘未在畫面或 API 出現的項目
        for (const [k, v] of seenGridsMap.entries()) {
          if (rawVisible.length < 18 && !visibleKeys.has(k)) {
            seenGridsMap.delete(k);
          } else if (nowTs - (v._seenAt || 0) > 15 * 60 * 1000) {
            seenGridsMap.delete(k);
          }
        }
      } else {
        const bodySample = (document.body?.textContent || '').slice(0, 8000);
        if (/U\s*本位(?:網格|网格)\s*\(0\)|暫無數據|暂无数据|No\s+running\s+bots/i.test(bodySample)) {
          seenGridsMap.clear();
        }
      }
      // 依 strategyId（含從 gridDetailsCache 反查）與同合約同區間相近獲利去重 seenGridsMap，保留有開倉時間與風險率的項目
      const allCachedForSid = Object.values(gridDetailsCache);
      const getResolvedSid = (k, v) => {
        if (v?.domStrategyId) return String(v.domStrategyId);
        if (v?.strategyId) return String(v.strategyId);
        const byKey = gridDetailsCache[k]?.strategyId;
        if (byKey) return String(byKey);
        if (v?.createdTime) {
          const byTime = allCachedForSid.find((c) => c?.symbol === v.symbol && c?.createdTime === v.createdTime && c?.strategyId);
          if (byTime) return String(byTime.strategyId);
        }
        return null;
      };
      const entryScore = (v) =>
        (v.createdTime ? 4 : 0) +
        (v.riskValue !== null && v.riskValue !== undefined ? 2 : 0) +
        (v.leverage ? 1 : 0);

      const seenBySid = new Map();
      for (const [k, v] of seenGridsMap.entries()) {
        const sidStr = getResolvedSid(k, v);
        if (!sidStr) continue;
        const prev = seenBySid.get(sidStr);
        if (!prev) {
          seenBySid.set(sidStr, { k, v });
        } else if (entryScore(v) > entryScore(prev.v)) {
          seenGridsMap.delete(prev.k);
          seenBySid.set(sidStr, { k, v });
        } else {
          seenGridsMap.delete(k);
        }
      }

      // 若 API 攔截到的項目缺開倉時間與風險率，且畫面上已有同合約/同區間/相近已配對獲利的 DOM 列，視為重複並移除
      const fullEntries = Array.from(seenGridsMap.entries()).filter(([, v]) => Boolean(v.createdTime));
      for (const [k, v] of Array.from(seenGridsMap.entries())) {
        if (v.createdTime || (v.riskValue !== null && v.riskValue !== undefined)) continue;
        const dup = fullEntries.find(
          ([, fv]) =>
            fv.symbol === v.symbol &&
            fv.priceRange === v.priceRange &&
            Math.abs((fv.matchedProfit || 0) - (v.matchedProfit || 0)) < 25
        );
        if (dup) {
          seenGridsMap.delete(k);
        }
      }
      const rawGrids = seenGridsMap.size > 0 ? Array.from(seenGridsMap.values()) : rawVisible;
      lastExtractedGrids = rawGrids;
      const grids = enrichWithBotDetails(rawGrids);

      // 純被動讀取，絕不自動點擊幣安頁面上的任何按鈕

      if (grids.length === 0) {
        updateBadge('🟡 AlertApp 待機中（未偵測到運行中網格列表）');
        safeSendMessage({
          type: 'UPDATE_STATUS',
          payload: { updatedAt: new Date().toISOString(), grids: [], note: '未偵測到網格列表' },
        });
        return [];
      }

      const risky = grids.filter((g) => {
        const threshold = getThresholdForSymbol(g.symbol);
        const hitNumeric = typeof g.riskValue === 'number' && g.riskValue < threshold;
        const hitText = /高風險|高风险/i.test(g.riskText || '');
        return hitNumeric || hitText;
      });

      safeSendMessage({
        type: 'UPDATE_STATUS',
        payload: { updatedAt: new Date().toISOString(), grids },
      });

      if (risky.length > 0) {
        const summary = risky.map((g) => `${g.symbol}:${g.riskText}`).join(' | ');
        updateBadge(`🚨 風險警報！${summary}`, true);

        for (const g of risky) {
          const threshold = getThresholdForSymbol(g.symbol);
          const posDesc =
            g.currentPrice !== null
              ? `，現價 ${g.currentPrice}${g.positionPercent !== null ? ` (區間 ${g.positionPercent}% ${g.positionNote})` : ''}`
              : '';
          safeSendMessage({
            type: 'TRIGGER_ALERT',
            payload: {
              dedupeKey: `grid:${g.id}`,
              riskValue: g.riskValue,
              title: `⚠️ ${g.symbol} 網格風險警示 (${g.riskValue ?? g.riskText})`,
              message: `${g.contract} 風險率降至 ${g.riskText}（低於 ${g.symbol} 門檻 ${threshold}）${g.priceRange ? `，區間 ${g.priceRange}` : ''}${posDesc}`,
              severity: 'critical',
              metadata: g,
            },
          });
        }
      } else {
        const preview = grids
          .slice(0, 3)
          .map((g) => {
            const pos = g.positionPercent !== null ? ` 現價${g.currentPrice}(${g.positionPercent}%)` : '';
            return `${g.symbol} 風險${g.riskValue ?? '-'}${pos}`;
          })
          .join(' | ');
        updateBadge(`🟢 AlertApp 監控中（${grids.length} 筆）${preview}`);
      }

      return grids;
    } finally {
      isScanning = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'SCAN_GRIDS_NOW') {
      scanOnce()
        .then((grids) => sendResponse({ ok: true, grids }))
        .catch(() => sendResponse({ ok: false, grids: [] }));
      return true;
    }
    if (msg.type === 'READ_OPEN_DRAWER_NOW') {
      const detail = extractDetailViewIfOpen();
      scanOnce()
        .then((grids) => sendResponse({ ok: Boolean(detail), detail, grids }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
    if (msg.type === 'SYNC_DETAILS_NOW') {
      const raw = extractGridRows();
      const grids = enrichWithBotDetails(raw);
      syncGridDetailsManually(grids)
        .then(() => scanOnce())
        .then((resGrids) => sendResponse({ ok: true, grids: resGrids }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
    return false;
  });

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (event.data?.source === 'ALERTAPP_BINANCE_ACTIVE_DETAIL_ID' && event.data?.strategyId) {
      lastActiveDetailId = String(event.data.strategyId);
      if (cacheReady) {
        extractDetailViewIfOpen();
      }
      return;
    }
    if (event.data?.source !== 'ALERTAPP_BINANCE_HOOK') return;
    if (!cacheReady) return;
    if (lastExtractedGrids.length === 0) {
      lastExtractedGrids = extractGridRows();
    }
    const items = event.data.items || [];
    let changed = false;
    for (const item of items) {
      if (item.status && /CANCEL|EXPIRE|STOP|TERMINAT|END|CLOSE/i.test(String(item.status))) {
        if (item.strategyId) {
          for (const [k, v] of seenGridsMap.entries()) {
            if (String(v?.domStrategyId || v?.strategyId) === String(item.strategyId)) {
              seenGridsMap.delete(k);
              changed = true;
            }
          }
        }
        continue;
      }
      const low = item.lowPrice !== null && item.lowPrice !== undefined ? parseFloat(item.lowPrice) : null;
      const high = item.highPrice !== null && item.highPrice !== undefined ? parseFloat(item.highPrice) : null;
      const rangeStr = low !== null && high !== null ? `${low} - ${high}` : '';

      let formattedTime = null;
      if (item.createTime) {
        const rawNum = Number(item.createTime);
        const ms = Number.isFinite(rawNum) && rawNum > 0
          ? (rawNum < 1e12 ? rawNum * 1000 : rawNum)
          : Date.parse(String(item.createTime).replace(' ', 'T'));
        if (Number.isFinite(ms) && ms > 0) {
          const d = new Date(ms);
          const pad = (n) => String(n).padStart(2, '0');
          formattedTime = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
        }
      }

      // 依序比對：createdTime (數字或字串) -> strategyId -> symbol+priceRange+investedMargin -> symbol+priceRange
      let cacheKey = '';
      if (item.createTime) {
        const rawNum = Number(item.createTime);
        const ms = Number.isFinite(rawNum) && rawNum > 0
          ? (rawNum < 1e12 ? rawNum * 1000 : rawNum)
          : Date.parse(String(item.createTime).replace(' ', 'T'));
        if (Number.isFinite(ms) && ms > 0) {
          const byTime = lastExtractedGrids.find((g) => {
            if (g.symbol !== item.symbol || !g.createdTime) return false;
            const gMs = Date.parse(g.createdTime.replace(' ', 'T'));
            return Number.isFinite(gMs) && Math.abs(gMs - ms) <= 10000;
          });
          if (byTime) cacheKey = byTime.cacheKey;
        }
      }
      if (!cacheKey && item.strategyId) {
        const matchedGrid = lastExtractedGrids.find(
          (g) => String(g.domStrategyId || g.strategyId || '') === String(item.strategyId)
        );
        if (matchedGrid) cacheKey = matchedGrid.cacheKey;
      }
      if (!cacheKey && item.strategyId) {
        for (const [k, v] of seenGridsMap.entries()) {
          if (String(v?.domStrategyId || v?.strategyId || '') === String(item.strategyId)) {
            cacheKey = k;
            break;
          }
        }
      }
      if (!cacheKey && item.strategyId) {
        const matchedKey = Object.keys(gridDetailsCache).find(
          (k) => gridDetailsCache[k]?.strategyId === item.strategyId
        );
        if (matchedKey) cacheKey = matchedKey;
      }
      if (!cacheKey && rangeStr && item.investedMargin !== null && item.investedMargin !== undefined) {
        const marginNum = parseFloat(item.investedMargin);
        const byMargin = lastExtractedGrids.find(
          (g) =>
            g.symbol === item.symbol &&
            g.priceRange === rangeStr &&
            g.investedMargin !== null &&
            Math.abs(g.investedMargin - marginNum) < 0.5
        );
        if (byMargin) cacheKey = byMargin.cacheKey;
      }
      if (!cacheKey && rangeStr) {
        const rangeMatches = lastExtractedGrids.filter(
          (g) =>
            g.symbol === item.symbol &&
            g.priceRange === rangeStr &&
            (!item.strategyId || !g.domStrategyId || String(g.domStrategyId) === String(item.strategyId))
        );
        if (rangeMatches.length === 1) {
          cacheKey = rangeMatches[0].cacheKey;
        }
      }
      if (!cacheKey) cacheKey = `${item.symbol}_${formattedTime || rangeStr || item.strategyId}`;

      // 若清單 API 本身含有完整獲利/風險數據，直接同步到 seenGridsMap（就算畫面外未渲染 DOM 第 21~22 筆也能即時追蹤）
      const hasApiMetrics =
        item.matchedProfit !== null && item.matchedProfit !== undefined ||
        item.riskValue !== null && item.riskValue !== undefined ||
        item.totalProfit !== null && item.totalProfit !== undefined;

      if (hasApiMetrics && item.symbol) {
        const existingSeen = seenGridsMap.get(cacheKey);
        const dirMap = { LONG: '做多', SHORT: '做空', NEUTRAL: '中性' };
        const dirLabel = item.direction ? (dirMap[String(item.direction).toUpperCase()] || item.direction) : '';
        const levLabel = item.leverage ? `${item.leverage}x` : '';
        const contractLabel = existingSeen?.contract || `${item.symbol} 永續 ${dirLabel} ${levLabel}`.replace(/\s+/g, ' ').trim();
        const mp = item.matchedProfit ?? existingSeen?.matchedProfit ?? 0;
        const rv = item.riskValue ?? existingSeen?.riskValue ?? null;

        seenGridsMap.set(cacheKey, {
          ...(existingSeen || {}),
          id: cacheKey,
          cacheKey,
          contract: contractLabel,
          symbol: item.symbol,
          createdTime: existingSeen?.createdTime || formattedTime,
          domStrategyId: item.strategyId || existingSeen?.domStrategyId || null,
          priceRange: existingSeen?.priceRange || rangeStr,
          lowPrice: existingSeen?.lowPrice ?? low,
          highPrice: existingSeen?.highPrice ?? high,
          investedMargin: item.investedMargin ?? existingSeen?.investedMargin ?? null,
          totalProfit: item.totalProfit ?? existingSeen?.totalProfit ?? null,
          fundingFee: item.fundingFee ?? existingSeen?.fundingFee ?? null,
          matchedProfit: mp,
          unmatchedProfit: item.unmatchedProfit ?? existingSeen?.unmatchedProfit ?? null,
          matchedCount: item.matchedCount ?? existingSeen?.matchedCount ?? null,
          matchedProfitText: `${mp >= 0 ? '+' : ''}${mp} USDT`,
          riskValue: rv,
          riskText: rv !== null ? `${rv}` : (existingSeen?.riskText || '未顯示'),
          _seenAt: Date.now(),
        });
        changed = true;
      }

      const prev = gridDetailsCache[cacheKey] || {};
      const parsedStart =
        item.startPrice !== null && item.startPrice !== undefined && Number(item.startPrice) > 0
          ? Number(item.startPrice)
          : null;
      const parsedLiq =
        item.liquidationPrice !== null && item.liquidationPrice !== undefined && Number(item.liquidationPrice) > 0
          ? Number(item.liquidationPrice)
          : null;
      const nextDetail = {
        ...prev,
        symbol: item.symbol,
        priceRange: rangeStr || prev.priceRange,
        strategyId: item.strategyId || prev.strategyId,
        startPrice: parsedStart ?? prev.startPrice,
        liquidationPrice: parsedLiq ?? prev.liquidationPrice,
        updatedAt: new Date().toISOString(),
      };
      if (
        prev.strategyId !== nextDetail.strategyId ||
        prev.startPrice !== nextDetail.startPrice ||
        prev.liquidationPrice !== nextDetail.liquidationPrice
      ) {
        gridDetailsCache[cacheKey] = nextDetail;
        changed = true;
      }
    }
    if (changed) {
      safeStorageSet({ gridDetailsCache });
      safeSendMessage({ type: 'PUSH_GRID_DETAILS', payload: gridDetailsCache });
      scanOnce();
    }
  });

  async function init() {
    const stored = await chrome.storage.local.get([
      'enabled',
      'autoOpenDetails',
      'riskThreshold',
      'contractThresholds',
      'pollIntervalSec',
      'gridDetailsCache',
      'attemptedDetailKeys',
    ]);
    config = { ...DEFAULT_CONFIG, ...stored };
    gridDetailsCache = stored.gridDetailsCache || {};
    attemptedDetailKeys = new Set(stored.attemptedDetailKeys || []);
    cacheReady = true;

    chrome.storage.onChanged.addListener((changes) => {
      if (changes.enabled) config.enabled = changes.enabled.newValue;
      if (changes.autoOpenDetails) config.autoOpenDetails = Boolean(changes.autoOpenDetails.newValue);
      if (changes.riskThreshold) config.riskThreshold = Number(changes.riskThreshold.newValue) || 2.5;
      if (changes.contractThresholds) config.contractThresholds = changes.contractThresholds.newValue || {};
      if (changes.gridDetailsCache?.newValue) {
        gridDetailsCache = changes.gridDetailsCache.newValue;
      }
      if (changes.pollIntervalSec) {
        config.pollIntervalSec = Math.max(2, Number(config.pollIntervalSec.newValue) || 5);
        restartTimer();
      }
      if (changes.lastStatus && !changes.lastStatus.newValue) {
        seenGridsMap.clear();
      }
      scanOnce();
    });

    // 偵測使用者捲動虛擬列表時，立即補掃新出現的列（去抖 300ms）
    document.addEventListener(
      'scroll',
      () => {
        if (scrollScanTimer) clearTimeout(scrollScanTimer);
        scrollScanTimer = setTimeout(() => {
          scanOnce();
        }, 300);
      },
      true
    );

    restartTimer();
    scanOnce();
    window.postMessage({ source: 'ALERTAPP_REQUEST_BUFFER' }, '*');
  }

  function restartTimer() {
    if (timerId) clearInterval(timerId);
    timerId = setInterval(scanOnce, Math.max(2, config.pollIntervalSec) * 1000);
  }

  init();
})();
