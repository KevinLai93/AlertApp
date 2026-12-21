import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';
import { AlertStore } from '../src/store.js';
import { WsHub } from '../src/wsHub.js';
import { ApnsDispatcher } from '../src/dispatchers/apns.js';
import { IoTDispatcher } from '../src/dispatchers/iot.js';
import { AlertService } from '../src/alertService.js';
import { createApp } from '../src/app.js';

async function startTestServer() {
  const store = new AlertStore(':memory:');
  const project = store.ensureDefaultProject();
  const server = http.createServer();
  const wsHub = new WsHub(server, store);
  const apns = new ApnsDispatcher({});
  const iot = new IoTDispatcher(wsHub, undefined);
  const alertService = new AlertService(store, wsHub, apns, iot);
  const app = createApp({ store, wsHub, alertService });
  server.on('request', app);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const wsBaseUrl = `ws://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    wsBaseUrl,
    project,
    close: async () => {
      iot.close();
      wsHub.close();
      store.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function connectWs(url: string): Promise<{ ws: WebSocket; messages: any[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: any[] = [];
    ws.on('message', (raw) => {
      messages.push(JSON.parse(raw.toString()));
    });
    ws.on('open', () => resolve({ ws, messages }));
    ws.on('error', reject);
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

test('Webhook triggers alert to both iOS Alert App and IoT device in the same project, and ack broadcasts', async () => {
  const ctx = await startTestServer();
  try {
    // 1. Register an iOS device and an IoT WebSocket device
    const iosReg = await fetch(`${ctx.baseUrl}/api/v1/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'ios_test_1',
        projectId: ctx.project.id,
        name: 'Test iPhone',
        kind: 'ios',
      }),
    });
    assert.equal(iosReg.status, 201);

    const iotReg = await fetch(`${ctx.baseUrl}/api/v1/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'iot_test_1',
        projectId: ctx.project.id,
        name: 'Test Buzzer',
        kind: 'iot',
        iotTransport: 'websocket',
      }),
    });
    assert.equal(iotReg.status, 201);

    // 2. Connect both via WebSocket
    const iosClient = await connectWs(`${ctx.wsBaseUrl}/ws?projectId=${ctx.project.id}&deviceId=ios_test_1&kind=ios`);
    const iotClient = await connectWs(`${ctx.wsBaseUrl}/ws?projectId=${ctx.project.id}&deviceId=iot_test_1&kind=iot`);

    // 3. Trigger via Mail-to-Webhook style payload
    const whRes = await fetch(`${ctx.baseUrl}/api/v1/webhooks/${ctx.project.webhookToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject: 'UPS Power Failure',
        text: 'Server room UPS switched to battery',
        from: 'monitor@example.com',
      }),
    });
    assert.equal(whRes.status, 202);
    const whBody = (await whRes.json()) as { alert: { id: string; title: string; source: string }; deliveries: any[] };
    assert.equal(whBody.alert.title, 'UPS Power Failure');
    assert.equal(whBody.alert.source, 'mail:monitor@example.com');
    assert.ok(whBody.deliveries.some((d) => d.deviceId === 'ios_test_1' && d.channel === 'websocket' && d.status === 'sent'));
    assert.ok(whBody.deliveries.some((d) => d.deviceId === 'iot_test_1' && d.channel === 'websocket' && d.status === 'sent'));

    await waitFor(
      () =>
        iosClient.messages.some((m) => m.type === 'alert') &&
        iotClient.messages.some((m) => m.type === 'alert')
    );

    // 4. Acknowledge the alert and verify broadcast
    const ackRes = await fetch(`${ctx.baseUrl}/api/v1/alerts/${whBody.alert.id}/ack`, { method: 'POST' });
    assert.equal(ackRes.status, 200);

    await waitFor(
      () =>
        iosClient.messages.some((m) => m.type === 'alert_ack' && m.alertId === whBody.alert.id) &&
        iotClient.messages.some((m) => m.type === 'alert_ack' && m.alertId === whBody.alert.id)
    );

    iosClient.ws.close();
    iotClient.ws.close();
  } finally {
    await ctx.close();
  }
});

test('API alert trigger enforces X-API-Key and dispatches to IoT HTTP webhook', async () => {
  const ctx = await startTestServer();

  // Spin up a local mock IoT HTTP receiver
  const receivedPayloads: any[] = [];
  const iotServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      receivedPayloads.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((resolve) => iotServer.listen(0, '127.0.0.1', resolve));
  const iotPort = (iotServer.address() as { port: number }).port;

  try {
    // Missing API key -> 401
    const unauth = await fetch(`${ctx.baseUrl}/api/v1/alerts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Test', message: 'Test' }),
    });
    assert.equal(unauth.status, 401);

    // Register IoT HTTP webhook device
    await fetch(`${ctx.baseUrl}/api/v1/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'iot_http_1',
        projectId: ctx.project.id,
        name: 'HTTP Siren',
        kind: 'iot',
        iotTransport: 'http_webhook',
        endpointUrl: `http://127.0.0.1:${iotPort}/trigger`,
      }),
    });

    // Valid API key -> 202
    const okRes = await fetch(`${ctx.baseUrl}/api/v1/alerts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': ctx.project.apiKey,
      },
      body: JSON.stringify({
        title: 'API Critical Alert',
        message: 'Database CPU 99%',
        severity: 'critical',
      }),
    });
    assert.equal(okRes.status, 202);
    assert.equal(receivedPayloads.length, 1);
    assert.equal(receivedPayloads[0].alert.title, 'API Critical Alert');
  } finally {
    await new Promise<void>((resolve) => iotServer.close(() => resolve()));
    await ctx.close();
  }
});

test('Mail config masks password and Binance heartbeat responds ok', async () => {
  const ctx = await startTestServer();
  try {
    const putRes = await fetch(`${ctx.baseUrl}/api/v1/mail/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        smtpHost: 'smtp.gmail.com',
        smtpPort: 465,
        smtpUser: 'test@gmail.com',
        smtpPass: 'secret-app-pass',
        toEmails: 'dest@gmail.com',
        binanceStaleMinutes: 30,
      }),
    });
    assert.equal(putRes.status, 200);
    const putData = (await putRes.json()) as { config: { smtpPass: string; binanceStaleMinutes: number } };
    assert.equal(putData.config.smtpPass, '******');
    assert.equal(putData.config.binanceStaleMinutes, 30);

    const hbRes = await fetch(`${ctx.baseUrl}/api/v1/binance/heartbeat`, { method: 'POST' });
    assert.equal(hbRes.status, 200);
  } finally {
    await ctx.close();
  }
});

test('Central Binance monitor config saves and returns normalized thresholds', async () => {
  const ctx = await startTestServer();
  try {
    const putRes = await fetch(`${ctx.baseUrl}/api/v1/binance/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        autoSnapshotEnabled: false,
        riskThreshold: 2.7,
        contractThresholds: { nvdauSDT: 2.9, amdusdt: 3.1 },
        pollIntervalSec: 4,
        cooldownSec: 120,
        snapshotIntervalMinutes: 15,
        refreshIntervalMinutes: 0,
      }),
    });
    assert.equal(putRes.status, 200);

    const getRes = await fetch(`${ctx.baseUrl}/api/v1/binance/config`);
    assert.equal(getRes.status, 200);
    const data = (await getRes.json()) as {
      config: {
        autoSnapshotEnabled: boolean;
        riskThreshold: number;
        contractThresholds: Record<string, number>;
        snapshotIntervalMinutes: number;
        refreshIntervalMinutes: number;
      };
    };
    assert.equal(data.config.autoSnapshotEnabled, false);
    assert.equal(data.config.riskThreshold, 2.7);
    assert.equal(data.config.contractThresholds.NVDAUSDT, 2.9);
    assert.equal(data.config.contractThresholds.AMDUSDT, 3.1);
    assert.equal(data.config.snapshotIntervalMinutes, 15);
    assert.equal(data.config.refreshIntervalMinutes, 0);
  } finally {
    await ctx.close();
  }
});

