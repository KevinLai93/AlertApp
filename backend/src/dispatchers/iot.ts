import mqtt, { type MqttClient } from 'mqtt';
import type { AlertEvent, Device } from '../types.js';
import type { WsHub } from '../wsHub.js';

export interface IoTDispatchResult {
  channel: 'websocket' | 'http_webhook' | 'mqtt';
  status: 'sent' | 'failed' | 'skipped';
  detail: string;
}

export class IoTDispatcher {
  private mqttClient: MqttClient | null = null;
  private mqttBrokerUrl: string | undefined;

  constructor(private wsHub: WsHub, mqttBrokerUrl = process.env.MQTT_BROKER_URL) {
    this.mqttBrokerUrl = mqttBrokerUrl;
    if (this.mqttBrokerUrl) {
      this.mqttClient = mqtt.connect(this.mqttBrokerUrl, {
        reconnectPeriod: 5000,
      });
      this.mqttClient.on('error', (err) => {
        console.warn('[MQTT] client warning:', err.message);
      });
    }
  }

  async dispatch(device: Device, alert: AlertEvent): Promise<IoTDispatchResult> {
    const transport = device.iotTransport ?? 'websocket';

    if (transport === 'websocket') {
      const sent = this.wsHub.sendAlertToDevice(device.projectId, device.id, alert);
      return sent
        ? { channel: 'websocket', status: 'sent', detail: 'Delivered via active WebSocket connection' }
        : { channel: 'websocket', status: 'failed', detail: 'IoT device is offline (no active WebSocket)' };
    }

    if (transport === 'http_webhook') {
      if (!device.endpointUrl) {
        return { channel: 'http_webhook', status: 'skipped', detail: 'Missing endpointUrl on IoT device' };
      }
      try {
        const res = await fetch(device.endpointUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'alert.triggered',
            alert,
            deviceId: device.id,
          }),
          signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) {
          return {
            channel: 'http_webhook',
            status: 'failed',
            detail: `HTTP ${res.status} from ${device.endpointUrl}`,
          };
        }
        return { channel: 'http_webhook', status: 'sent', detail: `HTTP ${res.status} delivered` };
      } catch (err) {
        return {
          channel: 'http_webhook',
          status: 'failed',
          detail: err instanceof Error ? err.message : 'HTTP webhook request failed',
        };
      }
    }

    if (transport === 'mqtt') {
      if (!this.mqttClient) {
        return {
          channel: 'mqtt',
          status: 'skipped',
          detail: 'MQTT_BROKER_URL is not configured on backend',
        };
      }
      const topic = device.mqttTopic || `alerts/${device.projectId}/${device.id}`;
      try {
        await this.mqttClient.publishAsync(
          topic,
          JSON.stringify({
            event: 'alert.triggered',
            alert,
            deviceId: device.id,
          }),
          { qos: 1 }
        );
        return { channel: 'mqtt', status: 'sent', detail: `Published to MQTT topic ${topic}` };
      } catch (err) {
        return {
          channel: 'mqtt',
          status: 'failed',
          detail: err instanceof Error ? err.message : 'MQTT publish failed',
        };
      }
    }

    return { channel: 'websocket', status: 'skipped', detail: `Unsupported transport: ${transport}` };
  }

  close(): void {
    this.mqttClient?.end(true);
  }
}

