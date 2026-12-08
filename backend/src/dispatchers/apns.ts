import crypto from 'node:crypto';
import fs from 'node:fs';
import http2 from 'node:http2';
import type { AlertEvent, PushMode } from '../types.js';

export interface ApnsConfig {
  teamId?: string;
  keyId?: string;
  bundleId?: string;
  privateKeyPath?: string;
  privateKeyPem?: string;
  production?: boolean;
}

export interface ApnsSendResult {
  status: 'sent' | 'failed' | 'skipped';
  detail: string;
}

export class ApnsDispatcher {
  private config: ApnsConfig;
  private cachedPem: string | null = null;

  constructor(config?: ApnsConfig) {
    this.config = config ?? {
      teamId: process.env.APNS_TEAM_ID,
      keyId: process.env.APNS_KEY_ID,
      bundleId: process.env.APNS_BUNDLE_ID,
      privateKeyPath: process.env.APNS_PRIVATE_KEY_PATH,
      privateKeyPem: process.env.APNS_PRIVATE_KEY_PEM,
      production: process.env.APNS_PRODUCTION === 'true',
    };
  }

  isConfigured(): boolean {
    return Boolean(
      this.config.teamId &&
        this.config.keyId &&
        this.config.bundleId &&
        (this.config.privateKeyPem || (this.config.privateKeyPath && fs.existsSync(this.config.privateKeyPath)))
    );
  }

  private getPrivateKeyPem(): string {
    if (this.cachedPem) return this.cachedPem;
    if (this.config.privateKeyPem) {
      this.cachedPem = this.config.privateKeyPem.replace(/\\n/g, '\n');
      return this.cachedPem;
    }
    if (this.config.privateKeyPath) {
      this.cachedPem = fs.readFileSync(this.config.privateKeyPath, 'utf8');
      return this.cachedPem;
    }
    throw new Error('APNs private key not configured');
  }

  private createJwt(): string {
    const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: this.config.keyId })).toString('base64url');
    const claims = Buffer.from(
      JSON.stringify({ iss: this.config.teamId, iat: Math.floor(Date.now() / 1000) })
    ).toString('base64url');
    const unsigned = `${header}.${claims}`;
    const signature = crypto
      .sign('sha256', Buffer.from(unsigned), {
        key: this.getPrivateKeyPem(),
        dsaEncoding: 'ieee-p1363',
      })
      .toString('base64url');
    return `${unsigned}.${signature}`;
  }

  buildPayload(alert: AlertEvent, pushMode: PushMode): Record<string, unknown> {
    const isCritical = pushMode === 'critical';
    return {
      aps: {
        alert: {
          title: `[${alert.severity.toUpperCase()}] ${alert.title}`,
          body: alert.message,
        },
        'interruption-level': isCritical ? 'critical' : 'time-sensitive',
        'relevance-score': 1.0,
        'content-available': 1,
        'mutable-content': 1,
        category: 'ALERT_CATEGORY',
        sound: isCritical
          ? {
              critical: 1,
              name: 'alarm.caf',
              volume: 1.0,
            }
          : 'alarm.caf',
      },
      alertId: alert.id,
      projectId: alert.projectId,
      severity: alert.severity,
      source: alert.source,
    };
  }

  async send(deviceToken: string, alert: AlertEvent, pushMode: PushMode): Promise<ApnsSendResult> {
    if (!this.isConfigured()) {
      return {
        status: 'skipped',
        detail: `APNs not configured (mode=${pushMode}); relying on WebSocket fallback.`,
      };
    }

    const host = this.config.production ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com';
    const payload = JSON.stringify(this.buildPayload(alert, pushMode));
    const jwt = this.createJwt();

    return new Promise((resolve) => {
      const client = http2.connect(host);
      client.on('error', (err) => {
        resolve({ status: 'failed', detail: `APNs connection error: ${err.message}` });
      });

      const req = client.request({
        ':method': 'POST',
        ':path': `/3/device/${deviceToken}`,
        authorization: `bearer ${jwt}`,
        'apns-topic': this.config.bundleId!,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json',
      });

      let responseData = '';
      let statusCode = 0;

      req.on('response', (headers) => {
        statusCode = Number(headers[':status'] ?? 0);
      });

      req.on('data', (chunk) => {
        responseData += chunk.toString();
      });

      req.on('end', () => {
        client.close();
        if (statusCode === 200) {
          resolve({ status: 'sent', detail: `APNs ${pushMode} delivered (200)` });
        } else {
          resolve({ status: 'failed', detail: `APNs error ${statusCode}: ${responseData}` });
        }
      });

      req.write(payload);
      req.end();
    });
  }
}

