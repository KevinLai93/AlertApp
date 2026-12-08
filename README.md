# AlertApp 警示服務平台

這是一套完整的 **Alert 警示服務平台**，包含：
1. **後端平台 (`backend/`)**：接收 Webhook（支援一般 JSON 與 Mail-to-Webhook 格式）或 API 觸發，將警示同步派送給同專案下的 **iPhone Alert App** 與 **IoT 裝置**（支援 WebSocket、HTTP Webhook、MQTT）。內建 SQLite 持久化與 Web 管理主控台。
2. **iOS AlertApp (`ios/AlertApp/`)**：針對 iPhone 設計的 SwiftUI 警示 App（無需上架 App Store）。採用 **過渡/備援方案**，透過 `AVAudioSession (.playback)` 強制無視側邊物理靜音鍵發聲、搭配 **Time-Sensitive 通知**穿透勿擾模式，並預留 **Critical Alerts** 無縫升級開關。
3. **IoT 範例 (`iot-examples/`)**：可立即執行的 WebSocket IoT 裝置模擬器。

---

## 1. 啟動後端平台

```bash
cd backend
npm install
npm run dev
```

啟動後，終端機會印出預設專案的 `Project ID`、`API Key` 與 `Webhook URL`。
打開瀏覽器前往 **http://localhost:3000** 即可進入 Web 管理主控台。

### 觸發 Alert 的兩種方式

1. **Webhook 觸發（適合 Mail -> Webhook、Grafana、Uptime 監控等）**：
   ```bash
   curl -X POST http://localhost:3000/api/v1/webhooks/<你的_WEBHOOK_TOKEN> \
     -H "Content-Type: application/json" \
     -d '{"subject":"機房溫度過高","text":"目前溫度 42°C，請立即確認！","from":"alert@company.com"}'
   ```
2. **API 觸發**：
   ```bash
   curl -X POST http://localhost:3000/api/v1/alerts \
     -H "Content-Type: application/json" \
     -H "X-API-Key: <你的_API_KEY>" \
     -d '{"title":"服務異常","message":"Payment API 回應逾時","severity":"critical"}'
   ```

---

## 2. 啟動 IoT 裝置模擬器

```bash
node iot-examples/iot_ws_client.mjs
```

連線後，當你從後端觸發 Alert，IoT 終端機與 Web 管理主控台會同步收到警報與解除通知。

---

## 3. 在 iPhone 上安裝與測試 AlertApp（免上架 App Store）

1. 在 Mac 開啟 **Xcode** -> **File > New > Project...** -> 選擇 **iOS > App**（Interface: SwiftUI, Product Name: `AlertApp`）。
2. 將 `ios/AlertApp/AlertApp/` 內的 Swift 檔案（`AlertApp.swift`, `ContentView.swift`, `AlertModels.swift`, `AlertAudioManager.swift`, `NotificationManager.swift`, `AlertServiceClient.swift`）與 `Info.plist` 加入你的 Xcode 專案（取代預設檔案）。
3. 在 Xcode 專案設定 **Signing & Capabilities**：
   * 勾選 **Background Modes** -> 勾選 `Audio, AirPlay, and Picture in Picture` 與 `Remote notifications`。
   * （選用）加入 **Time Sensitive Notifications** capability。
4. 用傳輸線連接 iPhone，選擇你的 iPhone 實機並按下 **Run (⌘R)** 安裝（個人免費 Apple ID 即可安裝測試）。
5. 打開 App 右上角設定，填入後端電腦的區域網路 IP（例如 `http://192.168.1.50:3000`），點「儲存並連線」。
6. **測試靜音穿透**：把 iPhone 側邊物理靜音開關撥到靜音，點擊 App 內的「立即測試強制警報聲與震動」或從後端發送 Webhook，App 會強制播放高音量雙頻警報聲與震動直到按下「確認並解除警報」。

### 未來升級為 Apple 官方 Critical Alerts（完全背景/關閉 App 也能無視靜音鍵）
當你取得付費 Apple Developer 帳號並向 Apple 申請通過 `com.apple.developer.usernotifications.critical-alerts` 權限後：
1. 在 `NotificationManager.swift` 將 `enableCriticalAlerts` 改為 `true`。
2. 在後端 Web 主控台將該專案的「iOS 推播模式」切換為 `critical` 並設定 `APNS_TEAM_ID`、`APNS_KEY_ID`、`APNS_BUNDLE_ID`、`APNS_PRIVATE_KEY_PATH` 環境變數即可。

---

## 4. 執行自動化測試

```bash
cd backend
npm test
```

