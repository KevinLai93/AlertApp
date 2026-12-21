import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AlertEvent,
  AlertSeverity,
  BinanceGridSnapshotItem,
  BinanceMonitorConfig,
  BinanceSnapshot,
  DeliveryLog,
  Device,
  DeviceKind,
  IoTTransport,
  MailConfig,
  Project,
  PushMode,
} from './types.js';

export class AlertStore {
  private db: DatabaseSync;
  readonly snapshotsDir: string;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      this.snapshotsDir = path.join(path.dirname(dbPath), 'snapshots');
    } else {
      this.snapshotsDir = '/tmp/alertapp-test-snapshots';
    }
    fs.mkdirSync(this.snapshotsDir, { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        api_key TEXT NOT NULL UNIQUE,
        webhook_token TEXT NOT NULL UNIQUE,
        push_mode TEXT NOT NULL DEFAULT 'time-sensitive',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('ios', 'iot')),
        apns_token TEXT,
        iot_transport TEXT,
        endpoint_url TEXT,
        mqtt_topic TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        last_seen_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS alerts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'critical',
        source TEXT NOT NULL DEFAULT 'api',
        metadata_json TEXT NOT NULL DEFAULT '{}',
        acknowledged INTEGER NOT NULL DEFAULT 0,
        acknowledged_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS delivery_logs (
        id TEXT PRIMARY KEY,
        alert_id TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
        device_id TEXT NOT NULL,
        device_name TEXT NOT NULL,
        device_kind TEXT NOT NULL,
        channel TEXT NOT NULL,
        status TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS binance_snapshots (
        id TEXT PRIMARY KEY,
        captured_at TEXT NOT NULL,
        total_matched_profit REAL NOT NULL DEFAULT 0,
        grids_json TEXT NOT NULL DEFAULT '[]',
        screenshot_file TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  ensureDefaultProject(): Project {
    const existing = this.listProjects();
    if (existing.length > 0) {
      return existing[0];
    }
    return this.createProject({
      id: 'default-project',
      name: 'Default Alert Project',
      description: '預設警示專案（可接 Webhook / Mail / API 並推播至 iPhone 與 IoT 裝置）',
      pushMode: 'time-sensitive',
    });
  }

  createProject(input: {
    id?: string;
    name: string;
    description?: string;
    pushMode?: PushMode;
  }): Project {
    const project: Project = {
      id: input.id ?? `proj_${crypto.randomBytes(6).toString('hex')}`,
      name: input.name,
      description: input.description ?? '',
      apiKey: `ak_${crypto.randomBytes(16).toString('hex')}`,
      webhookToken: `wh_${crypto.randomBytes(16).toString('hex')}`,
      pushMode: input.pushMode ?? 'time-sensitive',
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO projects (id, name, description, api_key, webhook_token, push_mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        project.id,
        project.name,
        project.description,
        project.apiKey,
        project.webhookToken,
        project.pushMode,
        project.createdAt
      );
    return project;
  }

  listProjects(): Project[] {
    const rows = this.db.prepare('SELECT * FROM projects ORDER BY created_at ASC').all() as Record<string, unknown>[];
    return rows.map(this.mapProject);
  }

  getProjectById(id: string): Project | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProject(row) : null;
  }

  getProjectByApiKey(apiKey: string): Project | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE api_key = ?').get(apiKey) as Record<string, unknown> | undefined;
    return row ? this.mapProject(row) : null;
  }

  getProjectByWebhookToken(webhookToken: string): Project | null {
    const row = this.db
      .prepare('SELECT * FROM projects WHERE webhook_token = ?')
      .get(webhookToken) as Record<string, unknown> | undefined;
    return row ? this.mapProject(row) : null;
  }

  updateProjectPushMode(projectId: string, pushMode: PushMode): Project | null {
    this.db.prepare('UPDATE projects SET push_mode = ? WHERE id = ?').run(pushMode, projectId);
    return this.getProjectById(projectId);
  }

  upsertDevice(input: {
    id?: string;
    projectId: string;
    name: string;
    kind: DeviceKind;
    apnsToken?: string | null;
    iotTransport?: IoTTransport | null;
    endpointUrl?: string | null;
    mqttTopic?: string | null;
    enabled?: boolean;
  }): Device {
    const now = new Date().toISOString();
    const id = input.id ?? `dev_${crypto.randomBytes(6).toString('hex')}`;
    const existing = this.getDeviceById(id);
    if (existing) {
      this.db
        .prepare(
          `UPDATE devices
           SET name = ?, kind = ?, apns_token = ?, iot_transport = ?, endpoint_url = ?, mqtt_topic = ?, enabled = ?, last_seen_at = ?
           WHERE id = ?`
        )
        .run(
          input.name,
          input.kind,
          input.apnsToken ?? existing.apnsToken ?? null,
          input.iotTransport ?? existing.iotTransport ?? null,
          input.endpointUrl ?? existing.endpointUrl ?? null,
          input.mqttTopic ?? existing.mqttTopic ?? null,
          input.enabled === undefined ? (existing.enabled ? 1 : 0) : input.enabled ? 1 : 0,
          now,
          id
        );
      return this.getDeviceById(id)!;
    }

    const device: Device = {
      id,
      projectId: input.projectId,
      name: input.name,
      kind: input.kind,
      apnsToken: input.apnsToken ?? null,
      iotTransport: input.iotTransport ?? (input.kind === 'iot' ? 'websocket' : null),
      endpointUrl: input.endpointUrl ?? null,
      mqttTopic: input.mqttTopic ?? null,
      enabled: input.enabled ?? true,
      lastSeenAt: now,
      createdAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO devices (id, project_id, name, kind, apns_token, iot_transport, endpoint_url, mqtt_topic, enabled, last_seen_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        device.id,
        device.projectId,
        device.name,
        device.kind,
        device.apnsToken ?? null,
        device.iotTransport ?? null,
        device.endpointUrl ?? null,
        device.mqttTopic ?? null,
        device.enabled ? 1 : 0,
        device.lastSeenAt ?? null,
        device.createdAt
      );
    return device;
  }

  touchDevice(deviceId: string): void {
    this.db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(new Date().toISOString(), deviceId);
  }

  getDeviceById(id: string): Device | null {
    const row = this.db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapDevice(row) : null;
  }

  listDevices(projectId?: string): Device[] {
    const rows = (
      projectId
        ? this.db.prepare('SELECT * FROM devices WHERE project_id = ? ORDER BY created_at DESC').all(projectId)
        : this.db.prepare('SELECT * FROM devices ORDER BY created_at DESC').all()
    ) as Record<string, unknown>[];
    return rows.map(this.mapDevice);
  }

  deleteDevice(deviceId: string): boolean {
    const res = this.db.prepare('DELETE FROM devices WHERE id = ?').run(deviceId);
    return Number(res.changes) > 0;
  }

  createAlert(input: {
    projectId: string;
    title: string;
    message: string;
    severity?: AlertSeverity;
    source?: string;
    metadata?: Record<string, unknown>;
  }): AlertEvent {
    const alert: AlertEvent = {
      id: `alt_${crypto.randomBytes(6).toString('hex')}`,
      projectId: input.projectId,
      title: input.title,
      message: input.message,
      severity: input.severity ?? 'critical',
      source: input.source ?? 'api',
      metadata: input.metadata ?? {},
      acknowledged: false,
      acknowledgedAt: null,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO alerts (id, project_id, title, message, severity, source, metadata_json, acknowledged, acknowledged_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)`
      )
      .run(
        alert.id,
        alert.projectId,
        alert.title,
        alert.message,
        alert.severity,
        alert.source,
        JSON.stringify(alert.metadata),
        alert.createdAt
      );
    return alert;
  }

  acknowledgeAlert(alertId: string): AlertEvent | null {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE alerts SET acknowledged = 1, acknowledged_at = ? WHERE id = ?').run(now, alertId);
    return this.getAlertById(alertId);
  }

  getAlertById(id: string): AlertEvent | null {
    const row = this.db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapAlert(row) : null;
  }

  listAlerts(projectId?: string, limit = 50): AlertEvent[] {
    const rows = (
      projectId
        ? this.db
            .prepare('SELECT * FROM alerts WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
            .all(projectId, limit)
        : this.db.prepare('SELECT * FROM alerts ORDER BY created_at DESC LIMIT ?').all(limit)
    ) as Record<string, unknown>[];
    return rows.map(this.mapAlert);
  }

  addDeliveryLog(log: Omit<DeliveryLog, 'id' | 'createdAt'>): DeliveryLog {
    const entry: DeliveryLog = {
      ...log,
      id: `log_${crypto.randomBytes(6).toString('hex')}`,
      createdAt: new Date().toISOString(),
    };
    this.db
      .prepare(
        `INSERT INTO delivery_logs (id, alert_id, device_id, device_name, device_kind, channel, status, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.id,
        entry.alertId,
        entry.deviceId,
        entry.deviceName,
        entry.deviceKind,
        entry.channel,
        entry.status,
        entry.detail,
        entry.createdAt
      );
    return entry;
  }

  listDeliveryLogs(alertId: string): DeliveryLog[] {
    const rows = this.db
      .prepare('SELECT * FROM delivery_logs WHERE alert_id = ? ORDER BY created_at ASC')
      .all(alertId) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      alertId: String(r.alert_id),
      deviceId: String(r.device_id),
      deviceName: String(r.device_name),
      deviceKind: r.device_kind as DeviceKind,
      channel: r.channel as DeliveryLog['channel'],
      status: r.status as DeliveryLog['status'],
      detail: String(r.detail ?? ''),
      createdAt: String(r.created_at),
    }));
  }

  saveBinanceSnapshot(input: {
    capturedAt?: string;
    grids: BinanceGridSnapshotItem[];
    screenshotBase64?: string;
  }): BinanceSnapshot {
    const id = `snap_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    const capturedAt = input.capturedAt || now;
    const totalMatchedProfit = Number(
      input.grids.reduce((sum, g) => sum + (Number.isFinite(g.matchedProfit) ? g.matchedProfit : 0), 0).toFixed(4)
    );

    let screenshotFile: string | null = null;
    if (input.screenshotBase64) {
      const base64Data = input.screenshotBase64.replace(/^data:image\/\w+;base64,/, '');
      screenshotFile = `${id}.png`;
      fs.writeFileSync(path.join(this.snapshotsDir, screenshotFile), Buffer.from(base64Data, 'base64'));
    }

    this.db
      .prepare(
        `INSERT INTO binance_snapshots (id, captured_at, total_matched_profit, grids_json, screenshot_file, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, capturedAt, totalMatchedProfit, JSON.stringify(input.grids), screenshotFile, now);

    const detailUpdates: Record<string, Record<string, unknown>> = {};
    for (const g of input.grids) {
      if (g.startPrice || g.liquidationPrice || g.strategyId) {
        const key = `${g.symbol}_${g.createdTime || g.priceRange || g.strategyId}`;
        detailUpdates[key] = {
          symbol: g.symbol,
          strategyId: g.strategyId ?? null,
          createdTime: g.createdTime ?? null,
          priceRange: g.priceRange ?? '',
          startPrice: g.startPrice ?? null,
          liquidationPrice: g.liquidationPrice ?? null,
          currentPrice: g.currentPrice ?? null,
          updatedAt: now,
        };
      }
    }
    if (Object.keys(detailUpdates).length > 0) {
      this.mergeGridDetailsCache(detailUpdates);
    }

    return {
      id,
      capturedAt,
      totalMatchedProfit,
      grids: input.grids,
      hasScreenshot: Boolean(screenshotFile),
      screenshotFile,
      createdAt: now,
    };
  }

  listBinanceSnapshots(limit = 48): BinanceSnapshot[] {
    const rows = this.db
      .prepare('SELECT * FROM binance_snapshots ORDER BY captured_at DESC LIMIT ?')
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => {
      let grids: BinanceGridSnapshotItem[] = [];
      try {
        grids = JSON.parse(String(r.grids_json ?? '[]'));
      } catch {
        grids = [];
      }
      const screenshotFile = r.screenshot_file ? String(r.screenshot_file) : null;
      return {
        id: String(r.id),
        capturedAt: String(r.captured_at),
        totalMatchedProfit: Number(r.total_matched_profit ?? 0),
        grids,
        hasScreenshot: Boolean(screenshotFile),
        screenshotFile,
        createdAt: String(r.created_at),
      };
    });
  }

  getBinanceSnapshotById(id: string): BinanceSnapshot | null {
    const row = this.db.prepare('SELECT * FROM binance_snapshots WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    let grids: BinanceGridSnapshotItem[] = [];
    try {
      grids = JSON.parse(String(row.grids_json ?? '[]'));
    } catch {
      grids = [];
    }
    const screenshotFile = row.screenshot_file ? String(row.screenshot_file) : null;
    return {
      id: String(row.id),
      capturedAt: String(row.captured_at),
      totalMatchedProfit: Number(row.total_matched_profit ?? 0),
      grids,
      hasScreenshot: Boolean(screenshotFile),
      screenshotFile,
      createdAt: String(row.created_at),
    };
  }

  close(): void {
    this.db.close();
  }

  getMailConfig(): MailConfig {
    const defaults: MailConfig = {
      enabled: process.env.MAIL_ENABLED === 'true',
      smtpHost: process.env.SMTP_HOST ?? 'smtp.gmail.com',
      smtpPort: Number(process.env.SMTP_PORT ?? 465) || 465,
      smtpUser: process.env.SMTP_USER ?? '',
      smtpPass: process.env.SMTP_PASS ?? '',
      toEmails: process.env.MAIL_TO ?? '',
      offlineMinutes: Number(process.env.MAIL_OFFLINE_MINUTES ?? 2) || 2,
      binanceStaleMinutes: Number(process.env.MAIL_BINANCE_STALE_MINUTES ?? 30) || 30,
      cooldownMinutes: Number(process.env.MAIL_COOLDOWN_MINUTES ?? 30) || 30,
    };

    const row = this.db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get('mail_config') as
      | { value_json: string }
      | undefined;
    if (!row) return defaults;
    try {
      const parsed = JSON.parse(row.value_json) as Partial<MailConfig>;
      return { ...defaults, ...parsed };
    } catch {
      return defaults;
    }
  }

  saveMailConfig(partial: Partial<MailConfig>): MailConfig {
    const current = this.getMailConfig();
    const next: MailConfig = {
      ...current,
      ...partial,
      smtpPass:
        partial.smtpPass && partial.smtpPass !== '******'
          ? partial.smtpPass
          : current.smtpPass,
      smtpPort: Number(partial.smtpPort ?? current.smtpPort) || 465,
      offlineMinutes: Math.max(1, Number(partial.offlineMinutes ?? current.offlineMinutes) || 2),
      binanceStaleMinutes: Math.max(1, Number(partial.binanceStaleMinutes ?? current.binanceStaleMinutes) || 30),
      cooldownMinutes: Math.max(1, Number(partial.cooldownMinutes ?? current.cooldownMinutes) || 30),
    };
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run('mail_config', JSON.stringify(next), new Date().toISOString());
    return next;
  }

  getBinanceMonitorConfig(): BinanceMonitorConfig {
    const defaults: BinanceMonitorConfig = {
      enabled: true,
      autoSnapshotEnabled: true,
      riskThreshold: 2.5,
      contractThresholds: {},
      pollIntervalSec: 5,
      cooldownSec: 180,
      snapshotIntervalMinutes: 60,
      refreshIntervalMinutes: 30,
      updatedAt: new Date(0).toISOString(),
    };

    const row = this.db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get('binance_monitor_config') as
      | { value_json: string }
      | undefined;
    if (!row) return defaults;
    try {
      const parsed = JSON.parse(row.value_json) as Partial<BinanceMonitorConfig>;
      return {
        ...defaults,
        ...parsed,
        contractThresholds: parsed.contractThresholds && typeof parsed.contractThresholds === 'object'
          ? parsed.contractThresholds
          : {},
      };
    } catch {
      return defaults;
    }
  }

  saveBinanceMonitorConfig(partial: Partial<BinanceMonitorConfig>): BinanceMonitorConfig {
    const current = this.getBinanceMonitorConfig();
    const rawMap =
      partial.contractThresholds !== undefined ? partial.contractThresholds : current.contractThresholds;
    const contractThresholds: Record<string, number> = {};
    if (rawMap && typeof rawMap === 'object') {
      for (const [k, v] of Object.entries(rawMap)) {
        const sym = String(k).trim().toUpperCase();
        const num = Number(v);
        if (sym && Number.isFinite(num) && num > 0) {
          contractThresholds[sym] = num;
        }
      }
    }

    const next: BinanceMonitorConfig = {
      enabled: typeof partial.enabled === 'boolean' ? partial.enabled : current.enabled,
      autoSnapshotEnabled:
        typeof partial.autoSnapshotEnabled === 'boolean'
          ? partial.autoSnapshotEnabled
          : current.autoSnapshotEnabled,
      riskThreshold:
        partial.riskThreshold !== undefined && Number.isFinite(Number(partial.riskThreshold)) && Number(partial.riskThreshold) > 0
          ? Number(partial.riskThreshold)
          : current.riskThreshold,
      contractThresholds,
      pollIntervalSec: Math.max(2, Number(partial.pollIntervalSec ?? current.pollIntervalSec) || 5),
      cooldownSec: Math.max(10, Number(partial.cooldownSec ?? current.cooldownSec) || 180),
      snapshotIntervalMinutes: Math.max(
        1,
        Number(partial.snapshotIntervalMinutes ?? current.snapshotIntervalMinutes) || 60
      ),
      refreshIntervalMinutes: Math.max(
        0,
        partial.refreshIntervalMinutes !== undefined && Number.isFinite(Number(partial.refreshIntervalMinutes))
          ? Number(partial.refreshIntervalMinutes)
          : current.refreshIntervalMinutes
      ),
      updatedAt: new Date().toISOString(),
    };

    this.db
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run('binance_monitor_config', JSON.stringify(next), next.updatedAt);
    return next;
  }

  getGridDetailsCache(): Record<string, Record<string, unknown>> {
    const result: Record<string, Record<string, unknown>> = {};

    // 1. 先從歷史快照回填已紀錄的起始價、強平價與單號
    const recentSnaps = this.listBinanceSnapshots(30);
    for (let i = recentSnaps.length - 1; i >= 0; i--) {
      const snap = recentSnaps[i];
      for (const g of snap.grids) {
        if (!g.startPrice && !g.liquidationPrice && !g.strategyId) continue;
        const key = `${g.symbol}_${g.createdTime || g.priceRange || g.strategyId}`;
        result[key] = {
          ...(result[key] || {}),
          symbol: g.symbol,
          strategyId: g.strategyId ?? result[key]?.strategyId ?? null,
          createdTime: g.createdTime ?? result[key]?.createdTime ?? null,
          priceRange: g.priceRange ?? result[key]?.priceRange ?? '',
          startPrice: g.startPrice ?? result[key]?.startPrice ?? null,
          liquidationPrice: g.liquidationPrice ?? result[key]?.liquidationPrice ?? null,
          currentPrice: g.currentPrice ?? result[key]?.currentPrice ?? null,
          updatedAt: snap.capturedAt,
        };
      }
    }

    // 2. 合併中控 app_settings 內的 binance_grid_details
    const row = this.db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get('binance_grid_details') as
      | { value_json: string }
      | undefined;
    if (row) {
      try {
        const parsed = JSON.parse(row.value_json) as Record<string, Record<string, unknown>>;
        for (const [k, v] of Object.entries(parsed)) {
          if (!v || typeof v !== 'object') continue;
          result[k] = {
            ...(result[k] || {}),
            ...v,
            startPrice: v.startPrice ?? result[k]?.startPrice ?? null,
            liquidationPrice: v.liquidationPrice ?? result[k]?.liquidationPrice ?? null,
            strategyId: v.strategyId ?? result[k]?.strategyId ?? null,
          };
        }
      } catch {}
    }

    return result;
  }

  mergeGridDetailsCache(
    incoming: Record<string, Record<string, unknown>>
  ): Record<string, Record<string, unknown>> {
    const current = this.getGridDetailsCache();
    for (const [k, v] of Object.entries(incoming || {})) {
      if (!v || typeof v !== 'object') continue;
      if (!v.startPrice && !v.liquidationPrice && !v.strategyId) continue;
      const prev = current[k] || {};
      current[k] = {
        ...prev,
        ...v,
        startPrice: v.startPrice ?? prev.startPrice ?? null,
        liquidationPrice: v.liquidationPrice ?? prev.liquidationPrice ?? null,
        strategyId: v.strategyId ?? prev.strategyId ?? null,
        currentPrice: v.currentPrice ?? prev.currentPrice ?? null,
      };
    }

    this.db
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run('binance_grid_details', JSON.stringify(current), new Date().toISOString());
    return current;
  }

  private mapProject = (r: Record<string, unknown>): Project => ({
    id: String(r.id),
    name: String(r.name),
    description: String(r.description ?? ''),
    apiKey: String(r.api_key),
    webhookToken: String(r.webhook_token),
    pushMode: (r.push_mode as PushMode) ?? 'time-sensitive',
    createdAt: String(r.created_at),
  });

  private mapDevice = (r: Record<string, unknown>): Device => ({
    id: String(r.id),
    projectId: String(r.project_id),
    name: String(r.name),
    kind: r.kind as DeviceKind,
    apnsToken: r.apns_token ? String(r.apns_token) : null,
    iotTransport: r.iot_transport ? (String(r.iot_transport) as IoTTransport) : null,
    endpointUrl: r.endpoint_url ? String(r.endpoint_url) : null,
    mqttTopic: r.mqtt_topic ? String(r.mqtt_topic) : null,
    enabled: Number(r.enabled) === 1,
    lastSeenAt: r.last_seen_at ? String(r.last_seen_at) : null,
    createdAt: String(r.created_at),
  });

  private mapAlert = (r: Record<string, unknown>): AlertEvent => {
    let metadata: Record<string, unknown> = {};
    try {
      metadata = JSON.parse(String(r.metadata_json ?? '{}'));
    } catch {
      metadata = {};
    }
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      title: String(r.title),
      message: String(r.message),
      severity: (r.severity as AlertSeverity) ?? 'critical',
      source: String(r.source ?? 'api'),
      metadata,
      acknowledged: Number(r.acknowledged) === 1,
      acknowledgedAt: r.acknowledged_at ? String(r.acknowledged_at) : null,
      createdAt: String(r.created_at),
    };
  };
}

