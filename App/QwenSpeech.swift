import AVFoundation
import Foundation
import Security

struct QwenSettings {
    private static let defaults = UserDefaults.standard
    static var enabled: Bool { defaults.bool(forKey: "qwenEnabled") }
    static var voice: String { defaults.string(forKey: "qwenVoice") ?? "longanhuan_v3.1" }
    static var workspace: String { defaults.string(forKey: "qwenWorkspace") ?? "" }
    static var instruction: String { defaults.string(forKey: "qwenInstruction") ?? "" }

    private static var keyQuery: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "StandardVoice.QwenSpeech",
         kSecAttrAccount as String: "Bailian"]
    }

    static var key: String? {
        var query = keyQuery
        query[kSecReturnData as String] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(enabled: Bool, voice: String, workspace: String, instruction: String, key: String) throws {
        guard workspace.isEmpty || workspace.range(of: #"^[a-zA-Z0-9-]{1,80}$"#, options: .regularExpression) != nil else {
            throw QwenSpeechError("工作空间 ID 格式不正确。")
        }
        if enabled && key.isEmpty { throw QwenSpeechError("请输入百炼 API Key。") }
        if !key.isEmpty {
            let values = [kSecValueData as String: Data(key.utf8)]
            var status = SecItemUpdate(keyQuery as CFDictionary, values as CFDictionary)
            if status == errSecItemNotFound {
                var new = keyQuery.merging(values) { _, value in value }
                new[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
                status = SecItemAdd(new as CFDictionary, nil)
            }
            guard status == errSecSuccess else { throw QwenSpeechError("无法保存百炼 API Key。") }
        } else {
            SecItemDelete(keyQuery as CFDictionary)
        }
        defaults.set(enabled, forKey: "qwenEnabled")
        defaults.set(voice, forKey: "qwenVoice")
        defaults.set(workspace, forKey: "qwenWorkspace")
        defaults.set(instruction, forKey: "qwenInstruction")
    }
}

struct QwenSpeechError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

/// Only one upcoming segment is staged, so interruption can discard it immediately.
final class QwenSpeech: NSObject, AVAudioPlayerDelegate {
    typealias Reply = (Any?, String?) -> Void

    private let network = URLSession(configuration: .ephemeral)
    private var request: Task<Void, Never>?
    private var audio: (id: String, data: Data)?
    private var player: AVAudioPlayer?
    private var playbackReply: Reply?
    private var generation = 0

    func synthesize(_ text: String, reply: @escaping Reply) {
        guard request == nil, audio == nil, (1...800).contains(text.utf16.count) else {
            reply(nil, "朗读分段状态异常。")
            return
        }
        let current = generation
        request = Task { @MainActor in
            do {
                let data = try await self.fetch(text)
                try Task.checkCancellation()
                guard current == self.generation else { throw CancellationError() }
                let id = UUID().uuidString
                self.audio = (id, data)
                self.request = nil
                reply(id, nil)
            } catch {
                if current == self.generation { self.request = nil }
                reply(nil, error.localizedDescription)
            }
        }
    }

    private func fetch(_ text: String) async throws -> Data {
        guard let key = QwenSettings.key, !key.isEmpty else {
            throw QwenSpeechError("在朗读设置中填写百炼 API Key。")
        }
        let workspace = QwenSettings.workspace
        let host = workspace.isEmpty ? "dashscope.aliyuncs.com" : "\(workspace).cn-beijing.maas.aliyuncs.com"
        guard let url = URL(string: "https://\(host)/api/v1/services/audio/tts/SpeechSynthesizer") else {
            throw QwenSpeechError("百炼地址不正确。")
        }
        var request = URLRequest(url: url, timeoutInterval: 45)
        request.httpMethod = "POST"
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var input: [String: Any] = [
            "text": text, "voice": QwenSettings.voice, "format": "wav", "sample_rate": 24000
        ]
        if !QwenSettings.instruction.isEmpty { input["instruction"] = QwenSettings.instruction }
        request.httpBody = try JSONSerialization.data(withJSONObject: ["model": "qwen-audio-3.1-tts-flash", "input": input])
        let (payload, response) = try await network.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let object = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any]
        let output = object?["output"] as? [String: Any]
        let audio = output?["audio"] as? [String: Any]
        guard status == 200, let address = audio?["url"] as? String,
              let download = Self.secureAudioURL(address) else {
            let code = (object?["code"] as? String).flatMap { value in
                value.range(of: #"^[a-zA-Z0-9_.-]{1,80}$"#, options: .regularExpression) == nil ? nil : value
            }
            let requestID = (object?["request_id"] as? String).flatMap { value in
                value.range(of: #"^[a-zA-Z0-9_-]{1,100}$"#, options: .regularExpression) == nil ? nil : value
            }
            var details = ["HTTP \(status)"]
            if let code { details.append(code) }
            else if object == nil { details.append("响应不是 JSON") }
            else if status == 200 { details.append("响应缺少有效的音频地址") }
            if let requestID { details.append("请求 ID \(requestID)") }
            throw QwenSpeechError("百炼朗读失败（\(details.joined(separator: " · "))）")
        }
        // The signed audio URL uses its own authorization.
        let (data, downloaded) = try await network.data(for: URLRequest(url: download, timeoutInterval: 30))
        guard (downloaded as? HTTPURLResponse)?.statusCode == 200, !data.isEmpty else {
            throw QwenSpeechError("未能下载百炼音频。")
        }
        return data
    }

    private static func secureAudioURL(_ address: String) -> URL? {
        guard let url = URL(string: address), let host = url.host?.lowercased(),
              url.user == nil, url.password == nil else { return nil }
        if url.scheme == "https" { return url }
        // Bailian issues signed OSS URLs with an HTTP scheme. The same OSS
        // endpoint serves HTTPS, so preserve the signed path and query exactly.
        guard url.scheme == "http", url.port == nil,
              host.hasPrefix("dashscope-result-"), host.hasSuffix(".oss-cn-beijing.aliyuncs.com") else { return nil }
        return URL(string: "https" + address.dropFirst(4))
    }

    @discardableResult
    func play(_ id: String, reply: @escaping Reply) -> Bool {
        guard player == nil, let audio, audio.id == id else {
            reply(nil, "找不到待播放的音频。")
            return false
        }
        self.audio = nil
        do {
            let player = try AVAudioPlayer(data: audio.data)
            player.delegate = self
            self.player = player
            playbackReply = reply
            if player.play() { return true }
            finish(success: false)
        } catch {
            reply(nil, "无法播放百炼音频。")
        }
        return false
    }

    func cancel() {
        generation += 1
        request?.cancel()
        request = nil
        audio = nil
        player?.stop()
        finish(success: true)
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        guard self.player === player else { return }
        finish(success: flag)
    }

    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        guard self.player === player else { return }
        finish(success: false)
    }

    private func finish(success: Bool) {
        let reply = playbackReply
        playbackReply = nil
        player = nil
        reply?(success ? true : nil, success ? nil : "百炼音频播放中断。")
    }
}
