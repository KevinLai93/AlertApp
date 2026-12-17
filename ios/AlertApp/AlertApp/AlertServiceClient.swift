import Foundation
import UIKit

@MainActor
final class AlertServiceClient: ObservableObject {
    static let shared = AlertServiceClient()

    @Published var serverBaseURL: String {
        didSet { UserDefaults.standard.set(serverBaseURL, forKey: "serverBaseURL") }
    }
    @Published var projectId: String {
        didSet { UserDefaults.standard.set(projectId, forKey: "projectId") }
    }
    @Published var deviceName: String {
        didSet { UserDefaults.standard.set(deviceName, forKey: "deviceName") }
    }
    @Published var forceMuteAlerts: Bool {
        didSet {
            UserDefaults.standard.set(forceMuteAlerts, forKey: "forceMuteAlerts")
            if forceMuteAlerts {
                AlertAudioManager.shared.stopAlarm()
            }
        }
    }

    @Published private(set) var isConnected = false
    @Published private(set) var lastError: String?
    @Published private(set) var alerts: [AlertPayload] = []
    @Published var activeAlert: AlertPayload?

    let deviceId: String
    private var webSocketTask: URLSessionWebSocketTask?
    private var reconnectTask: Task<Void, Never>?
    private var pingTask: Task<Void, Never>?
    private lazy var wsSession: URLSession = {
        let cfg = URLSessionConfiguration.default
        cfg.waitsForConnectivity = true
        cfg.timeoutIntervalForResource = 0
        return URLSession(configuration: cfg)
    }()

    private init() {
        self.serverBaseURL = UserDefaults.standard.string(forKey: "serverBaseURL") ?? "https://alert.euf-api.com"
        self.projectId = UserDefaults.standard.string(forKey: "projectId") ?? "default-project"
        self.deviceName = UserDefaults.standard.string(forKey: "deviceName") ?? UIDevice.current.name
        self.forceMuteAlerts = UserDefaults.standard.bool(forKey: "forceMuteAlerts")

        if let savedId = UserDefaults.standard.string(forKey: "alertDeviceId") {
            self.deviceId = savedId
        } else {
            let newId = "ios_\(UUID().uuidString.prefix(8).lowercased())"
            UserDefaults.standard.set(newId, forKey: "alertDeviceId")
            self.deviceId = newId
        }
    }

    func connectAndRegister(apnsToken: String? = nil) async {
        await registerDevice(apnsToken: apnsToken)
        await fetchAlerts()
        connectWebSocket()
    }

    func registerDevice(apnsToken: String? = nil) async {
        guard let url = URL(string: "\(serverBaseURL)/api/v1/devices") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")

        var body: [String: Any] = [
            "id": deviceId,
            "projectId": projectId,
            "name": deviceName,
            "kind": "ios",
        ]
        if let apnsToken {
            body["apnsToken"] = apnsToken
        }
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        do {
            let (_, response) = try await URLSession.shared.data(for: req)
            if let http = response as? HTTPURLResponse, http.statusCode >= 400 {
                self.lastError = "註冊裝置失敗 (HTTP \(http.statusCode))"
            } else {
                self.lastError = nil
            }
        } catch {
            self.lastError = "無法連線後端: \(error.localizedDescription)"
        }
    }

    func fetchAlerts() async {
        guard let url = URL(string: "\(serverBaseURL)/api/v1/alerts?projectId=\(projectId)&limit=30") else { return }
        guard let (data, _) = try? await URLSession.shared.data(from: url) else { return }
        struct Response: Codable { let alerts: [AlertPayload] }
        if let decoded = try? JSONDecoder().decode(Response.self, from: data) {
            self.alerts = decoded.alerts
        }
    }

    func acknowledgeAlert(alertId: String) async {
        AlertAudioManager.shared.stopAlarm()
        if activeAlert?.id == alertId {
            activeAlert = nil
        }
        guard let url = URL(string: "\(serverBaseURL)/api/v1/alerts/\(alertId)/ack") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        _ = try? await URLSession.shared.data(for: req)
        await fetchAlerts()
    }

    func connectWebSocket() {
        webSocketTask?.cancel(with: .goingAway, reason: nil)
        reconnectTask?.cancel()
        pingTask?.cancel()

        let wsURLString = serverBaseURL
            .replacingOccurrences(of: "https://", with: "wss://")
            .replacingOccurrences(of: "http://", with: "ws://")
        guard let url = URL(string: "\(wsURLString)/ws?projectId=\(projectId)&deviceId=\(deviceId)&kind=ios") else {
            return
        }

        let task = wsSession.webSocketTask(with: url)
        self.webSocketTask = task
        self.isConnected = false
        task.resume()

        listen(task: task)
        startHeartbeat(task: task)
    }

    private func startHeartbeat(task: URLSessionWebSocketTask) {
        pingTask?.cancel()
        pingTask = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 15_000_000_000)
                guard !Task.isCancelled, self.webSocketTask === task else { break }
                try? await task.send(.string("{\"type\":\"ping\"}"))
            }
        }
    }

    private func listen(task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            Task { @MainActor in
                // 忽略已被新連線取代的舊 WebSocket task 回呼，避免舊 task cancel 時觸發無限重連迴圈
                guard let self, self.webSocketTask === task else { return }
                switch result {
                case .success(let message):
                    self.isConnected = true
                    self.lastError = nil
                    if case .string(let text) = message,
                       let data = text.data(using: .utf8),
                       let envelope = try? JSONDecoder().decode(WsEnvelope.self, from: data) {
                        if envelope.type == "connected" {
                            self.isConnected = true
                        } else if envelope.type == "alert", let alert = envelope.alert {
                            self.handleIncomingAlert(alert)
                        } else if envelope.type == "alert_ack", let ackId = envelope.alertId {
                            if self.activeAlert?.id == ackId {
                                self.activeAlert = nil
                                AlertAudioManager.shared.stopAlarm()
                            }
                            await self.fetchAlerts()
                        }
                    }
                    self.listen(task: task)

                case .failure(let error):
                    self.isConnected = false
                    self.lastError = "WebSocket 斷線: \(error.localizedDescription)"
                    self.scheduleReconnect()
                }
            }
        }
    }

    private func scheduleReconnect() {
        reconnectTask?.cancel()
        reconnectTask = Task {
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            if !Task.isCancelled {
                connectWebSocket()
            }
        }
    }

    private func handleIncomingAlert(_ alert: AlertPayload) {
        alerts.insert(alert, at: 0)
        guard !forceMuteAlerts else { return }
        activeAlert = alert
        AlertAudioManager.shared.startAlarm()
        NotificationManager.shared.postLocalTimeSensitiveNotification(alert: alert)
    }
}

