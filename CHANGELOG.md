# Changelog

## [1.3.7] - 2026-12-21

### Fixed
- **Chrome 幣安網格監控擴充套件 (`chrome-binance-monitor/`)**:
  - 優先搜尋明確的抽屜／彈窗節點，避免外層容器幹擾抽屜讀取；同時限定 `byRange` 僅在唯一符合且單號不衝突時才配對，防止同區間網格互相蓋錯單號。
  - 確立「以當前畫面為主」同步原則：優先採用畫面 DOM 單號（`domStrategyId`），遠端僅補齊本機尚未讀到的欄位（`background.js`、`content.js`）。
  - 移除所有以金額（已配對獲利、保證金）去重與比對的邏輯，改為只依單號（`strategyId`）與日期時間（`symbol + createdTime`）比對去重。

## [1.3.6] - 2026-12-21

### Fixed
- **Chrome 幣安網格監控擴充套件 (`chrome-binance-monitor/content.js`)**:
  - `seenGridsMap` 去重時先從 `gridDetailsCache` 反查 DOM 列的 `strategyId`，並補上「同合約 + 同區間 + 相近已配對獲利」去重機制，徹底移除無開倉時間與風險率的 API 重複殘留項目。

## [1.3.5] - 2026-12-21

### Fixed
- **Chrome 幣安網格監控擴充套件 (`chrome-binance-monitor/content.js`)**:
  - 於 `scanOnce()` 加入依 `strategyId` 去重 `seenGridsMap`，自動保留有開倉時間與風險率的完整項目，移除 API 攔截產生的重複列。
  - `ALERTAPP_BINANCE_HOOK` 比對 `seenGridsMap` 既有的 `strategyId` 直接更新原項目，並修正 `幣別_區間` 舊 key 跨筆誤套問題。

## [1.3.4] - 2026-12-21

### Fixed
- **Chrome 幣安網格監控擴充套件 (`chrome-binance-monitor/content.js`)**:
  - 自動移除已刪除或未抓到的網格：無虛擬列表截斷（小於 18 筆）時立即移除不在畫面上的項目；有虛擬列表時將留存期限從 12 小時縮短為 15 分鐘，並在收到已停止/取消 API 狀態或無運行中網格時同步清理清單。

## [1.3.3] - 2026-12-21

### Fixed
- **Chrome 幣安網格監控擴充套件 (`chrome-binance-monitor/content.js`)**:
  - 強化 `enrichWithBotDetails()` 快取比對邏輯，支援依 `cacheKey`、`domStrategyId` / `strategyId`、`symbol + createdTime` 與 `幣別_價格區間` 四層比對，修正跨電腦同步後部分網格仍顯示未初始化的問題。

## [1.3.2] - 2026-12-21

### Added & Fixed
- **Chrome 幣安網格監控擴充套件 (`chrome-binance-monitor/`)**:
  - 支援 `https://binance.bh/*`、`https://*.binance.bh/*` 與 `https://*.binance.com/*` 網域（含 `manifest.json`、`background.js`、`popup.js`），並於 `content.js` 補齊簡體中文抽屜關鍵字。
  - 新增 `gridDetailsCache` 與中控雙向同步（`background.js`、`content.js`），換電腦時自動從中控取得已知起始價、強平價與單號，避免重複顯示未初始化。
- **後端中控明細快取 (`backend/`)**:
  - 新增 `GET / PUT /api/v1/binance/grid-details` API（`src/store.ts`、`src/app.ts`），可自動從歷史快照回填並合併各電腦回傳的網格起始價與單號資料。

## [1.3.1] - 2026-12-21

### Fixed
- **Web 管理主控台 (`backend/public/index.html`)**:
  - 補上缺失的 `escapeHtml()` 函式並加入儲存失敗提示，修正中控設定「💾 儲存中控設定（立即生效）」點擊無反應的問題。

## [1.3.0] - 2026-12-21

### Added
- **中控設定與跨機自動同步 (`backend/`, `chrome-binance-monitor/`)**:
  - 後端新增 `BinanceMonitorConfig`（`src/types.ts`、`src/store.ts`、`src/app.ts`），提供 `GET / PUT /api/v1/binance/config` 將監控開關、預設／各合約風險門檻、掃描／冷卻／紀錄／重整間隔持久化於 SQLite `app_settings`。
  - Web 管理主控台（`public/index.html`）新增「🎛 幣安網格監控中控設定」介面，支援透過網址遠端調整預設與各合約門檻。
  - Chrome 擴充套件（`background.js`、`popup.html`、`popup.js`）支援每 1 分鐘自動向 `Webhook URL` 網域同步中控設定，並在儲存時雙向推送至中控（首次升級時若中控未初始化會自動上傳本機現有合約門檻）。
  - 新增 `tests/api.test.ts` 中控設定正規化與讀寫測試。

## [1.2.2] - 2026-12-18

### Fixed
- **Chrome 幣安網格監控擴充套件 (`chrome-binance-monitor/`)**:
  - 擴大 `content.js` 抽屜文字讀取上限至 `40,000` 字元，避免大量掛單時截斷底部的「網格詳情」。
  - 支援無持倉網格的「網格詳情」偵測（`網格起始價格` + `價格範圍` / `策略號碼`），並優先以 `strategyId` 直接比對清單中的網格。

## [1.2.1] - 2026-12-18

### Fixed
- **Chrome 幣安網格監控擴充套件 (`chrome-binance-monitor/`)**:
  - 強化 `content.js` 對 `Extension context invalidated` 的防呆保護（新增 `safeStorageSet` 與 `scanOnce()` 前的執行環境檢查）。
  - 修正抽屜讀取功能（`extractDetailViewIfOpen()`）：擴大抽屜 DOM 容器選擇器、改用 `extractSpacedText()` 避免文字黏連、支援 `預估強平價` 關鍵字並補齊 `seenGridsMap` / 即時表格列比對。
  - 清理 `popup.js` 內重複的 `clearCacheLink` 事件監聽器。

## [1.2.0] - 2026-12-18

### Added & Changed
- **後端警示平台 (`backend/`)**:
  - 新增異常寄信通知服務（`src/mailer.ts`、`src/watchdog.ts`）：每 60 秒檢查 iOS 裝置離線時間與幣安資料最後更新時間，超過門檻即透過 SMTP 寄送異常通知（支援冷卻時間與恢復後自動重置）。
  - 新增 `app_settings` 資料表與 `/api/v1/mail/config`、`/api/v1/mail/test`、`/api/v1/binance/heartbeat` API（`src/store.ts`、`src/app.ts`），並於 Web 主控台（`public/index.html`）加入寄信設定與測試信介面。
- **Chrome 幣安網格監控擴充套件 (`chrome-binance-monitor/`)**:
  - `background.js` 新增每 5 分鐘自動發送 `/api/v1/binance/heartbeat` 心跳至後端。
  - `content.js` 與 `page_hook.js` 新增 `seenGridsMap` 累計快取、捲動掃描與 API 指標同步，支援完整追蹤超過 20 筆的虛擬列表網格並自動排除已停止項目。
- **iOS AlertApp (`ios/AlertApp/`)**:
  - 更換 App 圖示（`Assets.xcassets/`）。
  - 加強音訊中斷恢復與背景保活自動重連 WebSocket 機制（`AlertAudioManager.swift`、`AlertServiceClient.swift`）。
  - 警示清單第一行新增顯示發生時間與相對時間（多久前）（`AlertModels.swift`、`ContentView.swift`）。

## [1.1.0] - 2026-12-09

### Changed & Fixed
- **iOS AlertApp (`ios/AlertApp/`)**:
  - 預設後端網域改為 `https://alert.euf-api.com`。
  - 修正 WebSocket 舊 task 取消時觸發無限重連閃跳的競態問題。
  - 修正點擊推播通知進入 App 時因 `UNUserNotificationCenterDelegate` `async` 橋接導致的閃退，並於點擊通知時立即停止響鈴且復原音量。
  - 在設定頁新增「警示音量」滑桿（10%～100%）。
- **Chrome 幣安網格監控擴充套件 (`chrome-binance-monitor/`)**:
  - 移除「現價」欄位顯示，並徹底移除自動點擊幣安按鈕邏輯，改為 100% 純被動讀取。
  - 新增「紀錄(分)」與「重整(分, 0關)」自訂間隔（最小皆可設為 1 分鐘），並顯示上次自動重整時間。
  - 新增「清除快取」連結，且每小時紀錄與總覽連結自動跟隨 Webhook URL 網域。
  - 新增 `safeSendMessage` 保護，避免擴充套件重載時舊分頁報 `Extension context invalidated` 錯誤。

## [1.0.0] - 2026-12-09

### Added
- **後端警示平台 (`backend/`)**:
  - 多專案管理、API Key 與 Webhook Token 驗證（支援一般 JSON 與 Mail-to-Webhook 格式）。
  - 多通道即時派送：WebSocket（iOS / IoT）、APNs（支援 `time-sensitive` 過渡模式與 `critical` 模式）、HTTP Webhook 與 MQTT。
  - SQLite 持久化與 Web 管理主控台（`public/index.html`）。
- **獨立分析資料庫與歷史數據查詢 (`docker-compose.yml`, `analyticsDb.ts`, `public/analytics.html`)**:
  - 建立獨立 PostgreSQL 16 容器（`binance_analytics`，Port `5433`），包含 `capture_batches` 與 `grid_observations` 正規化資料表。
  - 新增 `/analytics.html` 歷史數據查詢頁，支援幣別、單號、起訖時間篩選、雙線走勢圖與 CSV 匯出。
- **iOS AlertApp (`ios/AlertApp/`)**:
  - SwiftUI 緊急警示 App（無需上架 App Store），透過 `AVAudioSession (.playback)` 強制無視物理靜音鍵發聲並自動拉高系統音量、點擊推播/查看後自動復原音量、內建背景保活與設定內「強制不通知」開關。
- **Chrome 幣安合約網格監控擴充套件 (`chrome-binance-monitor/`)**:
  - 純被動讀取幣安 `U 本位網格` 清單所有欄位（合約、開倉時間、保證金、總盈利、已配對利潤、未配對盈虧、資金費用、配對次數、價格區間、風險率、運行時間、止盈/止損）。
  - 支援依不同合約設定風險值門檻警報、未初始化置頂與開倉時間排序、已停止網格自動隱藏、每小時自動入庫與定期重整分頁。
- **Mac Mini 部署與打包腳本**:
  - 新增 `Start_AlertApp.command`、`Stop_AlertApp.command`、`Pack_For_MacMini.command`、`DEPLOY_MAC_MINI.md` 與 `GEMINI_SETUP_PROMPT.md`。
