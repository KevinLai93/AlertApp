import type { AlertStore } from './store.js';
import type { WsHub } from './wsHub.js';
import type { ApnsDispatcher } from './dispatchers/apns.js';
import type { IoTDispatcher } from './dispatchers/iot.js';
import type { AlertEvent, DeliveryLog, Project, TriggerAlertInput } from './types.js';

export interface TriggerResult {
  alert: AlertEvent;
  deliveries: DeliveryLog[];
}

export class AlertService {
  constructor(
    private store: AlertStore,
    private wsHub: WsHub,
    private apns: ApnsDispatcher,
    private iot: IoTDispatcher
  ) {}

  async triggerAlert(project: Project, input: TriggerAlertInput): Promise<TriggerResult> {
    const alert = this.store.createAlert({
      projectId: project.id,
      title: input.title,
      message: input.message,
      severity: input.severity ?? 'critical',
      source: input.source ?? 'api',
      metadata: input.metadata ?? {},
    });

    let devices = this.store.listDevices(project.id).filter((d) => d.enabled);
    if (input.targetDeviceIds && input.targetDeviceIds.length > 0) {
      const targetSet = new Set(input.targetDeviceIds);
      devices = devices.filter((d) => targetSet.has(d.id));
    }

    const deliveries: DeliveryLog[] = [];

    for (const device of devices) {
      if (device.kind === 'ios') {
        const wsSent = this.wsHub.sendAlertToDevice(project.id, device.id, alert);
        deliveries.push(
          this.store.addDeliveryLog({
            alertId: alert.id,
            deviceId: device.id,
            deviceName: device.name,
            deviceKind: 'ios',
            channel: 'websocket',
            status: wsSent ? 'sent' : 'skipped',
            detail: wsSent ? 'Delivered via live WebSocket' : 'App not connected via WebSocket',
          })
        );

        if (device.apnsToken) {
          const apnsRes = await this.apns.send(device.apnsToken, alert, project.pushMode);
          deliveries.push(
            this.store.addDeliveryLog({
              alertId: alert.id,
              deviceId: device.id,
              deviceName: device.name,
              deviceKind: 'ios',
              channel: 'apns',
              status: apnsRes.status,
              detail: apnsRes.detail,
            })
          );
        } else {
          deliveries.push(
            this.store.addDeliveryLog({
              alertId: alert.id,
              deviceId: device.id,
              deviceName: device.name,
              deviceKind: 'ios',
              channel: 'apns',
              status: 'skipped',
              detail: 'No APNs device token registered (using WebSocket fallback)',
            })
          );
        }
      } else {
        const res = await this.iot.dispatch(device, alert);
        deliveries.push(
          this.store.addDeliveryLog({
            alertId: alert.id,
            deviceId: device.id,
            deviceName: device.name,
            deviceKind: 'iot',
            channel: res.channel,
            status: res.status,
            detail: res.detail,
          })
        );
      }
    }

    return { alert, deliveries };
  }
}

