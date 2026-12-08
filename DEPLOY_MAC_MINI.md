# 幣安網格分析資料庫 & Mac Mini 移轉部署指南

## 1. 獨立分析資料庫連線資訊（PostgreSQL 16）

本專案已透過 [docker-compose.yml](file:///Users/kevinlai/Project/AlertApp/docker-compose.yml) 建立獨立的 PostgreSQL 資料庫（設定檔位於 [.env](file:///Users/kevinlai/Project/AlertApp/.env)）：

| 項目 | 值 |
| :--- | :--- |
| **Host** | `127.0.0.1` |
| **Port** | `5433`（避開常見的預設 5432） |
| **Database** | `binance_analytics` |
| **Username** | `binance_analyst` |
| **Password** | `AlertBinance#2026!`（可於 `.env` 修改） |

可用 **TablePlus / DBeaver / pgAdmin / Python (`psycopg` / `pandas`)** 直接連線分析。

---

## 2. 資料表結構（供後續分析用）

1. **`capture_batches`**：每一次抓取的批次紀錄（時間點、總已配對利潤、總盈利、總未配對盈虧、網格數、`raw_payload` JSONB）。
2. **`grid_observations`**：每一筆網格在該時間點的完整快照（已正規化方便 `GROUP BY`）：
   * `captured_at`、`symbol`、`contract`、`strategy_id`、`grid_key`
   * `price_range`、`low_price`、`high_price`、`start_price`（開倉價）、`current_price`、`liquidation_price`（強平價）
   * `invested_margin`、`total_profit`、`funding_fee`、`matched_profit`、`unmatched_profit`
   * `position_qty`、`position_percent`、`vs_start_percent`、`risk_value`、`risk_text`、`raw_json`

### 常用分析 SQL 範例
```sql
-- 1. 查看各合約每小時已配對利潤變化
SELECT
  DATE_TRUNC('hour', captured_at) AS hour,
  symbol,
  MAX(matched_profit) AS matched_profit,
  MIN(risk_value) AS min_risk
FROM grid_observations
GROUP BY 1, 2
ORDER BY 1 DESC, 2;

-- 2. 查看最近 20 筆完整網格觀測紀錄
SELECT captured_at, symbol, strategy_id, start_price, matched_profit, total_profit, risk_value
FROM grid_observations
ORDER BY captured_at DESC
LIMIT 20;
```

---

## 3. 移轉到另一台 Mac Mini 部署步驟

1. **打包整個 `AlertApp` 資料夾**（包含 `pgdata/` 即可保留所有歷史分析資料，以及 `backend/data/` 保留警報設定）：
   ```bash
   # 在原電腦先暫停容器確保資料一致性
   docker compose stop
   ```
   將整個 `/Users/kevinlai/Project/AlertApp` 複製到 Mac Mini（例如透過 AirDrop、外接碟、SMB 或 `rsync`）。
2. **在 Mac Mini 上啟動（需先安裝 Docker Desktop 與 Node.js）**：
   ```bash
   cd /path/to/AlertApp
   docker compose up -d
   cd backend
   npm install
   npm run build
   npm run start
   ```
3. **驗證資料庫狀態**：
   打開瀏覽器或執行：
   ```bash
   curl http://localhost:3000/api/v1/binance/analytics/status
   ```
   看到 `"connected": true` 即代表移轉完成！

