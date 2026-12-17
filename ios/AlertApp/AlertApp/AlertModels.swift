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

    var createdDate: Date? {
        let f1 = ISO8601DateFormatter()
        f1.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f1.date(from: createdAt) { return d }
        let f2 = ISO8601DateFormatter()
        f2.formatOptions = [.withInternetDateTime]
        return f2.date(from: createdAt)
    }

    func formattedTimeWithRelative(now: Date = Date()) -> String {
        guard let date = createdDate else { return createdAt }
        let df = DateFormatter()
        df.locale = Locale(identifier: "zh_Hant_TW")
        df.dateFormat = "MM/dd HH:mm"
        let absStr = df.string(from: date)

        let rf = RelativeDateTimeFormatter()
        rf.locale = Locale(identifier: "zh_Hant_TW")
        rf.unitsStyle = .short
        let relStr = rf.localizedString(for: date, relativeTo: now)
        return "\(absStr) (\(relStr))"
    }
}

struct WsEnvelope: Codable {
    let type: String
    let alert: AlertPayload?
    let alertId: String?
}

