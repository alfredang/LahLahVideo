import AVFoundation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct PlayerSurface: UIViewRepresentable {
    let player: AVPlayer
    final class Surface: UIView { override class var layerClass: AnyClass { AVPlayerLayer.self } }
    func makeUIView(context: Context) -> Surface {
        let v = Surface()
        (v.layer as! AVPlayerLayer).player = player
        (v.layer as! AVPlayerLayer).videoGravity = .resizeAspect
        return v
    }
    func updateUIView(_ v: Surface, context: Context) {}
}

struct EditorView: View {
    @State var model: EditorModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var sheet: Panel?
    @State private var picks: [PhotosPickerItem] = []
    @State private var picking: PickFor?
    @State private var importAudio = false
    @State private var importSRT = false
    @State private var dragFrom: Transform?

    enum Panel: String, Identifiable { case text, stickers, looks, transition, adjust, speed, volume, canvas, export; var id: String { rawValue } }
    enum PickFor { case main, overlay, replace }

    var body: some View {
        VStack(spacing: 0) {
            header
            preview
            transport
            TimelineStrip(model: model).frame(minHeight: 150, maxHeight: 250)
            Divider()
            tools
        }
        .background(Brand.back).foregroundStyle(Brand.ink)
        .onAppear { model.open() }
        .onDisappear { model.close() }
        .onChange(of: phase) { _, p in if p != .active { model.pause(); model.save() } }
        .photosPicker(isPresented: Binding(get: { picking != nil && picks.isEmpty }, set: { if !$0 && picks.isEmpty { picking = nil } }), selection: $picks,
                      maxSelectionCount: picking == .replace ? 1 : nil, selectionBehavior: .ordered, matching: .any(of: [.videos, .images]))
        .onChange(of: picks) { _, items in if !items.isEmpty { Task { await add(items) } } }
        .background(Color.clear.fileImporter(isPresented: $importAudio, allowedContentTypes: [.audio]) { r in if case .success(let u) = r { addSound(u) } })
        .background(Color.clear.fileImporter(isPresented: $importSRT, allowedContentTypes: [UTType(filenameExtension: "srt") ?? .plainText, .plainText]) { r in if case .success(let u) = r { addCaptions(u) } })
        .sheet(item: $sheet, onDismiss: { model.commit() }) { p in PanelView(panel: p, model: model) }
        .overlay { if let b = model.busy { BusyView(text: b) } }
        .alert("LahLah Video", isPresented: Binding(get: { model.message != nil }, set: { if !$0 { model.message = nil } })) { Button("OK") {} } message: { Text(model.message ?? "") }
    }

    private var header: some View {
        HStack(spacing: 6) {
            icon("chevron.left", "Back to your videos") { model.close(); dismiss() }.accessibilityIdentifier("back")
            Text(model.project.name).font(.headline).lineLimit(1)
            Spacer()
            icon("arrow.uturn.backward", "Undo") { model.undo() }.disabled(!model.canUndo).accessibilityIdentifier("undo")
            icon("arrow.uturn.forward", "Redo") { model.redo() }.disabled(!model.canRedo)
            Button("Export") { model.pause(); sheet = .export }.font(.subheadline.bold()).foregroundStyle(Brand.onEmber).padding(.horizontal, 14).frame(height: 36)
                .background(Brand.ember, in: Capsule()).disabled(model.project.isEmpty).accessibilityIdentifier("export")
        }
        .padding(.horizontal, 10).frame(height: 52)
    }

    private var preview: some View {
        let c = model.project.canvas
        return GeometryReader { g in
            let s = min(g.size.width / c.width, g.size.height / c.height)
            ZStack {
                PlayerSurface(player: model.player).background(.black)
                if model.project.isEmpty { Text("Add a clip to begin").foregroundStyle(.white.opacity(0.7)) }
            }
            .frame(width: c.width * s, height: c.height * s)
            .contentShape(Rectangle())
            .onTapGesture { model.toggle() }
            .gesture(DragGesture(minimumDistance: 8).onChanged { v in
                guard let sel = model.selected, sel.type != .audio, sel.keyframes?.isEmpty ?? true else { return }
                if dragFrom == nil { dragFrom = sel.transform; model.pause() }
                model.change("place") {
                    $0.transform.x = round3(clamp(dragFrom!.x + v.translation.width / (c.width * s), -1, 1))
                    $0.transform.y = round3(clamp(dragFrom!.y + v.translation.height / (c.height * s), -1, 1))
                }
            }.onEnded { _ in dragFrom = nil; model.commit() })
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .padding(.horizontal, 10)
        .overlay(alignment: .top) {
            if model.missing > 0 {
                Text("\(model.missing) clip\(model.missing == 1 ? "" : "s") not on this device. Select one, then Replace.").font(.caption).padding(8).background(Brand.panel, in: Capsule())
            }
        }
        .accessibilityIdentifier("preview")
    }

    private var transport: some View {
        HStack {
            Text("\(clock(model.time, tenths: true)) / \(clock(model.duration, tenths: true))").font(.footnote.monospacedDigit()).foregroundStyle(Brand.muted).frame(maxWidth: .infinity, alignment: .leading)
            icon(model.playing ? "pause.fill" : "play.fill", model.playing ? "Pause" : "Play") { model.toggle() }.font(.title2).accessibilityIdentifier("play")
            HStack { Spacer(); icon("rectangle.on.rectangle", "Video shape and background") { sheet = .canvas } }.frame(maxWidth: .infinity)
        }
        .padding(.horizontal, 14).frame(height: 48)
    }

    private var tools: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                if let c = model.selected {
                    tool("Split", "scissors") { model.split() }
                    tool("Delete", "trash") { model.deleteSelected() }
                    if c.type == .text { tool("Edit text", "character.cursor.ibeam") { sheet = .text } }
                    if model.project.track(of: c)?.type == .main, model.project.mainClips.first?.id != c.id { tool("Transition", "arrow.left.arrow.right") { sheet = .transition } }
                    if c.type == .video || c.type == .image { tool("Looks", "camera.filters") { sheet = .looks } }
                    if c.type != .audio { tool("Adjust", "slider.horizontal.3") { sheet = .adjust } }
                    if c.type == .video || c.type == .audio { tool("Speed", "speedometer") { sheet = .speed }; tool("Volume", "speaker.wave.2") { sheet = .volume } }
                    tool("Duplicate", "plus.square.on.square") { model.duplicateSelected() }
                    if c.type == .video || c.type == .image { tool("Replace", "arrow.triangle.2.circlepath") { picking = .replace } }
                } else {
                    tool("Add clips", "plus.rectangle.on.rectangle") { picking = .main }
                    tool("Split", "scissors") { model.split() }
                    tool("Text", "textformat") { addText() }
                    tool("Stickers", "face.smiling") { sheet = .stickers }
                    soundMenu
                    tool("Overlay", "pip") { picking = .overlay }
                    tool("Captions", "captions.bubble") { importSRT = true }
                    tool("Shape", "aspectratio") { sheet = .canvas }
                }
            }
            .padding(.horizontal, 10)
        }
        .frame(height: 70).background(Brand.panel)
    }

    private var soundMenu: some View {
        Menu {
            Button("Choose a sound file", systemImage: "folder") { importAudio = true }
            Button("Add the lo-fi loop", systemImage: "music.note") {
                Task { do { let m = try await Task.detached { try Demo.music() }.value; model.add([m]) } catch { model.message = error.localizedDescription } }
            }
        } label: { toolLabel("Sound", "music.note") }
    }

    private func toolLabel(_ title: String, _ image: String) -> some View {
        VStack(spacing: 4) { Image(systemName: image).font(.system(size: 19)).frame(height: 24); Text(title).font(.caption2) }.frame(minWidth: 62, minHeight: 56).contentShape(Rectangle())
    }
    private func tool(_ title: String, _ image: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { toolLabel(title, image) }.buttonStyle(.plain).accessibilityLabel(title).accessibilityIdentifier("tool-\(title)")
    }
    private func icon(_ image: String, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: image).frame(width: 40, height: 44).contentShape(Rectangle()) }.buttonStyle(.plain).accessibilityLabel(label)
    }

    private func addText() {
        var id: String?
        model.edit { id = $0.addText("Your text", at: model.here, y: -0.25).id }
        model.selection = id
        sheet = .text
    }

    private func add(_ items: [PhotosPickerItem]) async {
        let goal = picking
        defer { picks = []; picking = nil; model.busy = nil }
        let media = await PhotoImport.load(items) { model.busy = $0 }
        guard let first = media.first else { model.message = "Those items could not be opened."; return }
        if goal == .replace { model.replaceMedia(first) } else { model.add(media, overlay: goal == .overlay) }
    }
    private func addSound(_ u: URL) {
        Task { do { model.add([try await MediaStore.importFile(u)]) } catch { model.message = error.localizedDescription } }
    }
    private func addCaptions(_ u: URL) {
        let ok = u.startAccessingSecurityScopedResource()
        defer { if ok { u.stopAccessingSecurityScopedResource() } }
        guard let s = try? String(contentsOf: u, encoding: .utf8), case let caps = SRT.parse(s), !caps.isEmpty else { model.message = "That file has no captions LahLah Video can read. Choose an .srt file."; return }
        model.edit { p in for c in caps { p.addCaption(c.start, c.end, c.text) } }
    }
}
