import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

extension UTType { static let lahlah = UTType(exportedAs: "com.tertiaryinfotech.lahlahvideo.project", conformingTo: .json) }

/// The bottom navigation: make a video, find one you made, change settings.
struct HomeView: View {
    enum Tab: Hashable { case create, videos, settings }
    @AppStorage(Appearance.key) private var appearance = Appearance.light
    @State private var tab = Tab.create
    @State private var projects: [Project] = []
    @State private var editor: EditorModel?
    @State private var picks: [PhotosPickerItem] = []
    @State private var importing = false
    @State private var busy: String?
    @State private var message: String?
    @State private var renaming: Project?
    @State private var newName = ""
    @State private var deleting: Project?

    var body: some View {
        TabView(selection: $tab) {
            page("LahLah Video") {
                start
                if !projects.isEmpty {
                    HStack {
                        Text("Your videos").font(.title3.bold())
                        Spacer()
                        if projects.count > recent { Button("See all") { tab = .videos }.accessibilityIdentifier("see-all") }
                    }
                    grid(Array(projects.prefix(recent)))
                }
            }
            .tabItem { Label("Create", systemImage: "plus.square.fill") }.tag(Tab.create)

            page("Videos") {
                if projects.isEmpty {
                    ContentUnavailableView {
                        Label("No videos yet", systemImage: "film.stack")
                    } description: { Text("Videos you make are kept here.") } actions: {
                        Button("Make a video") { tab = .create }.buttonStyle(EmberButton())
                    }
                    .padding(.top, 60)
                } else { grid(projects) }
            }
            .tabItem { Label("Videos", systemImage: "film.stack.fill") }.tag(Tab.videos)

            SettingsView(appearance: $appearance)
                .tabItem { Label("Settings", systemImage: "gearshape.fill") }.tag(Tab.settings)
        }
        .background(WindowAppearance(appearance: appearance))
        .foregroundStyle(Brand.ink)
        .onAppear(perform: launch)
        .onOpenURL { open($0) }
        .onChange(of: picks) { _, items in if !items.isEmpty { Task { await create(items) } } }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.json, .lahlah, .folder]) { if case .success(let u) = $0 { open(u) } }
        .fullScreenCover(item: Binding(get: { editor.map(Opened.init) }, set: { if $0 == nil { editor = nil; reload() } })) { EditorView(model: $0.model) }
        .overlay { if let busy { BusyView(text: busy) } }
        .alert("LahLah Video", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) { Button("OK") {} } message: { Text(message ?? "") }
        .alert("Rename video", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })) {
            TextField("Name", text: $newName)
            Button("Rename") { if var p = renaming, !newName.trimmingCharacters(in: .whitespaces).isEmpty { p.name = newName; try? MediaStore.save(p); reload() } }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Delete this video project?", isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible, presenting: deleting) { p in
            Button("Delete \u{201C}\(p.name)\u{201D}", role: .destructive) { MediaStore.delete(p); reload() }
        } message: { _ in Text("The project and its copied clips are removed from this app. Videos you saved to Photos stay there.") }
    }

    private struct Opened: Identifiable { let model: EditorModel; var id: ObjectIdentifier { ObjectIdentifier(model) } }

    private let recent = 4

    private func page(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
        NavigationStack {
            ScrollView { VStack(alignment: .leading, spacing: 24, content: content).padding(20).frame(maxWidth: 900).frame(maxWidth: .infinity) }
                .background(Brand.back)
                .navigationTitle(title)
        }
    }

    private func grid(_ items: [Project]) -> some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 220), spacing: 14)], spacing: 18) { ForEach(items) { card($0) } }
    }

    private var start: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Cut your clips into a video").font(.title2.bold())
            Text("Pick videos and photos. They land on the timeline in order, ready to trim.").foregroundStyle(Brand.muted)
            PhotosPicker(selection: $picks, selectionBehavior: .ordered, matching: .any(of: [.videos, .images])) {
                Label("New video", systemImage: "plus").frame(maxWidth: .infinity)
            }
            .buttonStyle(EmberButton()).accessibilityIdentifier("new-video")
            HStack(spacing: 10) {
                Button { importing = true } label: { Label("Open file", systemImage: "folder").frame(maxWidth: .infinity) }.accessibilityIdentifier("open-file")
                Button { Task { await demo() } } label: { Label("Try the demo", systemImage: "play.rectangle").frame(maxWidth: .infinity) }.accessibilityIdentifier("demo")
            }
            .font(.subheadline.weight(.medium)).lineLimit(1).minimumScaleFactor(0.7).buttonStyle(.bordered).controlSize(.large)
            Text("Open file reads a LahLah Video project, or a lahlah-edit.json from Claude. If its clips sit beside it, choose the folder.")
                .font(.footnote).foregroundStyle(Brand.muted)
        }
        .padding(18).background(Brand.panel, in: RoundedRectangle(cornerRadius: 16))
    }

    private func card(_ p: Project) -> some View {
        Button { edit(p) } label: {
            VStack(alignment: .leading, spacing: 6) {
                Cover(project: p).frame(height: 170).frame(maxWidth: .infinity).background(.black).clipShape(RoundedRectangle(cornerRadius: 12))
                Text(p.name).font(.subheadline.weight(.semibold)).lineLimit(1)
                Text("\(clock(p.totalDuration)) · \(p.aspect.rawValue)").font(.caption).foregroundStyle(Brand.muted)
            }
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button { newName = p.name; renaming = p } label: { Label("Rename", systemImage: "pencil") }
            Button { var c = p; c.id = uid("prj"); c.name += " copy"; c.touch(); try? MediaStore.save(c); reload() } label: { Label("Duplicate", systemImage: "plus.square.on.square") }
            ShareLink(item: MediaStore.projectURL(p.id)) { Label("Share project file", systemImage: "square.and.arrow.up") }
            Button(role: .destructive) { deleting = p } label: { Label("Delete", systemImage: "trash") }
        }
    }

    private func reload() { projects = MediaStore.list() }
    private func launch() {
        reload()
        #if DEBUG
        if ProcessInfo.processInfo.environment["LAHLAH_DEMO"] != nil, editor == nil { Task { await demo() } }
        #endif
    }
    private func edit(_ p: Project) { editor = EditorModel(p) }

    private func demo() async {
        busy = "Making the demo"
        defer { busy = nil }
        do {
            let p = try await Task.detached { try Demo.project() }.value
            try MediaStore.save(p)
            edit(p)
        } catch { message = error.localizedDescription }
    }

    private func create(_ items: [PhotosPickerItem]) async {
        defer { picks = []; busy = nil }
        let media = await PhotoImport.load(items) { busy = $0 }
        guard !media.isEmpty else { message = "Those items could not be opened."; return }
        let m = EditorModel(Project(name: "Video \(Date().formatted(date: .abbreviated, time: .omitted))"))
        m.add(media)
        m.save()
        editor = m
    }

    private func open(_ url: URL) {
        Task {
            busy = "Opening"
            defer { busy = nil }
            do {
                let p = try await Importer.open(url) { busy = $0 }
                try MediaStore.save(p)
                editor?.close(); edit(p)
            } catch { message = error.localizedDescription }
        }
    }
}

/// Copies picked photos and videos into the app, in the order they were picked.
enum PhotoImport {
    struct Movie: Transferable {
        let url: URL
        static var transferRepresentation: some TransferRepresentation {
            FileRepresentation(importedContentType: .movie) { r in
                let u = MediaStore.newFile(r.file.pathExtension)
                try FileManager.default.copyItem(at: r.file, to: u)
                return Movie(url: u)
            }
        }
    }

    @MainActor static func load(_ items: [PhotosPickerItem], progress: (String) -> Void) async -> [MediaItem] {
        var out: [MediaItem] = []
        for (i, item) in items.enumerated() {
            progress("Adding \(i + 1) of \(items.count)")
            if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
                if let m = try? await item.loadTransferable(type: Movie.self), let media = try? await MediaStore.probe(m.url, name: "Video \(i + 1)") { out.append(media) }
            } else if let d = try? await item.loadTransferable(type: Data.self) {
                let u = MediaStore.newFile(item.supportedContentTypes.first?.preferredFilenameExtension ?? "jpg")
                if (try? d.write(to: u)) != nil, let media = try? await MediaStore.probe(u, name: "Photo \(i + 1)") { out.append(media) }
            }
        }
        return out
    }
}

struct Cover: View {
    let project: Project
    @State private var image: UIImage?
    var body: some View {
        ZStack { if let image { Image(uiImage: image).resizable().scaledToFit() } else { Image(systemName: "film").font(.title).foregroundStyle(.white.opacity(0.5)) } }
            .task(id: project.updatedAt) {
                if let c = project.mainClips.first, let m = project.media(of: c) { image = await MediaStore.thumbnail(m, at: c.inPoint + 0.1, side: 400) }
            }
            .accessibilityHidden(true)
    }
}

struct BusyView: View {
    let text: String
    var body: some View {
        ZStack {
            Color.black.opacity(0.35).ignoresSafeArea()
            VStack(spacing: 12) { ProgressView(); Text(text).font(.subheadline) }.padding(24).background(Brand.panel, in: RoundedRectangle(cornerRadius: 16))
        }
    }
}

struct SettingsView: View {
    @Binding var appearance: Appearance
    private var version: String { Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "" }
    var body: some View {
        NavigationStack {
            List {
                Group {
                    Section("Theme") {
                        Picker("Theme", selection: $appearance) { ForEach(Appearance.allCases) { Text($0.title).tag($0) } }
                            .pickerStyle(.segmented).labelsHidden().accessibilityIdentifier("theme")
                        if appearance == .system { Text("Follows the light or dark setting of this device.").font(.footnote).foregroundStyle(Brand.muted) }
                    }
                    Section("With LahLah Video for Mac and Windows") {
                        Text("Projects use the same file format. Share a project file from its menu, open it on the other device, then use Replace to point each clip at its video.")
                        Link("Get the desktop app", destination: URL(string: "https://github.com/alfredang/LahLahVideo")!).foregroundStyle(Brand.emberInk)
                    }
                    Section("About") {
                        LabeledContent("Version", value: version)
                        Text("Your clips stay on this device. LahLah Video has no account and collects no data.")
                        Link("Privacy policy", destination: URL(string: "https://www.tertiaryinfotech.com/privacy")!).foregroundStyle(Brand.emberInk)
                        Link("Terms", destination: URL(string: "https://www.tertiaryinfotech.com/terms")!).foregroundStyle(Brand.emberInk)
                        Text("Made by Tertiary Infotech Academy Pte Ltd, Singapore.").foregroundStyle(Brand.muted)
                    }
                }
                .listRowBackground(Brand.panel)
            }
            .scrollContentBackground(.hidden).background(Brand.back)
            .navigationTitle("Settings")
        }
    }
}

func clock(_ s: Double, tenths: Bool = false) -> String {
    let t = max(0, s), whole = Int(t)
    let base = String(format: "%d:%02d", whole / 60, whole % 60)
    return tenths ? base + String(format: ".%d", Int((t - Double(whole)) * 10)) : base
}
