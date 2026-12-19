import CoreML
import Foundation

/// Silero consumes 32 ms at 16 kHz, preceded by the last 64 samples.
final class VoiceFrames {
    private static let model = Result {
        let config = MLModelConfiguration()
        config.computeUnits = .cpuOnly
        return try Silero(configuration: config)
    }
    private var samples = [Float](repeating: 0, count: 64)
    private var hidden = MLShapedArray<Float>(repeating: 0, shape: [1, 128])
    private var cell = MLShapedArray<Float>(repeating: 0, shape: [1, 128])

    static func prepare() throws {
        _ = try model.get()
    }

    func process(_ data: Data, frame: (Float) -> Void) throws {
        guard data.count.isMultiple(of: 2), data.count <= 9600 else { return }
        data.withUnsafeBytes { bytes in
            for index in stride(from: 0, to: bytes.count, by: 2) {
                let pcm = bytes.loadUnaligned(fromByteOffset: index, as: Int16.self)
                samples.append(Float(Int16(littleEndian: pcm)) / 32768)
            }
        }
        while samples.count >= 576 {
            let input = MLShapedArray<Float>(scalars: samples.prefix(576), shape: [1, 576])
            let output = try Self.model.get().prediction(audio_input: input, hidden_state: hidden, cell_state: cell)
            hidden = output.new_hidden_stateShapedArray
            cell = output.new_cell_stateShapedArray
            samples.removeFirst(512)
            frame(output.vad_output[0].floatValue)
        }
    }
}

final class InterruptionDetector {
    private let requiredFrames: Int
    private let frames = VoiceFrames()
    private var votes: [Bool] = []

    init(speaker: Bool, followingUp: Bool = false) {
        requiredFrames = followingUp ? 4 : (speaker ? 10 : 8)
    }

    func add(_ data: Data) throws -> Bool {
        var triggered = false
        try frames.process(data) { probability in
            votes.append(probability >= 0.8)
            if votes.count > requiredFrames + 3 { votes.removeFirst() }
            if votes.filter({ $0 }).count >= requiredFrames { triggered = true }
        }
        return triggered
    }
}
