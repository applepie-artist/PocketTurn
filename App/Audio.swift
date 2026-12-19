import AVFoundation


final class Meter {
    let engine = AVAudioEngine()
    let player = AVAudioPlayerNode()
    let click: AVAudioPCMBuffer
    var listening = false
    var threshold = 1.6
    var onPause: () -> Void = {}
    var status: (String) -> Void = { _ in }
    private var frames = VoiceFrames()
    private var detector = PauseDetector()
    private var lastSample = 0.0
    private var monitor: Timer?
    private var label = ""
    init() {
        let format = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 1)!
        let buf = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 3000)!
        buf.frameLength = 3000
        for i in 0..<3000 {
            let t = Double(i)/44100
            buf.floatChannelData![0][i] = Float(0.33 * exp(-95*t) * (sin(6250*t) + 0.45*sin(12400*t)))
        }
        click = buf
        engine.attach(player)
        engine.connect(player,to:engine.mainMixerNode,format:format)
    }
    func tick() {
        if !engine.isRunning { try? engine.start() }
        guard engine.isRunning else { return }
        player.scheduleBuffer(click)
        player.play()
    }
    func start() throws {
        try VoiceFrames.prepare()
        let s = AVAudioSession.sharedInstance()
        try s.setCategory(.playAndRecord,mode:.default,options:[.defaultToSpeaker,.allowBluetoothHFP,.mixWithOthers])
        try s.setActive(true)
        try engine.start()
    }
    func listen() {
        frames = VoiceFrames()
        detector = PauseDetector()
        listening = true
        label = "聆听中"
        lastSample = ProcessInfo.processInfo.systemUptime
        monitor?.invalidate()
        monitor = Timer.scheduledTimer(withTimeInterval:0.5,repeats:true) { [weak self] timer in
            guard let self, self.listening else { timer.invalidate(); return }
            if ProcessInfo.processInfo.systemUptime - self.lastSample > 1 {
                self.update("音频未更新")
            }
        }
    }
    func update(_ text:String) {
        if text != label { label = text; status(text) }
    }
    func measure(_ data: Data) throws -> Bool {
        guard listening else { return false }
        lastSample = ProcessInfo.processInfo.systemUptime
        var count = 0
        var voiced = 0
        try frames.process(data) { probability in
            let speech = probability >= 0.55
            guard listening else { return }
            count += 1
            if speech { voiced += 1 }
            if detector.add(speech, 0.032, threshold) {
                listening = false
                onPause()
            }
        }
        guard listening, count > 0 else { return false }
        let state = detector.speech < 0.15 ? "聆听中" : (detector.silence > 0.25 ? "等待停顿" : "听到了")
        update("\(state) · \(100 * voiced / count)%")
        return voiced > 0
    }
    func stop() {
        monitor?.invalidate()
        listening = false
        engine.stop()
        try? AVAudioSession.sharedInstance().setActive(false,options:.notifyOthersOnDeactivation)
    }
}
