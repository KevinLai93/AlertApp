import WebSocket from '../backend/node_modules/ws/index.js';

const SERVER_URL = process.env.ALERT_SERVER_URL ?? 'http://localhost:3000';
const PROJECT_ID = process.env.ALERT_PROJECT_ID ?? 'default-project';
const DEVICE_ID = process.env.IOT_DEVICE_ID ?? 'iot_buzzer_01';
const DEVICE_NAME = process.env.IOT_DEVICE_NAME ?? '機房蜂鳴器與警示燈';

async function main() {
  // 1. 向後端註冊 IoT 裝置
  const res = await fetch(`${SERVER_URL}/api/v1/devices`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: DEVICE_ID,
      projectId: PROJECT_ID,
      name: DEVICE_NAME,
      kind: 'iot',
      iotTransport: 'websocket',
    }),
  });
  if (!res.ok) {
    throw new Error(`Register failed: ${res.status} ${await res.text()}`);
  }
  console.log(`✅ IoT 裝置已註冊: ${DEVICE_NAME} (${DEVICE_ID})`);

  // 2. 建立 WebSocket 連線等待警報
  const wsUrl = SERVER_URL.replace(/^http/, 'ws') + `/ws?projectId=${PROJECT_ID}&deviceId=${DEVICE_ID}&kind=iot`;
  const ws = new WebSocket(wsUrl);

  ws.on('open', () => {
    console.log(`🔌 WebSocket 已連線至 ${wsUrl}，待命接收警報中...`);
  });

  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'alert') {
      console.log('\n🚨 [IoT 觸發硬體警報] 啟動蜂鳴器 & 閃爍紅燈!');
      console.log(`   標題: ${msg.alert.title}`);
      console.log(`   內容: ${msg.alert.message}`);
      console.log(`   來源: ${msg.alert.source}\n`);
    } else if (msg.type === 'alert_ack') {
      console.log(`🟢 [IoT 解除警報] Alert ${msg.alertId} 已被確認，關閉蜂鳴器與紅燈。\n`);
    }
  });

  setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'ping' }));
    }
  }, 15000);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

