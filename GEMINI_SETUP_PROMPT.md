# Mac Mini 自動部署說明（給另一台電腦的 AI / Gemini 執行用）

請在解壓縮後的 `AlertApp` 資料夾內，依序執行以下步驟完成部署與啟動：

1. **檢查環境**：確認這台 Mac Mini 已安裝 `node`（建議 v20+）與 `docker`（Docker Desktop 已開啟）。
2. **確認 `.env` 與 `docker-compose.yml`**：
   - PostgreSQL 預設跑在 `127.0.0.1:5433`
   - Database：`binance_analytics`
   - User：`binance_analyst`
   - Password：`AlertBinance#2026!`
3. **啟動獨立分析資料庫**：
   ```bash
   docker compose up -d
   ```
4. **安裝並啟動後端**：
   ```bash
   cd backend
   npm install
   npm run build
   npm run start
   ```
   （或直接雙擊根目錄的 `Start_AlertApp.command` 也可一鍵啟動以上全部步驟。）
5. **驗證服務是否正常**：
   ```bash
   curl http://localhost:3000/health
   curl http://localhost:3000/api/v1/binance/analytics/status
   ```
   確認回傳 `"connected": true`。
6. **安裝 Chrome 擴充套件**：
   - 打開 Chrome -> `chrome://extensions` -> 開啟「開發人員模式」->「載入未封裝項目」-> 選擇本專案的 `chrome-binance-monitor` 資料夾。
   - 登入幣安並開啟「交易機器人 > U 本位網格」分頁即可開始監控與每小時紀錄。
