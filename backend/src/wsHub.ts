import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'node:http';
import type { AlertEvent, DeviceKind } from './types.js';
import type { AlertStore } from './store.js';

interface ConnectedClient {
  ws: WebSocket;
  projectId: string;
  deviceId: string;
  kind: DeviceKind;
}

export class WsHub {
  private wss: WebSocketServer;
  private clients = new Map<string, Set<ConnectedClient>>();

  constructor(server: Server, private store: AlertStore) {
    this.wss = new WebSocketServer({ server, path: '/ws' });

    this.wss.on('connection', (ws, req) => {
      const url = new URL(req.url ?? '/ws', 'http://localhost');
      const projectId = url.searchParams.get('projectId') ?? '';
      const deviceId = url.searchParams.get('deviceId') ?? '';
      const kind = (url.searchParams.get('kind') as DeviceKind) || 'ios';

      if (!projectId || !deviceId) {
        ws.send(JSON.stringify({ type: 'error', message: 'Missing projectId or deviceId query parameter' }));
        ws.close(1008, 'Missing projectId or deviceId');
        return;
      }

      const client: ConnectedClient = { ws, projectId, deviceId, kind };
      this.registerClient(client);
      this.store.touchDevice(deviceId);

      ws.send(
        JSON.stringify({
          type: 'connected',
          projectId,
          deviceId,
          kind,
          timestamp: new Date().toISOString(),
        })
      );

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type?: string; alertId?: string };
          if (msg.type === 'ping') {
            this.store.touchDevice(deviceId);
            ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
          } else if (msg.type === 'ack' && msg.alertId) {
            const updated = this.store.acknowledgeAlert(msg.alertId);
            if (updated) {
              this.broadcastAck(updated.projectId, updated.id);
            }
          }
        } catch {
          // Ignore malformed client frames
        }
      });

      ws.on('close', () => {
        this.unregisterClient(client);
      });
    });
  }

  private registerClient(client: ConnectedClient): void {
    const key = `${client.projectId}:${client.deviceId}`;
    let set = this.clients.get(key);
    if (!set) {
      set = new Set();
      this.clients.set(key, set);
    }
    set.add(client);
  }

  private unregisterClient(client: ConnectedClient): void {
    const key = `${client.projectId}:${client.deviceId}`;
    const set = this.clients.get(key);
    if (!set) return;
    set.delete(client);
    if (set.size === 0) {
      this.clients.delete(key);
    }
  }

  isDeviceOnline(projectId: string, deviceId: string): boolean {
    const set = this.clients.get(`${projectId}:${deviceId}`);
    if (!set) return false;
    for (const c of set) {
      if (c.ws.readyState === WebSocket.OPEN) return true;
    }
    return false;
  }

  sendAlertToDevice(projectId: string, deviceId: string, alert: AlertEvent): boolean {
    const set = this.clients.get(`${projectId}:${deviceId}`);
    if (!set || set.size === 0) return false;

    const payload = JSON.stringify({
      type: 'alert',
      alert,
    });

    let delivered = false;
    for (const client of set) {
      if (client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(payload);
        delivered = true;
      }
    }
    return delivered;
  }

  broadcastAck(projectId: string, alertId: string): void {
    const payload = JSON.stringify({ type: 'alert_ack', alertId, timestamp: new Date().toISOString() });
    for (const [key, set] of this.clients.entries()) {
      if (!key.startsWith(`${projectId}:`)) continue;
      for (const client of set) {
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.send(payload);
        }
      }
    }
  }

  close(): void {
    this.wss.close();
  }
}

