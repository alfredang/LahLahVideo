import Photos
import SwiftUI

struct PanelView: View {
    let panel: EditorView.Panel
    @Bindable var model: EditorModel
    @Environment(\.dismiss) private var dismiss

    private var title: String {
        switch panel {
        case .text: return "Text"
        case .stickers: return "Stickers"
        case .looks: return "Looks"
        case .transition: return "Transition"
        case .adjust: return "Adjust"
        case .speed: return "Speed"
        case .volume: return "Volume"
        case .canvas: return "Video shape"
        case .export: return "Export"
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView { content.padding(18).frame(maxWidth: 620).frame(maxWidth: .infinity) }
                .background(Brand.panel)
                .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.accessibilityIdentifier("done") } }
        }
        .foregroundStyle(Brand.ink)
        .presentationDetents(panel == .export ? [.medium, .large] : [.height(330), .large])
        .presentationBackgroundInteraction(panel == .export ? .disabled : .enabled(upThrough: .height(330)))
    }

    @ViewBuilder private var content: some View {
        switch panel {
        case .text: TextPanel(model: model)
        case .stickers:
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 52))], spacing: 10) {
                ForEach(stickers, id: \.self) { s in
                    Button { var id: String?; model.edit { id = $0.addSticker(s, at: model.here).id }; model.selection = id; dismiss() } label: { Text(s).font(.system(size: 36)).frame(width: 52, height: 52) }
                }
            }
        case .looks:
            grid(looks.map { ($0.id, $0.name) }, current: model.selected?.adjust.look ?? "none", swatch: { id in Color(UIColor(hex: looks.first { $0.id == id }!.swatch)) }) { id in
                model.change("look-\(id)") { $0.adjust = looks.first { $0.id == id }!.adjust }
            }
        case .transition:
            VStack(alignment: .leading, spacing: 18) {
                grid(TransitionType.allCases.map { ($0.rawValue, transitionName($0)) }, current: model.selected?.transitionIn?.type.rawValue ?? "cut") { id in
                    if let c = model.selection { model.edit { $0.setTransition(c, TransitionType(rawValue: id)!, duration: $0.clip(c)?.transitionIn?.duration ?? 0.5) } }
                }
                if let t = model.selected?.transitionIn { slider("Length", t.duration, 0.1...2, "%.1f s") { v in model.change("tlen") { $0.transitionIn?.duration = v } } }
            }
        case .adjust: adjust
        case .speed:
            VStack(alignment: .leading, spacing: 18) {
                let speed = model.selected?.speed ?? 1
                slider("Speed", speed, 0.25...4, "%.2f×") { v in if let id = model.selection { model.edit("speed-\(id)") { $0.setSpeed(id, v) } } }
                HStack { ForEach([0.5, 1, 1.5, 2, 4], id: \.self) { v in Button("\(v.formatted())×") { if let id = model.selection { model.edit { $0.setSpeed(id, v) } } }.buttonStyle(.bordered) } }
            }
        case .volume:
            VStack(alignment: .leading, spacing: 18) {
                Toggle("Mute", isOn: Binding(get: { model.selected?.muted ?? false }, set: { v in model.change("mute-\(v)") { $0.muted = v } }))
                slider("Volume", model.selected?.volume ?? 1, 0...2, "%.0f%%", scale: 100) { v in model.change("vol") { $0.volume = v } }
                fades
            }
        case .canvas: canvas
        case .export: ExportPanel(model: model)
        }
    }

    private var fades: some View {
        let most = min(3, (model.selected?.duration ?? 2) / 2)
        return Group {
            slider("Fade in", model.selected?.fadeIn ?? 0, 0...most, "%.1f s") { v in model.change("fin") { $0.fadeIn = v } }
            slider("Fade out", model.selected?.fadeOut ?? 0, 0...most, "%.1f s") { v in model.change("fout") { $0.fadeOut = v } }
        }
    }

    private var adjust: some View {
        VStack(alignment: .leading, spacing: 16) {
            let c = model.selected
            let picture = c?.type == .video || c?.type == .image
            slider("Size", c?.transform.scale ?? 1, 0.1...4, "%.0f%%", scale: 100) { v in model.change("scale") { $0.transform.scale = v; $0.keyframes = nil } }
            slider("Rotate", c?.transform.rotation ?? 0, -180...180, "%.0f°") { v in model.change("rot") { $0.transform.rotation = v } }
            slider("Opacity", c?.transform.opacity ?? 1, 0...1, "%.0f%%", scale: 100) { v in model.change("op") { $0.transform.opacity = v } }
            if picture {
                HStack {
                    Button("Flip", systemImage: "arrow.left.and.right") { model.change("flip-\(UUID())") { $0.transform.flipH.toggle() } }
                    Button("Slow zoom", systemImage: "plus.magnifyingglass") { model.change("zoom-\(UUID())") { let s = $0.transform.scale; $0.keyframes = $0.keyframes?.isEmpty == false ? nil : [Keyframe(t: 0, scale: s), Keyframe(t: $0.duration, scale: s * 1.2)] } }
                    Button("Fill", systemImage: "arrow.up.left.and.arrow.down.right") { fill() }
                }.buttonStyle(.bordered)
                slider("Brightness", c?.adjust.brightness ?? 0, -1...1, "%.0f", scale: 100) { v in model.change("br") { $0.adjust.brightness = v } }
                slider("Contrast", c?.adjust.contrast ?? 1, 0...2, "%.0f%%", scale: 100) { v in model.change("co") { $0.adjust.contrast = v } }
                slider("Colour", c?.adjust.saturation ?? 1, 0...3, "%.0f%%", scale: 100) { v in model.change("sa") { $0.adjust.saturation = v } }
                slider("Warmth", c?.adjust.temperature ?? 0, -1...1, "%.0f", scale: 100) { v in model.change("te") { $0.adjust.temperature = v } }
                slider("Dark edges", c?.adjust.vignette ?? 0, 0...1, "%.0f%%", scale: 100) { v in model.change("vi") { $0.adjust.vignette = v } }
                slider("Blur", c?.adjust.blur ?? 0, 0...1, "%.0f%%", scale: 100) { v in model.change("bl") { $0.adjust.blur = v } }
            }
            fades
        }
    }

    private func fill() {
        guard let c = model.selected, let m = model.project.media(of: c), let w = m.width, let h = m.height, w > 0, h > 0 else { return }
        let a = w / h, canvas = Double(model.project.canvas.width / model.project.canvas.height)
        model.change("fill-\(UUID())") { $0.transform.x = 0; $0.transform.y = 0; $0.transform.scale = round3(max(a / canvas, canvas / a)); $0.keyframes = nil }
    }

    private var canvas: some View {
        VStack(alignment: .leading, spacing: 18) {
            grid(Aspect.allCases.map { ($0.rawValue, "\($0.rawValue)  \($0.hint)") }, current: model.project.aspect.rawValue, wide: true) { id in model.edit { $0.aspect = Aspect(rawValue: id)! } }
            Text("Behind clips that do not fill the screen").font(.subheadline.bold())
            HStack(spacing: 12) {
                Button("Blurred copy") { model.edit { $0.background = Background(type: "blur", color: $0.background.color) } }.buttonStyle(.bordered)
                    .overlay(RoundedRectangle(cornerRadius: 8).stroke(model.project.background.type == "blur" ? Brand.ember : .clear, lineWidth: 2))
                ForEach(["#000000", "#ffffff", "#e8743b", "#28507a", "#1b8a7a"], id: \.self) { h in
                    Button { model.edit { $0.background = Background(type: "color", color: h) } } label: {
                        Circle().fill(Color(UIColor(hex: h))).frame(width: 32, height: 32).overlay(Circle().stroke(model.project.background.type != "blur" && model.project.background.color == h ? Brand.ember : Brand.line, lineWidth: 2.5))
                    }.accessibilityLabel("Background colour \(h)")
                }
            }
            Toggle("Lower music under voice-over", isOn: Binding(get: { model.project.ducking }, set: { v in model.edit { $0.ducking = v } }))
        }
    }

    private func grid(_ items: [(String, String)], current: String, wide: Bool = false, swatch: ((String) -> Color)? = nil, pick: @escaping (String) -> Void) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: wide ? 240 : 100), spacing: 10)], spacing: 10) {
            ForEach(items, id: \.0) { id, name in
                Button { pick(id) } label: {
                    HStack(spacing: 8) {
                        if let swatch { Circle().fill(swatch(id)).frame(width: 18, height: 18) }
                        Text(name).font(.footnote.weight(.medium)).lineLimit(1).minimumScaleFactor(0.8)
                    }
                    .frame(maxWidth: .infinity, minHeight: 44).background(Brand.back, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(current == id ? Brand.ember : .clear, lineWidth: 2.5))
                }
                .buttonStyle(.plain).accessibilityAddTraits(current == id ? .isSelected : [])
            }
        }
    }

    private func slider(_ name: String, _ value: Double, _ range: ClosedRange<Double>, _ format: String, scale: Double = 1, set: @escaping (Double) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack { Text(name); Spacer(); Text(String(format: format, value * scale)).monospacedDigit().foregroundStyle(Brand.muted) }.font(.subheadline)
            Slider(value: Binding(get: { clamp(value, range.lowerBound, range.upperBound) }, set: { set(round3($0)) }), in: range) { editing in if !editing { model.commit() } }
                .tint(Brand.ember).accessibilityLabel(name)
        }
    }

    private func transitionName(_ t: TransitionType) -> String {
        switch t {
        case .cut: return "None"
        case .crossfade: return "Crossfade"
        case .slide: return "Slide left"
        case .slideright: return "Slide right"
        case .slideup: return "Slide up"
        case .slidedown: return "Slide down"
        case .zoom: return "Zoom"
        case .wipe: return "Wipe left"
        case .wiperight: return "Wipe right"
        case .wipeup: return "Wipe up"
        case .wipedown: return "Wipe down"
        case .dip: return "Dip to black"
        case .flash: return "Flash"
        case .circleopen: return "Circle open"
        case .circleclose: return "Circle close"
        }
    }
}

struct TextPanel: View {
    @Bindable var model: EditorModel
    @FocusState private var typing: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            TextField("Your text", text: Binding(get: { model.selected?.text?.content ?? "" }, set: { v in model.change("text") { $0.text?.content = v } }), axis: .vertical)
                .lineLimit(1...4).padding(12).background(Brand.back, in: RoundedRectangle(cornerRadius: 10)).focused($typing).accessibilityIdentifier("text-field")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), spacing: 10)], spacing: 10) {
                ForEach(TextPreset.all, id: \.id) { p in
                    Button { model.change("preset-\(p.id)") { $0.text = TextPreset.style($0.text?.content ?? "", p.id) } } label: {
                        Text(p.name).font(.footnote.weight(.medium)).frame(maxWidth: .infinity, minHeight: 44).background(Brand.back, in: RoundedRectangle(cornerRadius: 10))
                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(model.selected?.text?.preset == p.id ? Brand.ember : .clear, lineWidth: 2.5))
                    }.buttonStyle(.plain)
                }
            }
            HStack(spacing: 12) {
                ForEach(["#ffffff", "#111111", "#ffd400", "#e8743b", "#33f6ff", "#ff4f8b"], id: \.self) { h in
                    Button { model.change("colour-\(h)") { $0.text?.color = h } } label: {
                        Circle().fill(Color(UIColor(hex: h))).frame(width: 32, height: 32).overlay(Circle().stroke(model.selected?.text?.color == h ? Brand.ember : Brand.line, lineWidth: 2.5))
                    }.accessibilityLabel("Text colour \(h)")
                }
            }
            Text("Drag the text on the video to place it. Size is under Adjust.").font(.footnote).foregroundStyle(Brand.muted)
        }
    }
}

struct ExportPanel: View {
    @Bindable var model: EditorModel
    @State private var short: CGFloat = 1080
    @State private var progress: Double?
    @State private var file: URL?
    @State private var saved = false
    @State private var error: String?
    @State private var job: Task<Void, Never>?

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            if let file {
                Label("Your video is ready", systemImage: "checkmark.circle.fill").font(.headline).accessibilityIdentifier("export-done")
                Button { Task { await save(file) } } label: { Label(saved ? "Saved to Photos" : "Save to Photos", systemImage: saved ? "checkmark" : "square.and.arrow.down").frame(maxWidth: .infinity) }
                    .buttonStyle(EmberButton()).disabled(saved).accessibilityIdentifier("save-photos")
                ShareLink(item: file) { Label("Share to TikTok, YouTube, Instagram and more", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity, minHeight: 32) }.buttonStyle(.bordered)
                Button("Export again") { self.file = nil; saved = false }
            } else if let progress {
                ProgressView(value: progress) { Text("Making your video") } currentValueLabel: { Text("\(Int(progress * 100))%") }.tint(Brand.ember)
                Text("Keep LahLah Video open until it finishes.").font(.footnote).foregroundStyle(Brand.muted)
                Button("Cancel", role: .cancel) { job?.cancel() }.buttonStyle(.bordered)
            } else {
                Picker("Quality", selection: $short) { Text("720p").tag(CGFloat(720)); Text("1080p").tag(CGFloat(1080)); Text("4K").tag(CGFloat(2160)) }.pickerStyle(.segmented)
                let s = Composer.size(model.project, short: short)
                Text("\(Int(s.width)) × \(Int(s.height)), \(model.project.fps.formatted()) frames a second, \(clock(model.duration)) long").font(.subheadline).foregroundStyle(Brand.muted)
                Button { start() } label: { Label("Export video", systemImage: "film").frame(maxWidth: .infinity) }.buttonStyle(EmberButton()).accessibilityIdentifier("start-export")
            }
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
        }
        .interactiveDismissDisabled(progress != nil)
        .onDisappear { job?.cancel() }
    }

    private func start() {
        error = nil; progress = 0
        UIApplication.shared.isIdleTimerDisabled = true
        let p = model.project
        let name = p.name.components(separatedBy: CharacterSet(charactersIn: "/\\:*?\"<>|")).joined(separator: "-")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(name.isEmpty ? "Video" : name).mp4")
        job = Task {
            defer { UIApplication.shared.isIdleTimerDisabled = false; progress = nil }
            do { try await Composer.export(p, short: short, fps: p.fps, to: url) { if progress != nil { progress = $0 } }; file = url }
            catch is CancellationError {} catch { self.error = error.localizedDescription }
        }
    }

    private func save(_ url: URL) async {
        guard await PHPhotoLibrary.requestAuthorization(for: .addOnly) == .authorized else { error = "Allow LahLah Video to add to Photos in Settings, or use Share."; return }
        do { try await PHPhotoLibrary.shared().performChanges { PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: url) }; saved = true } catch { self.error = error.localizedDescription }
    }
}
