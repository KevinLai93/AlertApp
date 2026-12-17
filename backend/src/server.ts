import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AlertStore } from './store.js';
import { AnalyticsDb } from './analyticsDb.js';
import { MailerService } from './mailer.js';
import { WatchdogService } from './watchdog.js';
import { WsHub } from './wsHub.js';
import { ApnsDispatcher } from './dispatchers/apns.js';
import { IoTDispatcher } from './dispatchers/iot.js';
import { AlertService } from './alertService.js';
import { createApp } from './app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../.env');
if (fs.existsSync(rootEnvPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(rootEnvPath);
}

const PORT = Number(process.env.PORT ?? 3000);
const DB_PATH = process.env.ALERT_DB_PATH ?? path.resolve(__dirname, '../data/alerts.db');

const store = new AlertStore(DB_PATH);
const defaultProject = store.ensureDefaultProject();
const analyticsDb = new AnalyticsDb();
analyticsDb.init().catch((err) => {
  console.warn('[AnalyticsDb] init warning:', err instanceof Error ? err.message : err);
});

const server = http.createServer();
const wsHub = new WsHub(server, store);
const mailer = new MailerService(store);
const watchdog = new WatchdogService(store, wsHub, mailer);
watchdog.start(60_000);
const apns = new ApnsDispatcher();
const iot = new IoTDispatcher(wsHub);
const alertService = new AlertService(store, wsHub, apns, iot);
const app = createApp({ store, wsHub, alertService, analyticsDb, mailer, watchdog });

server.on('request', app);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n🚨 Alert Platform running at http://localhost:${PORT}`);
  console.log(`   Default Project ID : ${defaultProject.id}`);
  console.log(`   API Key            : ${defaultProject.apiKey}`);
  console.log(`   Webhook URL        : http://localhost:${PORT}/api/v1/webhooks/${defaultProject.webhookToken}`);
  console.log(`   APNs Push Mode     : ${defaultProject.pushMode} (APNs configured: ${apns.isConfigured()})\n`);
});

process.on('SIGINT', () => {
  watchdog.stop();
  iot.close();
  wsHub.close();
  store.close();
  analyticsDb.close().catch(() => {});
  server.close(() => process.exit(0));
});

