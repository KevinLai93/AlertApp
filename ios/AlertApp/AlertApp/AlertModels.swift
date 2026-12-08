import Foundation

enum AlertSeverity: String, Codable {
    case info
    case warning
    case critical
}

struct AlertPayload: Identifiable, Codable, Equatable {
    let id: String
    let projectId: String
    let title: String
    let message: String
    let severity: AlertSeverity
    let source: String
    var acknowledged: Bool
    let createdAt: String
}

struct WsEnvelope: Codable {
    let type: String
    let alert: AlertPayload?
    let alertId: String?
}

