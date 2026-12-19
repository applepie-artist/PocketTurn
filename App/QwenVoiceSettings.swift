import UIKit

final class QwenVoiceSettings: UIViewController {
    var saved: (() -> Void)?
    private let overrideRead = UISwitch()
    private let mode = UISegmentedControl(items: ["网页朗读", "Qwen"])
    private let key = UITextField()
    private let voice = UITextField()
    private let workspace = UITextField()
    private let instruction = UITextField()
    private let status = UILabel()
    private let fields = UIStackView()

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "朗读"
        view.backgroundColor = .systemBackground
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "保存", primaryAction: UIAction { [weak self] _ in
            self?.save()
        })
        mode.selectedSegmentIndex = QwenSettings.enabled ? 1 : 0
        mode.addAction(UIAction { [weak self] _ in
            self?.updateMode()
        }, for: .valueChanged)
        key.text = QwenSettings.key
        key.isSecureTextEntry = true
        voice.text = QwenSettings.voice
        workspace.text = QwenSettings.workspace
        instruction.text = QwenSettings.instruction

        let label = UILabel()
        label.text = "替换网页朗读"
        overrideRead.accessibilityLabel = label.text
        overrideRead.isOn = UserDefaults.standard.bool(forKey: "overrideRead")
        let option = UIStackView(arrangedSubviews: [label, UIView(), overrideRead])
        let note = UILabel()
        note.font = .preferredFont(forTextStyle: .footnote)
        note.textColor = .secondaryLabel
        note.numberOfLines = 0
        note.text = "朗读正文会发送到北京百炼。替换网页朗读后，手动点 Read Aloud 也用 Qwen。连续对话下次启动时生效。"
        status.font = .preferredFont(forTextStyle: .footnote)
        status.numberOfLines = 0
        status.textColor = .secondaryLabel
        fields.axis = .vertical
        fields.spacing = 12
        [field(key, label: "百炼 API Key"), field(voice, label: "音色 ID"),
         field(workspace, label: "工作空间 ID（可选）"), field(instruction, label: "朗读指令（可选）"),
         option, note, status].forEach(fields.addArrangedSubview)

        let stack = UIStackView(arrangedSubviews: [mode, fields])
        stack.axis = .vertical
        stack.spacing = 16
        let scroll = UIScrollView()
        scroll.keyboardDismissMode = .interactive
        scroll.translatesAutoresizingMaskIntoConstraints = false
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)
        scroll.addSubview(stack)
        let guide = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: guide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -24),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 20),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -24),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -48)
        ])
        updateMode()
    }

    private func field(_ input: UITextField, label text: String) -> UIStackView {
        let label = UILabel()
        label.text = text
        label.font = .preferredFont(forTextStyle: .subheadline)
        input.accessibilityLabel = text
        input.borderStyle = .roundedRect
        input.autocorrectionType = .no
        input.autocapitalizationType = .none
        let group = UIStackView(arrangedSubviews: [label, input])
        group.axis = .vertical
        group.spacing = 4
        return group
    }

    private func updateMode() {
        fields.isHidden = mode.selectedSegmentIndex == 0
        status.text = nil
    }

    private func save() {
        func value(_ field: UITextField) -> String { field.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
        do {
            let name = value(voice)
            try QwenSettings.save(enabled: mode.selectedSegmentIndex == 1, voice: name.isEmpty ? "longanhuan_v3.1" : name,
                                  workspace: value(workspace), instruction: value(instruction), key: value(key))
            UserDefaults.standard.set(overrideRead.isOn, forKey: "overrideRead")
            saved?()
            navigationController?.popViewController(animated: true)
        } catch {
            status.text = error.localizedDescription
        }
    }
}
