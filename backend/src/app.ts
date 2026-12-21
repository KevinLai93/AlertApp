import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AlertStore } from './store.js';
import type { AnalyticsDb } from './analyticsDb.js';
import type { MailerService } from './mailer.js';
import type { WatchdogService } from './watchdog.js';
import type { WsHub } from './wsHub.js';
import type { AlertService } from './alertService.js';
import type { AlertSeverity, DeviceKind, IoTTransport, PushMode } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function extractWebhookPayload(body: Record<string, unknown>): {
  title: string;
  message: string;
  severity: AlertSeverity;
  source: string;
  metadata: Record<string, unknown>;
} {
  // Support standard alert format, Mail-to-Webhook format (subject/text/from), or generic payloads
  const title =
    (typeof body.title === 'string' && body.title) ||
    (typeof body.subject === 'string' && body.subject) ||
    (typeof body.event === 'string' && body.event) ||
    'Webhook Alert';

  const message =
    (typeof body.message === 'string' && body.message) ||
    (typeof body.body === 'string' && body.body) ||
    (typeof body.text === 'string' && body.text) ||
    (typeof body.description === 'string' && body.description) ||
    JSON.stringify(body);

  const rawSeverity = typeof body.severity === 'string' ? body.severity.toLowerCase() : 'critical';
  const severity: AlertSeverity =
    rawSeverity === 'info' || rawSeverity === 'warning' || rawSeverity === 'critical'
      ? rawSeverity
      : 'critical';

  const source =
    (typeof body.source === 'string' && body.source) ||
    (typeof body.from === 'string' && `mail:${body.from}`) ||
    'webhook';

  const metadata =
    body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
      ? (body.metadata as Record<string, unknown>)
      : body;

  return { title, message, severity, source, metadata };
}

export function createApp(deps: {
  store: AlertStore;
  wsHub: WsHub;
  alertService: AlertService;
  analyticsDb?: AnalyticsDb;
  mailer?: MailerService;
  watchdog?: WatchdogService;
}) {
  const { store, wsHub, alertService, analyticsDb, mailer, watchdog } = deps;
  const app = express();

  app.use(express.json({ limit: '15mb' }));
  app.use(express.static(path.resolve(__dirname, '../public')));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  // --- Projects ---
  app.get('/api/v1/projects', (_req, res) => {
    res.json({ projects: store.listProjects() });
  });

  app.post('/api/v1/projects', (req, res) => {
    const { name, description, pushMode } = req.body ?? {};
    if (!name || typeof name !== 'string') {
      res.status(400).json({ error: 'Project name is required' });
      return;
    }
    const mode: PushMode = pushMode === 'critical' ? 'critical' : 'time-sensitive';
    const project = store.createProject({ name, description, pushMode: mode });
    res.status(201).json({ project });
  });

  app.patch('/api/v1/projects/:projectId', (req, res) => {
    const { pushMode } = req.body ?? {};
    if (pushMode !== 'time-sensitive' && pushMode !== 'critical') {
      res.status(400).json({ error: 'pushMode must be time-sensitive or critical' });
      return;
    }
    const updated = store.updateProjectPushMode(req.params.projectId, pushMode);
    if (!updated) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    res.json({ project: updated });
  });

  // --- Devices (iOS & IoT) ---
  app.get('/api/v1/devices', (req, res) => {
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    const devices = store.listDevices(projectId).map((d) => ({
      ...d,
      online: wsHub.isDeviceOnline(d.projectId, d.id),
    }));
    res.json({ devices });
  });

  app.post('/api/v1/devices', (req, res) => {
    const { id, projectId, name, kind, apnsToken, iotTransport, endpointUrl, mqttTopic, enabled } = req.body ?? {};
    if (!projectId || !name || (kind !== 'ios' && kind !== 'iot')) {
      res.status(400).json({ error: 'projectId, name, and kind (ios|iot) are required' });
      return;
    }
    const project = store.getProjectById(projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }

    const device = store.upsertDevice({
      id,
      projectId,
      name,
      kind: kind as DeviceKind,
      apnsToken,
      iotTransport: iotTransport as IoTTransport | undefined,
      endpointUrl,
      mqttTopic,
      enabled,
    });
    res.status(201).json({
      device: {
        ...device,
        online: wsHub.isDeviceOnline(device.projectId, device.id),
      },
    });
  });

  app.delete('/api/v1/devices/:deviceId', (req, res) => {
    const deleted = store.deleteDevice(req.params.deviceId);
    if (!deleted) {
      res.status(404).json({ error: 'Device not found' });
      return;
    }
    res.json({ deleted: true });
  });

  // --- Webhook Trigger (Mail -> Webhook / Monitoring -> Webhook) ---
  app.post('/api/v1/webhooks/:webhookToken', async (req, res) => {
    const project = store.getProjectByWebhookToken(req.params.webhookToken);
    if (!project) {
      res.status(404).json({ error: 'Invalid webhook token' });
      return;
    }
    const payload = extractWebhookPayload((req.body ?? {}) as Record<string, unknown>);
    const result = await alertService.triggerAlert(project, payload);
    res.status(202).json(result);
  });

  // --- Authenticated API Trigger ---
  app.post('/api/v1/alerts', async (req, res) => {
    const authHeader = req.header('authorization');
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const apiKey = req.header('x-api-key') || bearerToken;

    let project = apiKey ? store.getProjectByApiKey(apiKey) : null;
    if (!project && typeof req.body?.projectId === 'string' && !apiKey) {
      // Allow unauthenticated trigger ONLY if explicitly opted in via ALLOW_UNAUTH_LOCAL=true (off by default)
      if (process.env.ALLOW_UNAUTH_LOCAL === 'true') {
        project = store.getProjectById(req.body.projectId);
      }
    }

    if (!project) {
      res.status(401).json({ error: 'Invalid or missing X-API-Key / Bearer token' });
      return;
    }

    const { title, message, severity, source, metadata, targetDeviceIds } = req.body ?? {};
    if (!title || !message) {
      res.status(400).json({ error: 'title and message are required' });
      return;
    }

    const result = await alertService.triggerAlert(project, {
      title: String(title),
      message: String(message),
      severity: severity ?? 'critical',
      source: source ?? 'api',
      metadata: metadata ?? {},
      targetDeviceIds: Array.isArray(targetDeviceIds) ? targetDeviceIds : undefined,
    });
    res.status(202).json(result);
  });

  // --- Alert History & Ack ---
  app.get('/api/v1/alerts', (req, res) => {
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId : undefined;
    const limit = Math.min(Number(req.query.limit ?? 50) || 50, 200);
    const alerts = store.listAlerts(projectId, limit).map((a) => ({
      ...a,
      deliveries: store.listDeliveryLogs(a.id),
    }));
    res.json({ alerts });
  });

  app.get('/api/v1/alerts/:alertId', (req, res) => {
    const alert = store.getAlertById(req.params.alertId);
    if (!alert) {
      res.status(404).json({ error: 'Alert not found' });
      return;
    }
    res.json({
      alert,
      deliveries: store.listDeliveryLogs(alert.id),
    });
  });

  app.post('/api/v1/alerts/:alertId/ack', (req, res) => {
    const updated = store.acknowledgeAlert(req.params.alertId);
    if (!updated) {
      res.status(404).json({ error: 'Alert not found' });
      return;
    }
    wsHub.broadcastAck(updated.projectId, updated.id);
    res.json({ alert: updated });
  });

  // --- Binance Hourly Grid Profit Snapshots ---
  app.post('/api/v1/binance/snapshots', async (req, res) => {
    const { capturedAt, grids, screenshotBase64, source } = req.body ?? {};
    if (!Array.isArray(grids)) {
      res.status(400).json({ error: 'grids array is required' });
      return;
    }
    const snapshot = store.saveBinanceSnapshot({
      capturedAt: typeof capturedAt === 'string' ? capturedAt : undefined,
      grids,
      screenshotBase64: typeof screenshotBase64 === 'string' ? screenshotBase64 : undefined,
    });
    watchdog?.markBinanceAlive(snapshot.capturedAt);
    if (analyticsDb?.isConfigured()) {
      try {
        await analyticsDb.recordBatch({
          batchId: snapshot.id,
          capturedAt: snapshot.capturedAt,
          source: typeof source === 'string' ? source : 'hourly',
          grids,
        });
      } catch (err) {
        console.warn('[AnalyticsDb] recordBatch failed:', err instanceof Error ? err.message : err);
      }
    }
    res.status(201).json({ snapshot });
  });

  app.get('/api/v1/binance/analytics/status', async (_req, res) => {
    if (!analyticsDb) {
      res.json({ connected: false, batchCount: 0, observationCount: 0 });
      return;
    }
    res.json(await analyticsDb.getStatus());
  });

  app.get('/api/v1/binance/analytics/observations', async (req, res) => {
    if (!analyticsDb) {
      res.json({ observations: [] });
      return;
    }
    const symbol = typeof req.query.symbol === 'string' && req.query.symbol.trim() ? req.query.symbol.trim() : undefined;
    const strategyId =
      typeof req.query.strategyId === 'string' && req.query.strategyId.trim() ? req.query.strategyId.trim() : undefined;
    const from = typeof req.query.from === 'string' && req.query.from.trim() ? req.query.from.trim() : undefined;
    const to = typeof req.query.to === 'string' && req.query.to.trim() ? req.query.to.trim() : undefined;
    const limit = Math.min(Number(req.query.limit ?? 200) || 200, 2000);
    res.json({
      observations: await analyticsDb.listObservations({ symbol, strategyId, from, to, limit }),
    });
  });

  app.get('/api/v1/binance/analytics/batches', async (req, res) => {
    if (!analyticsDb) {
      res.json({ batches: [] });
      return;
    }
    const limit = Math.min(Number(req.query.limit ?? 100) || 100, 500);
    res.json({ batches: await analyticsDb.listBatches(limit) });
  });

  app.get('/api/v1/binance/snapshots', (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 48) || 48, 200);
    const snapshots = store.listBinanceSnapshots(limit).map((s) => ({
      ...s,
      screenshotUrl: s.hasScreenshot ? `/api/v1/binance/snapshots/${s.id}/image` : null,
    }));
    res.json({ snapshots });
  });

  app.get('/api/v1/binance/snapshots/:snapshotId/image', (req, res) => {
    const snap = store.getBinanceSnapshotById(req.params.snapshotId);
    if (!snap || !snap.screenshotFile) {
      res.status(404).json({ error: 'Screenshot not found' });
      return;
    }
    res.sendFile(path.join(store.snapshotsDir, snap.screenshotFile));
  });

  app.post('/api/v1/binance/heartbeat', (_req, res) => {
    watchdog?.markBinanceAlive();
    res.json({ ok: true, timestamp: new Date().toISOString() });
  });

  // --- Central Binance Monitor Config ---
  app.get('/api/v1/binance/config', (_req, res) => {
    res.json({
      config: store.getBinanceMonitorConfig(),
      status: watchdog?.getStatus() ?? null,
    });
  });

  app.put('/api/v1/binance/config', (req, res) => {
    const body = req.body ?? {};
    const saved = store.saveBinanceMonitorConfig({
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      autoSnapshotEnabled:
        typeof body.autoSnapshotEnabled === 'boolean' ? body.autoSnapshotEnabled : undefined,
      riskThreshold: body.riskThreshold !== undefined ? Number(body.riskThreshold) : undefined,
      contractThresholds:
        body.contractThresholds && typeof body.contractThresholds === 'object'
          ? body.contractThresholds
          : undefined,
      pollIntervalSec: body.pollIntervalSec !== undefined ? Number(body.pollIntervalSec) : undefined,
      cooldownSec: body.cooldownSec !== undefined ? Number(body.cooldownSec) : undefined,
      snapshotIntervalMinutes:
        body.snapshotIntervalMinutes !== undefined ? Number(body.snapshotIntervalMinutes) : undefined,
      refreshIntervalMinutes:
        body.refreshIntervalMinutes !== undefined ? Number(body.refreshIntervalMinutes) : undefined,
    });
    res.json({ config: saved });
  });

  app.get('/api/v1/binance/grid-details', (_req, res) => {
    res.json({ details: store.getGridDetailsCache() });
  });

  app.put('/api/v1/binance/grid-details', (req, res) => {
    const details = req.body?.details;
    if (!details || typeof details !== 'object') {
      res.status(400).json({ error: 'details object is required' });
      return;
    }
    const merged = store.mergeGridDetailsCache(details as Record<string, Record<string, unknown>>);
    res.json({ details: merged });
  });

  // --- Mail & Watchdog Settings ---
  app.get('/api/v1/mail/config', (_req, res) => {
    const cfg = store.getMailConfig();
    res.json({
      config: {
        ...cfg,
        smtpPass: cfg.smtpPass ? '******' : '',
      },
      status: watchdog?.getStatus() ?? null,
    });
  });

  app.put('/api/v1/mail/config', (req, res) => {
    const body = req.body ?? {};
    const saved = store.saveMailConfig({
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      smtpHost: typeof body.smtpHost === 'string' ? body.smtpHost.trim() : undefined,
      smtpPort: body.smtpPort !== undefined ? Number(body.smtpPort) : undefined,
      smtpUser: typeof body.smtpUser === 'string' ? body.smtpUser.trim() : undefined,
      smtpPass: typeof body.smtpPass === 'string' ? body.smtpPass : undefined,
      toEmails: typeof body.toEmails === 'string' ? body.toEmails.trim() : undefined,
      offlineMinutes: body.offlineMinutes !== undefined ? Number(body.offlineMinutes) : undefined,
      binanceStaleMinutes: body.binanceStaleMinutes !== undefined ? Number(body.binanceStaleMinutes) : undefined,
      cooldownMinutes: body.cooldownMinutes !== undefined ? Number(body.cooldownMinutes) : undefined,
    });
    res.json({
      config: {
        ...saved,
        smtpPass: saved.smtpPass ? '******' : '',
      },
    });
  });

  app.post('/api/v1/mail/test', async (_req, res) => {
    if (!mailer) {
      res.status(500).json({ ok: false, detail: 'Mailer not initialized' });
      return;
    }
    const result = await mailer.sendEmail(
      '✅ [AlertApp] 測試寄信通知',
      `這是一封來自 AlertApp 管理平台的測試信。\n\n當手機離線或幣安監控超過設定時間未收到資料時，系統會自動寄信通知你。\n時間：${new Date().toLocaleString()}`
    );
    res.status(result.ok ? 200 : 400).json(result);
  });

  return app;
}

