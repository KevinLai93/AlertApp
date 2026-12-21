export type DeviceKind = 'ios' | 'iot';

export type IoTTransport = 'websocket' | 'http_webhook' | 'mqtt';

export type AlertSeverity = 'info' | 'warning' | 'critical';

export type PushMode = 'time-sensitive' | 'critical';

export interface Project {
  id: string;
  name: string;
  description: string;
  apiKey: string;
  webhookToken: string;
  pushMode: PushMode;
  createdAt: string;
}

export interface Device {
  id: string;
  projectId: string;
  name: string;
  kind: DeviceKind;
  /** For iOS: APNs device token (hex). Optional when using WebSocket-only fallback. */
  apnsToken?: string | null;
  /** For IoT: transport mechanism */
  iotTransport?: IoTTransport | null;
  /** For IoT http_webhook: target URL */
  endpointUrl?: string | null;
  /** For IoT mqtt: topic override (defaults to alerts/<projectId>/<deviceId>) */
  mqttTopic?: string | null;
  enabled: boolean;
  lastSeenAt?: string | null;
  createdAt: string;
}

export interface AlertEvent {
  id: string;
  projectId: string;
  title: string;
  message: string;
  severity: AlertSeverity;
  source: string;
  metadata: Record<string, unknown>;
  acknowledged: boolean;
  acknowledgedAt?: string | null;
  createdAt: string;
}

export interface DeliveryLog {
  id: string;
  alertId: string;
  deviceId: string;
  deviceName: string;
  deviceKind: DeviceKind;
  channel: 'websocket' | 'apns' | 'http_webhook' | 'mqtt';
  status: 'sent' | 'failed' | 'skipped';
  detail: string;
  createdAt: string;
}

export interface TriggerAlertInput {
  title: string;
  message: string;
  severity?: AlertSeverity;
  source?: string;
  metadata?: Record<string, unknown>;
  targetDeviceIds?: string[];
}

export interface BinanceGridSnapshotItem {
  id?: string;
  contract: string;
  symbol?: string;
  direction?: string | null;
  leverage?: string | null;
  createdTime?: string | null;
  marginMode?: string | null;
  strategyId?: string | null;
  priceRange?: string;
  lowPrice?: number | null;
  highPrice?: number | null;
  startPrice?: number | null;
  currentPrice?: number | null;
  liquidationPrice?: number | null;
  investedMargin?: number | null;
  totalProfit?: number | null;
  totalProfitPct?: number | null;
  fundingFee?: number | null;
  fundingFeePct?: number | null;
  matchedProfit: number;
  matchedProfitPct?: number | null;
  unmatchedProfit?: number | null;
  unmatchedProfitPct?: number | null;
  matchedCount?: number | null;
  matchedProfitText?: string;
  positionQty?: string | null;
  tpSlText?: string | null;
  runningDuration?: string | null;
  statusText?: string | null;
  positionPercent?: number | null;
  vsStartPercent?: number | null;
  riskValue?: number | null;
  riskText?: string;
  rawRowText?: string;
}

export interface BinanceSnapshot {
  id: string;
  capturedAt: string;
  totalMatchedProfit: number;
  grids: BinanceGridSnapshotItem[];
  hasScreenshot: boolean;
  screenshotFile?: string | null;
  createdAt: string;
}

export interface MailConfig {
  enabled: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  toEmails: string;
  offlineMinutes: number;
  binanceStaleMinutes: number;
  cooldownMinutes: number;
}

export interface BinanceMonitorConfig {
  enabled: boolean;
  autoSnapshotEnabled: boolean;
  riskThreshold: number;
  contractThresholds: Record<string, number>;
  pollIntervalSec: number;
  cooldownSec: number;
  snapshotIntervalMinutes: number;
  refreshIntervalMinutes: number;
  updatedAt: string;
}

