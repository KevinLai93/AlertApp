import Foundation
import UserNotifications
import UIKit

@MainActor
final class NotificationManager: NSObject, ObservableObject, UNUserNotificationCenterDelegate {
    static let shared = NotificationManager()

    @Published var authorizationGranted = false
    @Published var apnsDeviceToken: String?

    /// 過渡方案預設為 false；未來取得 Apple Critical Alerts Entitlement 後改為 true 即可
    var enableCriticalAlerts = false

    private override init() {
        super.init()
    }

    func setup() {
        let center = UNUserNotificationCenter.current()
        center.delegate = self

        let ackAction = UNNotificationAction(
            identifier: "ACK_ACTION",
            title: "確認解除警報",
            options: [.foreground]
        )
        let category = UNNotificationCategory(
            identifier: "ALERT_CATEGORY",
            actions: [ackAction],
            intentIdentifiers: [],
            options: [.customDismissAction]
        )
        center.setNotificationCategories([category])
    }

    func requestAuthorization() async {
        let center = UNUserNotificationCenter.current()
        var options: UNAuthorizationOptions = [.alert, .sound, .badge]
        if enableCriticalAlerts {
            options.insert(.criticalAlert)
        }
        do {
            let granted = try await center.requestAuthorization(options: options)
            authorizationGranted = granted
            if granted {
                UIApplication.shared.registerForRemoteNotifications()
            }
        } catch {
            print("[NotificationManager] Auth error: \(error)")
        }
    }

    /// 收到本地/遠端推播時（前景）立即啟動強制警報音
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                AlertAudioManager.shared.startAlarm()
            }
            completionHandler([.banner, .list, .sound])
        }
    }

    /// 使用者點擊通知或鎖定畫面的「確認解除警報」
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let userInfo = response.notification.request.content.userInfo
        let alertId = userInfo["alertId"] as? String
        let actionId = response.actionIdentifier

        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                AlertAudioManager.shared.stopAlarm()
                if actionId == "ACK_ACTION", let alertId {
                    Task {
                        await AlertServiceClient.shared.acknowledgeAlert(alertId: alertId)
                    }
                }
            }
            completionHandler()
        }
    }

    /// 發送本地 Time-Sensitive 通知（當透過 WebSocket 在背景收到或測試時使用）
    func postLocalTimeSensitiveNotification(alert: AlertPayload) {
        let content = UNMutableNotificationContent()
        content.title = "[\(alert.severity.rawValue.uppercased())] \(alert.title)"
        content.body = alert.message
        content.categoryIdentifier = "ALERT_CATEGORY"
        content.userInfo = ["alertId": alert.id, "projectId": alert.projectId]

        if enableCriticalAlerts {
            content.interruptionLevel = .critical
            content.sound = UNNotificationSound.defaultCriticalSound(withAudioVolume: 1.0)
        } else {
            // 過渡/備援方案：Time-Sensitive 可突破專注模式/勿擾模式，免特殊 Apple 權限
            content.interruptionLevel = .timeSensitive
            content.sound = .default
        }

        let request = UNNotificationRequest(identifier: alert.id, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request)
    }
}

