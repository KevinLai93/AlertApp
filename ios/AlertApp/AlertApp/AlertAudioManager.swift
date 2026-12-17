import Foundation
import AVFoundation
import AudioToolbox
import MediaPlayer
import UIKit

/// 負責在 iOS 上播放高音量警示音、震動與背景保活：
/// - 警報響起時：使用 AVAudioSession `.playback`（`.duckOthers`）無視 iPhone 側邊物理靜音開關強制發聲。
/// - 背景待命保活開啟時：於背景播放無聲極低耗電音軌（`.mixWithOthers`），防止 iOS 凍結 App 與切斷 WebSocket。
@MainActor
final class AlertAudioManager: ObservableObject {
    static let shared = AlertAudioManager()

    @Published private(set) var isRinging = false
    @Published var alarmVolume: Float {
        didSet {
            UserDefaults.standard.set(alarmVolume, forKey: "alarmVolume")
        }
    }
    @Published var isBackgroundKeepAliveEnabled: Bool {
        didSet {
            UserDefaults.standard.set(isBackgroundKeepAliveEnabled, forKey: "bgKeepAliveEnabled")
            if !isRinging {
                if isBackgroundKeepAliveEnabled {
                    startBackgroundKeepAlive()
                } else {
                    stopBackgroundKeepAlive()
                }
            }
        }
    }

    private var alarmPlayer: AVAudioPlayer?
    private var keepAlivePlayer: AVAudioPlayer?
    private var vibrationTimer: Timer?
    private var previousVolume: Float?
    private lazy var hiddenVolumeView: MPVolumeView = {
        let view = MPVolumeView(frame: CGRect(x: -1000, y: -1000, width: 1, height: 1))
        view.isHidden = false
        return view
    }()

    private init() {
        if UserDefaults.standard.object(forKey: "alarmVolume") == nil {
            self.alarmVolume = 1.0
        } else {
            self.alarmVolume = max(0.1, min(1.0, UserDefaults.standard.float(forKey: "alarmVolume")))
        }
        if UserDefaults.standard.object(forKey: "bgKeepAliveEnabled") == nil {
            self.isBackgroundKeepAliveEnabled = true
        } else {
            self.isBackgroundKeepAliveEnabled = UserDefaults.standard.bool(forKey: "bgKeepAliveEnabled")
        }

        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            guard let self,
                  let info = notification.userInfo,
                  let typeVal = info[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: typeVal),
                  type == .ended else { return }
            Task { @MainActor in
                if !self.isRinging && self.isBackgroundKeepAliveEnabled {
                    self.keepAlivePlayer = nil
                    self.startBackgroundKeepAlive()
                }
                if !AlertServiceClient.shared.isConnected {
                    AlertServiceClient.shared.connectWebSocket()
                }
            }
        }
    }

    func syncBackgroundKeepAlive() {
        guard !isRinging else { return }
        if isBackgroundKeepAliveEnabled {
            startBackgroundKeepAlive()
        } else {
            stopBackgroundKeepAlive()
        }
    }

    func startAlarm() {
        guard !isRinging else { return }
        isRinging = true
        stopBackgroundKeepAlive()

        configureAudioSession(options: [.duckOthers])
        forceSystemVolume(to: alarmVolume, savePrevious: true)

        do {
            let wavData = Self.generateSirenWavData(durationSeconds: 2.0)
            let player = try AVAudioPlayer(data: wavData)
            player.numberOfLoops = -1
            player.volume = 1.0
            player.prepareToPlay()
            player.play()
            self.alarmPlayer = player
        } catch {
            print("[AlertAudioManager] Failed to start alarm AVAudioPlayer: \(error)")
        }

        triggerVibration()
        vibrationTimer = Timer.scheduledTimer(withTimeInterval: 1.2, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.triggerVibration()
            }
        }
    }

    func stopAlarm() {
        isRinging = false
        alarmPlayer?.stop()
        alarmPlayer = nil
        vibrationTimer?.invalidate()
        vibrationTimer = nil

        if let prev = previousVolume {
            forceSystemVolume(to: prev, savePrevious: false)
            previousVolume = nil
        }

        if isBackgroundKeepAliveEnabled {
            startBackgroundKeepAlive()
        } else {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    private func startBackgroundKeepAlive() {
        guard keepAlivePlayer == nil else { return }
        configureAudioSession(options: [.mixWithOthers])
        do {
            let silentData = Self.generateSilentWavData(durationSeconds: 1.0)
            let player = try AVAudioPlayer(data: silentData)
            player.numberOfLoops = -1
            player.volume = 0.001
            player.prepareToPlay()
            player.play()
            self.keepAlivePlayer = player
        } catch {
            print("[AlertAudioManager] Failed to start keep-alive player: \(error)")
        }
    }

    private func stopBackgroundKeepAlive() {
        keepAlivePlayer?.stop()
        keepAlivePlayer = nil
    }

    private func configureAudioSession(options: AVAudioSession.CategoryOptions) {
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playback, mode: .default, options: options)
            try session.setActive(true)
        } catch {
            print("[AlertAudioManager] AVAudioSession error: \(error)")
        }
    }

    private func triggerVibration() {
        AudioServicesPlaySystemSound(kSystemSoundID_Vibrate)
        let generator = UINotificationFeedbackGenerator()
        generator.notificationOccurred(.error)
    }

    /// 透過隱藏的 MPVolumeView UISlider 強制調整系統媒體音量（不上架 App Store 可用）
    private func forceSystemVolume(to targetVolume: Float, savePrevious: Bool) {
        if savePrevious {
            previousVolume = AVAudioSession.sharedInstance().outputVolume
        }
        if hiddenVolumeView.superview == nil,
           let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
           let window = windowScene.windows.first {
            window.addSubview(hiddenVolumeView)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
            guard let self else { return }
            if let slider = self.hiddenVolumeView.subviews.first(where: { $0 is UISlider }) as? UISlider {
                slider.value = targetVolume
            }
        }
    }

    private static func generateSilentWavData(durationSeconds: Double, sampleRate: Double = 8000) -> Data {
        buildWavData(numSamples: Int(durationSeconds * sampleRate), sampleRate: sampleRate) { _ in 0 }
    }

    private static func generateSirenWavData(durationSeconds: Double, sampleRate: Double = 44100) -> Data {
        buildWavData(numSamples: Int(durationSeconds * sampleRate), sampleRate: sampleRate) { i in
            let t = Double(i) / sampleRate
            let cycle = t.truncatingRemainder(dividingBy: 1.0)
            let freq = cycle < 0.5 ? 960.0 : 720.0
            let sampleValue = sin(2.0 * .pi * freq * t) * 0.95
            return Int16(max(-1.0, min(1.0, sampleValue)) * Double(Int16.max))
        }
    }

    private static func buildWavData(numSamples: Int, sampleRate: Double, sampleAt: (Int) -> Int16) -> Data {
        let numChannels: UInt16 = 1
        let bitsPerSample: UInt16 = 16
        let byteRate = UInt32(sampleRate) * UInt32(numChannels) * UInt32(bitsPerSample / 8)
        let blockAlign = numChannels * (bitsPerSample / 8)
        let dataSize = UInt32(numSamples * Int(blockAlign))

        var data = Data()
        data.append(contentsOf: "RIFF".utf8)
        data.append(contentsOf: withUnsafeBytes(of: (36 + dataSize).littleEndian) { Array($0) })
        data.append(contentsOf: "WAVE".utf8)
        data.append(contentsOf: "fmt ".utf8)
        data.append(contentsOf: withUnsafeBytes(of: UInt32(16).littleEndian) { Array($0) })
        data.append(contentsOf: withUnsafeBytes(of: UInt16(1).littleEndian) { Array($0) })
        data.append(contentsOf: withUnsafeBytes(of: numChannels.littleEndian) { Array($0) })
        data.append(contentsOf: withUnsafeBytes(of: UInt32(sampleRate).littleEndian) { Array($0) })
        data.append(contentsOf: withUnsafeBytes(of: byteRate.littleEndian) { Array($0) })
        data.append(contentsOf: withUnsafeBytes(of: blockAlign.littleEndian) { Array($0) })
        data.append(contentsOf: withUnsafeBytes(of: bitsPerSample.littleEndian) { Array($0) })
        data.append(contentsOf: "data".utf8)
        data.append(contentsOf: withUnsafeBytes(of: dataSize.littleEndian) { Array($0) })

        for i in 0..<numSamples {
            let sample = sampleAt(i)
            data.append(contentsOf: withUnsafeBytes(of: sample.littleEndian) { Array($0) })
        }
        return data
    }
}
