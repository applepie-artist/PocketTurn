import UIKit
import WebKit
import AVFoundation

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    func application(_ application:UIApplication,didFinishLaunchingWithOptions options:[UIApplication.LaunchOptionsKey:Any]?) -> Bool {
        let w = UIWindow(frame:UIScreen.main.bounds)
        w.rootViewController = Chat()
        window = w
        w.makeKeyAndVisible()
        return true
    }
}

final class Chat: UIViewController, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    var web: WKWebView!
    let button = UIButton(type:.system)
    var meter: Meter?
    var delay = UserDefaults.standard.double(forKey:"delay")
    var active = false
    private let qwen = QwenSpeech()
    private var manualRead = false
    private var overrideRead: Bool {
        QwenSettings.enabled && UserDefaults.standard.bool(forKey: "overrideRead")
    }
    private var qwenStarted = false
    private var qwenForSession = false
    private var interruptionDetector: InterruptionDetector?
    private var interruptionID = 0
    private var followUpArmed = false
    private var usedFollowUp = false
    private var lastInterruptionPacket = Date.distantPast

    private func armInterruption(_ enabled: Bool, followingUp: Bool = false) {
        interruptionID += 1
        followUpArmed = enabled && followingUp
        let speaker = AVAudioSession.sharedInstance().currentRoute.outputs.contains { $0.portType == .builtInSpeaker }
        interruptionDetector = enabled ? InterruptionDetector(speaker: speaker, followingUp: followingUp) : nil
        lastInterruptionPacket = Date()
        let id = interruptionDetector == nil ? 0 : interruptionID
        web.evaluateJavaScript("window.svCapture?.arm(\(id), \(followingUp))")
        if id != 0 { trace(followingUp ? "follow-up-armed" : (speaker ? "vad-armed speaker" : "vad-armed headset")) }
    }

    private func checkInterruption(_ values: [Any]) {
        guard followUpArmed || phase == "朗读中", values.count == 3, values[0] as? String == "vad",
              values[1] as? Int == interruptionID, let detector = interruptionDetector,
              let encoded = values[2] as? String, encoded.count <= 12800,
              let samples = Data(base64Encoded: encoded) else { return }
        lastInterruptionPacket = Date()
        do {
            guard try detector.add(samples) else { return }
        } catch {
            end()
            alert(error.localizedDescription)
            return
        }
        interruptionDetector = nil
        let id = interruptionID
        let followUp = followUpArmed
        web.evaluateJavaScript("window.svCapture?.acceptInterruption(\(id))") { [weak self] result, _ in
            guard let self, self.active, self.interruptionID == id, result as? Bool == true else { return }
            if followUp {
                self.trace("follow-up-detected")
                self.run("followUpDetected")
            } else if self.phase == "朗读中" {
                self.trace("interrupt")
                self.run("interruptVoice")
            }
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        NotificationCenter.default.addObserver(self,selector:#selector(background),name:UIApplication.didEnterBackgroundNotification,object:nil)
        NotificationCenter.default.addObserver(self,selector:#selector(foreground),name:UIApplication.willEnterForegroundNotification,object:nil)
        if delay == 0 {delay = 1.6}
        view.backgroundColor = .systemBackground
        let c = WKWebViewConfiguration()
        c.allowsInlineMediaPlayback = true
        c.mediaTypesRequiringUserActionForPlayback = []
        let bridge = c.userContentController
        bridge.add(self,contentWorld:.defaultClient,name:"voice")
        bridge.add(self,contentWorld:.page,name:"capture")
        bridge.addScriptMessageHandler(self,contentWorld:.defaultClient,name:"qwen")
        let capture = try! String(contentsOf:Bundle.main.url(forResource:"capture",withExtension:"js")!,encoding:.utf8)
        bridge.addUserScript(WKUserScript(source:capture,injectionTime:.atDocumentStart,forMainFrameOnly:true,in:.page))
        let code = ["page","read-aloud","custom-read","loop","manual-read"].map {
            try! String(contentsOf:Bundle.main.url(forResource:$0,withExtension:"js")!,encoding:.utf8)
        }.joined(separator:"\n")
        bridge.addUserScript(WKUserScript(source:"if(location.origin==='https://chatgpt.com'){\n"+code+"\n}",injectionTime:.atDocumentEnd,forMainFrameOnly:true,in:.defaultClient))
        web = WKWebView(frame:.zero,configuration:c)
        web.uiDelegate = self
        web.navigationDelegate = self
        web.allowsBackForwardNavigationGestures = true
        web.isInspectable = true
        button.configuration = .filled()
        button.configuration?.cornerStyle = .capsule
        button.configuration?.imagePadding = 6
        button.addTarget(self,action:#selector(toggle),for:.touchUpInside)
        button.addGestureRecognizer(UIPanGestureRecognizer(target:self,action:#selector(dragButton)))
        button.addGestureRecognizer(UILongPressGestureRecognizer(target:self,action:#selector(settings)))
        for v in [web!,button] as [UIView] {view.addSubview(v); v.translatesAutoresizingMaskIntoConstraints = false}
        let g = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([web.topAnchor.constraint(equalTo:g.topAnchor),web.bottomAnchor.constraint(equalTo:g.bottomAnchor),web.leadingAnchor.constraint(equalTo:view.leadingAnchor),web.trailingAnchor.constraint(equalTo:view.trailingAnchor),button.trailingAnchor.constraint(equalTo:g.trailingAnchor,constant:-16),button.bottomAnchor.constraint(equalTo:g.bottomAnchor,constant:-154),button.heightAnchor.constraint(equalToConstant:50),button.widthAnchor.constraint(greaterThanOrEqualToConstant:50)])
        show("")
        web.load(URLRequest(url:URL(string:"https://chatgpt.com")!))
    }
    func show(_ title:String) {
        button.configuration?.title = title.isEmpty ? nil : title
        button.configuration?.image = UIImage(systemName:(active || manualRead) ? "stop.fill":"waveform")
        button.configuration?.baseBackgroundColor = (active || manualRead) ? .systemRed : .label
        button.configuration?.baseForegroundColor = (active || manualRead) ? .white : .systemBackground
        button.accessibilityLabel = (active || manualRead) ? "停止，"+title : "开始连续语音，长按打开菜单"
        view.layoutIfNeeded()
        let left = view.safeAreaLayoutGuide.layoutFrame.minX + 8
        if button.frame.minX < left {
            button.transform.tx += left - button.frame.minX
        }
        NSLog("Voice %@",title)
    }
    @objc private func dragButton(_ gesture: UIPanGestureRecognizer) {
        let delta = gesture.translation(in: view)
        gesture.setTranslation(.zero, in: view)
        let bounds = view.safeAreaLayoutGuide.layoutFrame.insetBy(dx: 8, dy: 8)
        let frame = button.frame
        let dx = min(bounds.maxX - frame.maxX, max(bounds.minX - frame.minX, delta.x))
        let dy = min(bounds.maxY - frame.maxY, max(bounds.minY - frame.minY, delta.y))
        button.transform = button.transform.translatedBy(x: dx, y: dy)
    }

    @objc func settings(_ gesture:UILongPressGestureRecognizer) {
        guard gesture.state == .began else {return}
        let a = UIAlertController(title:nil,message:nil,preferredStyle:.actionSheet)
        a.addAction(UIAlertAction(title:"设置",style:.default){ _ in
            let panel = VoiceSettings()
            panel.speechSaved = { [weak self] in
                guard let self else { return }
                self.run("setReadOverride(\(self.overrideRead))")
            }
            panel.seconds = self.delay
            panel.changed = { [weak self] n in
                self?.delay = n
                self?.meter?.threshold = n
                UserDefaults.standard.set(n,forKey:"delay")
            }
            panel.interruptionChanged = { [weak self] in
                if self?.phase == "朗读中" { self?.armInterruption(UserDefaults.standard.bool(forKey:"interrupt")) }
            }
            let nav = UINavigationController(rootViewController:panel)
            nav.sheetPresentationController?.detents = [.medium(), .large()]
            nav.sheetPresentationController?.prefersGrabberVisible = true
            self.present(nav,animated:true)
        })
        a.addAction(UIAlertAction(title:"回到首页",style:.default){ _ in
            if self.active { self.run("stopVoice"); self.end() }
            self.web.stopLoading()
            self.web.load(URLRequest(url:URL(string:"https://chatgpt.com/")!,cachePolicy:.reloadIgnoringLocalCacheData))
        })
        a.addAction(UIAlertAction(title:"取消",style:.cancel))
        present(a,animated:true)
    }
    func webView(_ webView:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) {
        navigationFailed(error)
    }
    func webView(_ webView:WKWebView,didFail navigation:WKNavigation!,withError error:Error) {
        navigationFailed(error)
    }
    func navigationFailed(_ error:Error) {
        let e = error as NSError
        guard e.code != NSURLErrorCancelled else {return}
        let host = (e.userInfo[NSURLErrorFailingURLErrorKey] as? URL)?.host ?? "unknown"
        let underlying = e.userInfo[NSUnderlyingErrorKey] as? NSError
        let info = [host, e.domain, String(e.code), underlying?.domain ?? "", String(underlying?.code ?? 0)].joined(separator:" ")
        NSLog("SVNetwork %@",info)
        let a = UIAlertController(title:"网页加载失败",message:"\(e.localizedDescription)\n\(info)",preferredStyle:.alert)
        a.addAction(UIAlertAction(title:"回到首页",style:.default){ _ in
            self.web.load(URLRequest(url:URL(string:"https://chatgpt.com/")!,cachePolicy:.reloadIgnoringLocalCacheData))
        })
        a.addAction(UIAlertAction(title:"关闭",style:.cancel))
        present(a,animated:true)
    }
    func run(_ name:String) {
        let call = name.hasSuffix(")") ? name : name + "()"
        web.evaluateJavaScript("void window.\(call)",in:nil,in:.defaultClient){ result in
            if case .failure = result, self.active {self.end(); self.alert("网页尚未就绪，请打开 ChatGPT 对话后再试")}
        }
    }
    @objc func toggle() {
        if manualRead { run("stopManualRead"); return }
        if active {run("stopVoice"); return }
        guard web.url?.host == "chatgpt.com" else {return}
        AVAudioApplication.requestRecordPermission { ok in
            DispatchQueue.main.async {
                guard ok else {self.alert("请在系统设置中允许麦克风");return}
                guard !self.active, !self.manualRead else {return}
                let m = Meter()
                self.meter = m
                m.threshold = self.delay
                m.status = { [weak self] title in self?.show(title) }
                m.onPause = { [weak self] in
                    guard let self, self.active else { return }
                    self.trace("pause")
                    self.meter?.tick()
                    let allow = !self.usedFollowUp && UserDefaults.standard.bool(forKey: "followUp")
                    if allow { self.armInterruption(true, followingUp: true) }
                    self.run(allow ? "finishVoice(true)" : "finishVoice")
                }
                do {
                    try m.start()
                    self.web.endEditing(true)
                    self.active = true
                    self.trace("start")
                    self.show("启动中")
                    self.prepareVoice()
                } catch {self.end();self.alert(error.localizedDescription)}
            }
        }
    }
    private func prepareVoice() {
        let setup = try! String(contentsOf:Bundle.main.url(forResource:"capture",withExtension:"js")!,encoding:.utf8)
        web.evaluateJavaScript(setup + "\nwindow.svCapture?.begin() === true") { [weak self] value, _ in
            guard let self, self.active else {return}
            self.trace((value as? Bool) == true ? "capture-ready" : "capture-unavailable")
            self.qwenForSession = QwenSettings.enabled
            self.run(self.qwenForSession ? "startVoice(true)" : "startVoice")
        }
    }
    private var task = UIBackgroundTaskIdentifier.invalid
    private var probe: Timer?
    private var phase = ""
    private var lastLevel = Date.distantPast
    private var lastRecovery = Date.distantPast
    private var lastLevelLog = Date.distantPast
    private var events = [String]()
    private func trace(_ event:String) {
        let entry = "\(Int(Date().timeIntervalSince1970)) \(event) mic=\(web.microphoneCaptureState.rawValue)"
        events = Array((events+[entry]).suffix(1200))
        let file = FileManager.default.urls(for:.cachesDirectory,in:.userDomainMask)[0].appendingPathComponent("voice-phases.txt")
        try? events.joined(separator:"\n").write(to:file,atomically:true,encoding:.utf8)
    }
    private func finishTask() {
        if task != .invalid {
            UIApplication.shared.endBackgroundTask(task)
            task = .invalid
        }
    }
    @objc func background() {
        guard active else { return }
        probe?.invalidate()
        lastRecovery = Date()
        trace("background "+phase)
        task = UIApplication.shared.beginBackgroundTask(withName:"Complete voice turn") { [weak self] in
            self?.trace("expired")
            self?.finishTask()
        }
        probe = Timer.scheduledTimer(withTimeInterval:2,repeats:true) { [weak self] _ in
            guard let self else {return}
            let missingDictation = self.meter?.listening == true && Date().timeIntervalSince(self.lastLevel) > 2
            let missingInterruption = self.interruptionDetector != nil && Date().timeIntervalSince(self.lastInterruptionPacket) > 2
            guard self.active, missingDictation || missingInterruption,
                  Date().timeIntervalSince(self.lastRecovery) > 4 else {return}
            self.lastRecovery = Date()
            self.trace("missing-samples")
            self.web.evaluateJavaScript("window.svCapture?.recover()")
        }
    }
    @objc func foreground() {
        guard active else {return}
        trace("foreground "+phase)
        probe?.invalidate()
        probe = nil
        finishTask()
    }
    func end() {
        usedFollowUp = false
        interruptionID += 1
        interruptionDetector = nil
        followUpArmed = false
        qwen.cancel()
        qwenStarted = false
        qwenForSession = false
        web.evaluateJavaScript("window.svCapture?.release()")
        probe?.invalidate()
        probe = nil
        finishTask()
        active = false
        meter?.stop()
        meter = nil
        show("")
    }
    func alert(_ message:String) {
        let a = UIAlertController(title:"语音已停止",message:message,preferredStyle:.alert)
        a.addAction(UIAlertAction(title:"知道了",style:.default))
        present(a,animated:true)
    }
    func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage){
        guard active, message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.host == "chatgpt.com" else {return}
        if message.name == "capture" {
            if let values = message.body as? [Any], values.first as? String == "vad" {
                checkInterruption(values)
                return
            }
            if let event = message.body as? String {
                if event == "recorder-start" {
                    run("recorderStarted")
                    if meter?.listening == false {meter?.listen()}
                } else if event == "recorder-stop" {
                    run("recorderStopped")
                    meter?.listening = false
                }
            }
            if let packet = message.body as? [Any], packet.count == 3,
               packet[0] as? String == "listen", meter?.listening == true,
               let serial = packet[1] as? Int,
               let encoded = packet[2] as? String, encoded.count <= 12800,
               let data = Data(base64Encoded: encoded) {
                lastLevel = Date()
                if Date().timeIntervalSince(lastLevelLog) > 3 {
                    trace("audio-samples bytes=\(data.count)")
                    lastLevelLog = Date()
                }
                do {
                    if try meter?.measure(data) == true {
                        web.evaluateJavaScript("window.svCapture?.voiced(\(serial))")
                    }
                }
                catch { end(); alert(error.localizedDescription) }
                return
            }
            if let state = message.body as? String,
               state.hasPrefix("held echo=") || ["recorder-start","recorder-stop","meter-resumed","meter-restarted","meter-failed","processor-resumed","processor-failed","audio-suspended","request","reuse","held","muted","unmuted","ended","failed"].contains(state) {trace(state)}
            return
        }
        guard let text = message.body as? String else {return}
        if text == "续说窗口关闭" {
            if followUpArmed { armInterruption(false) }
            return
        }
        if text == "已取得文字" { usedFollowUp = false }
        if text == "续说已接上" {
            usedFollowUp = true
            followUpArmed = false
            interruptionDetector = nil
        }
        updatePhase(text)
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.name == "qwen", message.frameInfo.isMainFrame,
              message.frameInfo.securityOrigin.host == "chatgpt.com",
              let command = message.body as? [String: Any], let action = command["action"] as? String else {
            replyHandler(nil, "朗读请求无效。")
            return
        }
        if action == "override" {
            replyHandler(overrideRead, nil)
            return
        }
        if action == "manual" {
            guard overrideRead, !active, !manualRead else {
                replyHandler(nil, "请先结束当前语音。")
                return
            }
            do {
                let audio = AVAudioSession.sharedInstance()
                try audio.setCategory(.playback)
                try audio.setActive(true)
                manualRead = true
                show("语音合成中")
                replyHandler(true, nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
            return
        }
        if action == "manualError" {
            if !active { alert(command["value"] as? String ?? "无法朗读这条回复。") }
            replyHandler(true, nil)
            return
        }
        if action == "cancel" {
            if manualRead {
                finishManualRead()
                replyHandler(true, nil)
                return
            }
            qwen.cancel()
            qwenStarted = false
            replyHandler(true, nil)
            return
        }
        guard manualRead || (active && qwenForSession), let value = command["value"] as? String else {
            replyHandler(nil, "自定义朗读未启用。")
            return
        }
        switch action {
        case "synthesize":
            if !manualRead && !qwenStarted { updatePhase("语音合成中") }
            qwen.synthesize(value, reply: replyHandler)
        case "play":
            if !manualRead && !qwenStarted { updatePhase("准备朗读") }
            if qwen.play(value, reply: replyHandler), !qwenStarted {
                qwenStarted = true
                if manualRead { show("朗读中") } else { updatePhase("朗读中") }
            }
        default: replyHandler(nil, "未知朗读操作。")
        }
    }

    private func updatePhase(_ text: String) {
        phase = text.hasPrefix("!") ? "error" : text
        trace(phase)
        if text == "准备朗读" || text == "朗读中" {
            let audio = AVAudioSession.sharedInstance()
            let route = audio.currentRoute.outputs.first?.portType
            if route == .builtInReceiver || route == .builtInSpeaker {
                do {
                    if audio.mode != .default {try audio.setMode(.default)}
                    if audio.currentRoute.outputs.first?.portType == .builtInReceiver {
                        try audio.overrideOutputAudioPort(.speaker)
                    }
                } catch {trace("speaker-route-failed")}
            }
            trace("route "+audio.currentRoute.outputs.map{$0.portType.rawValue}.joined(separator:",")+" "+audio.mode.rawValue+" vol=\(audio.outputVolume)")
        }
        if text == "朗读中" { armInterruption(UserDefaults.standard.bool(forKey:"interrupt")) }
        if text == "朗读结束" { armInterruption(false) }
        if text == "已打断" { interruptionDetector = nil }
        if text == "聆听中" {lastRecovery = Date(); web.endEditing(true)}
        if text == "停止" {end();return}
        if text.hasPrefix("!") {end();alert(String(text.dropFirst()));return}
        if text == "聆听中" {
            if meter?.listening == false {meter?.listen()}
        } else if !["等待听写启动","等待录音控件"].contains(text) {
            meter?.listening = false
        }
        if text == "朗读结束" {meter?.tick()}
        show(text)
    }
    func webView(_ webView:WKWebView,requestMediaCapturePermissionFor origin:WKSecurityOrigin,initiatedByFrame frame:WKFrameInfo,type:WKMediaCaptureType,decisionHandler:@escaping(WKPermissionDecision)->Void){
        let trusted = origin.host == "chatgpt.com" && origin.protocol == "https" && frame.isMainFrame && type == .microphone
        let allow = trusted
        trace(allow ? "permission-granted" : "permission-prompt")
        decisionHandler(allow ? .grant : .prompt)
    }
    private func finishManualRead() {
        manualRead = false
        qwen.cancel()
        qwenStarted = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        show("")
    }

    func webView(_ webView:WKWebView,didStartProvisionalNavigation navigation:WKNavigation!) {
        if manualRead { finishManualRead() }
        if active { end() }
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView){end();webView.reload()}
}

final class VoiceSettings: UIViewController {
    var speechSaved: (() -> Void)?
    var interruptionChanged: (() -> Void)?
    var seconds = 1.6
    var changed: ((Double)->Void)?
    let value = UILabel()
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        title = "设置"
        navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem:.done,primaryAction:UIAction { [weak self] _ in self?.dismiss(animated:true) })
        let label = UILabel()
        label.text = "说完后等待"
        value.font = .monospacedDigitSystemFont(ofSize:17,weight:.medium)
        value.textColor = .secondaryLabel
        value.text = String(format:"%.1f 秒",seconds)
        let row = UIStackView(arrangedSubviews:[label,UIView(),value])
        let slider = UISlider()
        slider.minimumValue = 0.5
        slider.maximumValue = 5
        slider.value = Float(seconds)
        slider.accessibilityLabel = label.text
        slider.accessibilityValue = value.text
        slider.addTarget(self,action:#selector(adjust),for:.valueChanged)
        let toggle = UISwitch()
        toggle.isOn = UserDefaults.standard.bool(forKey:"interrupt")
        toggle.accessibilityLabel = "说话打断朗读"
        toggle.addAction(UIAction { [weak self, weak toggle] _ in
            UserDefaults.standard.set(toggle?.isOn == true,forKey:"interrupt")
            self?.interruptionChanged?()
        },for:.valueChanged)
        let title = UILabel()
        title.text = toggle.accessibilityLabel
        let option = UIStackView(arrangedSubviews:[title,UIView(),toggle])
        let hint = UILabel()
        hint.font = .preferredFont(forTextStyle:.footnote)
        hint.textColor = .secondaryLabel
        hint.numberOfLines = 0
        hint.text = "朗读时持续说话可打断，建议佩戴耳机。"
        let speech = UIButton(type: .system, primaryAction: UIAction(title: "朗读设置") { [weak self] _ in
            let panel = QwenVoiceSettings()
            panel.saved = self?.speechSaved
            self?.navigationController?.pushViewController(panel, animated: true)
        })
        speech.contentHorizontalAlignment = .leading
        let follow = UISwitch()
        follow.isOn = UserDefaults.standard.bool(forKey: "followUp")
        follow.accessibilityLabel = "允许续说一次"
        follow.addAction(UIAction { [weak follow] _ in
            UserDefaults.standard.set(follow?.isOn == true, forKey: "followUp")
        }, for: .valueChanged)
        let followLabel = UILabel()
        followLabel.text = follow.accessibilityLabel
        let followRow = UIStackView(arrangedSubviews: [followLabel, UIView(), follow])
        let stack = UIStackView(arrangedSubviews:[row,slider,followRow,option,hint,speech])
        stack.axis = .vertical
        stack.spacing = 16
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo:view.safeAreaLayoutGuide.topAnchor,constant:28),
            stack.leadingAnchor.constraint(equalTo:view.leadingAnchor,constant:24),
            stack.trailingAnchor.constraint(equalTo:view.trailingAnchor,constant:-24)])
    }
    @objc func adjust(_ slider:UISlider) {
        seconds = Double((slider.value * 10).rounded()) / 10
        value.text = String(format:"%.1f 秒",seconds)
        slider.accessibilityValue = value.text
        changed?(seconds)
    }
}
