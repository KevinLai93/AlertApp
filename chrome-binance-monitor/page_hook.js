(() => {
  if (window.__alertAppHookInstalled) return;
  window.__alertAppHookInstalled = true;
  window.__alertAppBufferedItems = window.__alertAppBufferedItems || [];

  window.addEventListener('message', (event) => {
    if (event.source === window && event.data?.source === 'ALERTAPP_REQUEST_BUFFER') {
      if (window.__alertAppBufferedItems.length > 0) {
        window.postMessage({ source: 'ALERTAPP_BINANCE_HOOK', items: window.__alertAppBufferedItems }, '*');
      }
    }
  });

  function isTargetUrl(url) {
    if (!url) return false;
    const s = String(url);
    if (/kline|depth|aggTrade|trades|ticker|exchangeInfo|premiumIndex|fundingRate|candles|markPrice/i.test(s)) {
      return false;
    }
    // 攔截所有 /bapi/.../private/ 私人請求（涵蓋所有策略/網格/機器人清單與明細端點，且不影響公開行情）
    return /\/bapi\/.*\/private\/|query-grid|query-strategy|strategy-detail/i.test(s);
  }

  const START_PRICE_KEYS = [
    'entryPrice',
    'avgPrice',
    'openAvgPrice',
    'initialPrice',
    'openPrice',
    'basePrice',
    'startPrice',
    'createPrice',
    'triggerPrice',
    'gridBasePrice',
    'initialBuyPrice',
    'initialSellPrice',
  ];

  function findFirstValue(node, keys, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 6) return null;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length && i < 30; i++) {
        const found = findFirstValue(node[i], keys, depth + 1);
        if (found !== null) return found;
      }
      return null;
    }
    for (const k of keys) {
      const v = node[k];
      if (v !== undefined && v !== null && v !== '') {
        return v;
      }
    }
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        const found = findFirstValue(val, keys, depth + 1);
        if (found !== null) return found;
      }
    }
    return null;
  }

  function extractStrategyObjects(node, out = [], depth = 0) {
    if (!node || typeof node !== 'object' || depth > 6) return out;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length && i < 100; i++) {
        extractStrategyObjects(node[i], out, depth + 1);
      }
      return out;
    }

    const id = node.strategyId || node.rootStrategyId || node.algoId || (node.strategyType && node.id ? node.id : null);
    const symbol = node.symbol || node.contract;
    const rawStart = START_PRICE_KEYS.map((k) => node[k]).find((v) => v !== undefined && v !== null && v !== '' && Number(v) > 0);
    const startPrice = rawStart !== undefined && Number.isFinite(Number(rawStart)) ? Number(rawStart) : null;
    const rawLiq = node.liquidationPrice ?? node.liqPrice ?? null;
    const liquidationPrice = rawLiq !== null && rawLiq !== '' && Number(rawLiq) > 0 ? Number(rawLiq) : null;

    if (
      id &&
      symbol &&
      (node.lowerLimit !== undefined ||
        node.lowerPrice !== undefined ||
        node.gridLowerLimit !== undefined ||
        node.gridCount !== undefined ||
        node.strategyType !== undefined ||
        node.createTime !== undefined ||
        node.startTime !== undefined ||
        startPrice !== null)
    ) {
      const toNum = (v) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
      out.push({
        strategyId: String(id),
        symbol: String(symbol).toUpperCase(),
        direction: node.direction ?? node.strategyDirection ?? null,
        leverage: node.leverage ?? null,
        createTime: node.createTime ?? node.createdTime ?? node.insertTime ?? node.startTime ?? null,
        investedMargin: toNum(node.initialValue ?? node.initialMargin ?? node.margin ?? node.investAmount),
        lowPrice: toNum(node.lowerLimit ?? node.lowerPrice ?? node.gridLowerLimit),
        highPrice: toNum(node.upperLimit ?? node.upperPrice ?? node.gridUpperLimit),
        startPrice,
        liquidationPrice,
        matchedProfit: toNum(node.matchedPnl ?? node.matchedProfit ?? node.gridProfit),
        totalProfit: toNum(node.totalPnl ?? node.totalProfit ?? node.pnl),
        unmatchedProfit: toNum(node.unmatchedPnl ?? node.unrealizedPnl ?? node.unmatchedProfit),
        fundingFee: toNum(node.fundingFee ?? node.totalFundingFee),
        matchedCount: toNum(node.matchedCount ?? node.totalMatchedCount ?? node.filledCount ?? node.tradeCount),
        riskValue: toNum(node.riskRatio ?? node.riskRate ?? node.botRiskRatio),
        status: node.strategyStatus ?? node.status ?? null,
      });
    }

    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') {
        extractStrategyObjects(val, out, depth + 1);
      }
    }
    return out;
  }

  function handleJsonPayload(url, data) {
    if (!isTargetUrl(url)) return;
    const items = extractStrategyObjects(data);

    // 若明細 API 把開倉價/強平價放在外層或不同子物件，從整個 JSON 與 URL 補齊
    const urlIdMatch = String(url).match(/(?:strategyId|rootStrategyId|id)=([0-9]{6,})/i);
    const jsonId = findFirstValue(data, ['strategyId', 'rootStrategyId', 'algoId']);
    const fallbackId = urlIdMatch?.[1] || (jsonId ? String(jsonId) : null);
    const fallbackSymbol = findFirstValue(data, ['symbol', 'contract']);
    const fallbackStart = findFirstValue(data, START_PRICE_KEYS);
    const fallbackLiq = findFirstValue(data, ['liquidationPrice', 'liqPrice']);

    if (items.length === 1) {
      if (items[0].startPrice === null && fallbackStart !== null && Number(fallbackStart) > 0) {
        items[0].startPrice = Number(fallbackStart);
      }
      if (items[0].liquidationPrice === null && fallbackLiq !== null && Number(fallbackLiq) > 0) {
        items[0].liquidationPrice = Number(fallbackLiq);
      }
    } else if (items.length === 0 && fallbackId) {
      items.push({
        strategyId: fallbackId,
        symbol: fallbackSymbol ? String(fallbackSymbol).toUpperCase() : '',
        createTime: findFirstValue(data, ['createTime', 'createdTime']),
        lowPrice: findFirstValue(data, ['lowerLimit', 'lowerPrice']),
        highPrice: findFirstValue(data, ['upperLimit', 'upperPrice']),
        startPrice: fallbackStart !== null && Number(fallbackStart) > 0 ? Number(fallbackStart) : null,
        liquidationPrice: fallbackLiq !== null && Number(fallbackLiq) > 0 ? Number(fallbackLiq) : null,
      });
    }

    if (items.length > 0) {
      window.__alertAppBufferedItems.push(...items);
      if (window.__alertAppBufferedItems.length > 200) {
        window.__alertAppBufferedItems = window.__alertAppBufferedItems.slice(-200);
      }
      window.postMessage({ source: 'ALERTAPP_BINANCE_HOOK', items }, '*');
    } else if (urlIdMatch?.[1]) {
      // 即使明細回應為空或結構不同，仍把網址上的 strategyId 通知 content.js 配對目前開啟的抽屜
      window.postMessage(
        { source: 'ALERTAPP_BINANCE_ACTIVE_DETAIL_ID', strategyId: urlIdMatch[1] },
        '*'
      );
    }
  }

  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
    const urlIdMatch = url ? String(url).match(/(?:strategyId|rootStrategyId)=([0-9]{6,})/i) : null;
    if (urlIdMatch?.[1]) {
      window.postMessage({ source: 'ALERTAPP_BINANCE_ACTIVE_DETAIL_ID', strategyId: urlIdMatch[1] }, '*');
    }
    const res = await origFetch.apply(this, args);
    try {
      if (isTargetUrl(url)) {
        res
          .clone()
          .json()
          .then((data) => handleJsonPayload(url, data))
          .catch(() => {});
      }
    } catch {}
    return res;
  };

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__alertAppUrl = url;
    const urlIdMatch = url ? String(url).match(/(?:strategyId|rootStrategyId)=([0-9]{6,})/i) : null;
    if (urlIdMatch?.[1]) {
      window.postMessage({ source: 'ALERTAPP_BINANCE_ACTIVE_DETAIL_ID', strategyId: urlIdMatch[1] }, '*');
    }
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', () => {
      try {
        const url = this.__alertAppUrl;
        if (!isTargetUrl(url)) return;
        let data = null;
        if (this.responseType === 'json' && this.response) {
          data = this.response;
        } else if ((!this.responseType || this.responseType === 'text') && this.responseText) {
          data = JSON.parse(this.responseText);
        }
        if (data) {
          handleJsonPayload(url, data);
        }
      } catch {}
    });
    return origSend.apply(this, args);
  };
})();
