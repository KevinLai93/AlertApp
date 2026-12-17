import SwiftUI

struct ContentView: View {
    @StateObject private var client = AlertServiceClient.shared
    @StateObject private var audio = AlertAudioManager.shared
    @StateObject private var notifications = NotificationManager.shared
    @State private var showSettings = false

    var body: some View {
        ZStack {
            NavigationStack {
                List {
                    Section("連線狀態") {
                        HStack {
                            Circle()
                                .fill(client.isConnected ? Color.green : Color.red)
                                .frame(width: 10, height: 10)
                            Text(client.isConnected ? "已連線至 Alert 後端 (WebSocket)" : "未連線，嘗試重連中...")
                            Spacer()
                            Button("重連") {
                                Task { await client.connectAndRegister(apnsToken: notifications.apnsDeviceToken) }
                            }
                            .buttonStyle(.bordered)
                        }
                        Text("裝置 ID: \(client.deviceId)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text("後端位址: \(client.serverBaseURL)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        if let err = client.lastError {
                            Text(err)
                                .font(.caption)
                                .foregroundStyle(.red)
                        }
                        Toggle("背景待命保活（鎖屏不斷線）", isOn: $audio.isBackgroundKeepAliveEnabled)
                        Text("開啟後退到背景或鎖屏時仍可維持連線並響鈴（請勿從多工滑掉 App）")
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                        if client.forceMuteAlerts {
                            Label("目前已開啟「強制不通知」，警示音效與通知已暫停", systemImage: "bell.slash.fill")
                                .font(.caption)
                                .foregroundStyle(.orange)
                        }
                    }

                    Section("強制警示測試（過渡/備援模式）") {
                        Button(role: .destructive) {
                            let testAlert = AlertPayload(
                                id: "local_test_\(Int(Date().timeIntervalSince1970))",
                                projectId: client.projectId,
                                title: "本地強制警示測試",
                                message: "此音效使用 AVAudioSession .playback，會無視 iPhone 物理靜音開關！",
                                severity: .critical,
                                source: "local-test",
                                acknowledged: false,
                                createdAt: ISO8601DateFormatter().string(from: Date())
                            )
                            client.activeAlert = testAlert
                            audio.startAlarm()
                            notifications.postLocalTimeSensitiveNotification(alert: testAlert)
                        } label: {
                            Label("立即測試強制警報聲與震動", systemImage: "bell.and.waves.left.and.right.fill")
                        }
                    }

                    Section("警示紀錄") {
                        if client.alerts.isEmpty {
                            Text("目前沒有警示紀錄")
                                .foregroundStyle(.secondary)
                        } else {
                            TimelineView(.periodic(from: .now, by: 30)) { context in
                                ForEach(client.alerts) { alert in
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack {
                                            Text(alert.formattedTimeWithRelative(now: context.date))
                                                .font(.caption)
                                                .foregroundStyle(.secondary)
                                            Spacer()
                                            Text(alert.acknowledged ? "已確認" : "未確認")
                                                .font(.caption)
                                                .padding(.horizontal, 8)
                                                .padding(.vertical, 2)
                                                .background(alert.acknowledged ? Color.green.opacity(0.2) : Color.red.opacity(0.2))
                                                .clipShape(Capsule())
                                        }
                                        Text(alert.title)
                                            .font(.headline)
                                        Text(alert.message)
                                            .font(.subheadline)
                                        Text("來源: \(alert.source)")
                                            .font(.caption2)
                                            .foregroundStyle(.secondary)
                                    }
                                    .padding(.vertical, 4)
                                }
                            }
                        }
                    }
                }
                .navigationTitle("AlertApp")
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            showSettings = true
                        } label: {
                            Image(systemName: "gearshape")
                        }
                    }
                }
                .refreshable {
                    await client.fetchAlerts()
                }
            }

            if let active = client.activeAlert {
                EmergencyAlertOverlay(alert: active) {
                    Task {
                        if active.id.hasPrefix("local_test_") {
                            audio.stopAlarm()
                            client.activeAlert = nil
                        } else {
                            await client.acknowledgeAlert(alertId: active.id)
                        }
                    }
                }
                .transition(.opacity)
                .onAppear {
                    // 若使用者在鎖屏時收到警報，打開 App 查看畫面時先停止響鈴並復原音量（或保留畫面待確認）
                }
            }
        }
        .sheet(isPresented: $showSettings) {
            SettingsSheet(client: client, audio: audio)
        }
        .task {
            NotificationManager.shared.setup()
            await NotificationManager.shared.requestAuthorization()
            AlertAudioManager.shared.syncBackgroundKeepAlive()
            await client.connectAndRegister(apnsToken: notifications.apnsDeviceToken)
        }
    }
}

struct EmergencyAlertOverlay: View {
    let alert: AlertPayload
    let onAcknowledge: () -> Void
    @State private var pulse = false

    var body: some View {
        ZStack {
            Color.red.opacity(pulse ? 0.95 : 0.78)
                .ignoresSafeArea()
                .animation(.easeInOut(duration: 0.5).repeatForever(autoreverses: true), value: pulse)

            VStack(spacing: 24) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 72))
                    .foregroundStyle(.white)

                Text(alert.title)
                    .font(.largeTitle.bold())
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)

                Text(alert.message)
                    .font(.title3)
                    .foregroundStyle(.white.opacity(0.95))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal)

                Text("來源: \(alert.source)")
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.8))

                Button(action: onAcknowledge) {
                    Text("確認並解除警報")
                        .font(.title3.bold())
                        .foregroundStyle(.red)
                        .frame(maxWidth: .infinity)
                        .padding()
                        .background(Color.white)
                        .clipShape(RoundedRectangle(cornerRadius: 16))
                }
                .padding(.horizontal, 32)
                .padding(.top, 16)
            }
            .padding()
        }
        .onAppear { pulse = true }
    }
}

struct SettingsSheet: View {
    @ObservedObject var client: AlertServiceClient
    @ObservedObject var audio: AlertAudioManager
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section("後端伺服器") {
                    TextField("Server URL (例如 http://192.168.1.10:3000)", text: $client.serverBaseURL)
                        .keyboardType(.URL)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                    TextField("Project ID", text: $client.projectId)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                    TextField("裝置名稱", text: $client.deviceName)
                }
                Section("通知設定") {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("警示音量")
                            Spacer()
                            Text("\(Int(audio.alarmVolume * 100))%")
                                .foregroundStyle(.secondary)
                        }
                        Slider(value: $audio.alarmVolume, in: 0.1...1.0, step: 0.05)
                    }
                    Toggle("強制不通知", isOn: $client.forceMuteAlerts)
                    Text("開啟後收到警報只會記錄在歷史清單，不會發聲、震動或跳出通知")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("設定")
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("儲存並連線") {
                        Task { await client.connectAndRegister() }
                        dismiss()
                    }
                }
            }
        }
    }
}

