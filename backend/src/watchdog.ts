import type { AlertStore } from './store.js';
import type { WsHub } from './wsHub.js';
import type { MailerService } from './mailer.js';

export interface WatchdogLogEntry {
  key: string;
  subject: string;
  status: 'sent' | 'failed';
  detail: string;
  at: string;
}

export class WatchdogService {
  private timer: NodeJS.Timeout | null = null;
  private lastBinanceDataAt: number | null = null;
  private lastSentAt = new Map<string, number>();
  private recentLogs: WatchdogLogEntry[] = [];

  constructor(
    private store: AlertStore,
    private wsHub: WsHub,
    private mailer: MailerService
  ) {
    // 若資料庫已有歷史快照，初始化最後取得幣安資料時間
    const latest = this.store.listBinanceSnapshots(1)[0];
    if (latest) {
      const ts = Date.parse(latest.capturedAt);
      if (Number.isFinite(ts)) {
        this.lastBinanceDataAt = ts;
      }
    }
  }

  markBinanceAlive(timestampIso?: string): void {
    const ts = timestampIso ? Date.parse(timestampIso) : Date.now();
    this.lastBinanceDataAt = Number.isFinite(ts) ? ts : Date.now();
    this.lastSentAt.delete('binance_stale');
  }

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.checkOnce().catch((err) => {
        console.warn('[Watchdog] check error:', err instanceof Error ? err.message : err);
      });
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  getStatus() {
    const devices = this.store.listDevices().filter((d) => d.kind === 'ios' && d.enabled);
    const onlineIosCount = devices.filter((d) => this.wsHub.isDeviceOnline(d.projectId, d.id)).length;
    return {
      lastBinanceDataAt: this.lastBinanceDataAt ? new Date(this.lastBinanceDataAt).toISOString() : null,
      iosDeviceCount: devices.length,
      onlineIosCount,
      recentLogs: this.recentLogs.slice(0, 10),
    };
  }

  private async notifyIfAllowed(key: string, subject: string, body: string, cooldownMinutes: number): Promise<void> {
    const now = Date.now();
    const prev = this.lastSentAt.get(key);
    if (prev && now - prev < cooldownMinutes * 60_000) {
      return;
    }

    const res = await this.mailer.sendEmail(subject, body);
    this.lastSentAt.set(key, now);
    this.recentLogs.unshift({
      key,
      subject,
      status: res.ok ? 'sent' : 'failed',
      detail: res.detail,
      at: new Date().toISOString(),
    });
    if (this.recentLogs.length > 20) {
      this.recentLogs.length = 20;
    }
  }

  async checkOnce(): Promise<void> {
    const cfg = this.store.getMailConfig();
    if (!cfg.enabled) return;

    const now = Date.now();

    // 1. 檢查已註冊的 iOS 手機是否離線超過 offlineMinutes
    const iosDevices = this.store.listDevices().filter((d) => d.kind === 'ios' && d.enabled);
    for (const dev of iosDevices) {
      const key = `ios_offline:${dev.id}`;
      const online = this.wsHub.isDeviceOnline(dev.projectId, dev.id);
      if (online) {
        this.lastSentAt.delete(key);
        continue;
      }
      if (!dev.lastSeenAt) continue;
      const lastSeenMs = Date.parse(dev.lastSeenAt);
      if (!Number.isFinite(lastSeenMs)) continue;

      const offlineMin = (now - lastSeenMs) / 60_000;
      // 超過 offlineMinutes 且屬於最近 7 天內曾活躍過的裝置
      if (offlineMin >= cfg.offlineMinutes && offlineMin < 7 * 24 * 60) {
        await this.notifyIfAllowed(
          key,
          `⚠️ [AlertApp 異常] 手機已離線：${dev.name}`,
          `AlertApp 偵測到手機端已離線超過 ${Math.floor(offlineMin)} 分鐘。\n\n裝置名稱：${dev.name} (${dev.id})\n最後在線：${new Date(
            lastSeenMs
          ).toLocaleString()}\n\n請確認手機 AlertApp 是否被關閉、休眠或斷網。`,
          cfg.cooldownMinutes
        );
      }
    }

    // 2. 檢查是否超過 binanceStaleMinutes (預設 30 分鐘) 沒有取得幣安資料
    if (this.lastBinanceDataAt !== null) {
      const staleMin = (now - this.lastBinanceDataAt) / 60_000;
      if (staleMin >= cfg.binanceStaleMinutes) {
        await this.notifyIfAllowed(
          'binance_stale',
          `⚠️ [AlertApp 異常] 幣安監控超過 ${Math.floor(staleMin)} 分鐘未更新資料`,
          `AlertApp 後端已超過 ${Math.floor(staleMin)} 分鐘（門檻 ${cfg.binanceStaleMinutes} 分鐘）未收到幣安網格擴充套件的心跳或數據。\n\n最後收到時間：${new Date(
            this.lastBinanceDataAt
          ).toLocaleString()}\n\n請檢查掛機電腦的 Chrome 幣安分頁是否登出、休眠或斷線。`,
          cfg.cooldownMinutes
        );
      }
    }
  }
}
