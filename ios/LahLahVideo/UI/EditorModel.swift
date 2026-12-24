import AVFoundation
import Observation
import SwiftUI

@MainActor @Observable
final class EditorModel {
    private(set) var project: Project
    var selection: String?
    var time = 0.0
    /// Where new things go: the frame on screen.
    var here: Double { project.shownFrame(at: time) }
    private(set) var playing = false
    var message: String?
    var busy: String?
    let player = AVPlayer()

    private var undoStack: [Project] = []
    private var redoStack: [Project] = []
    private var lastKey: String?
    @ObservationIgnored private var observer: Any?
    @ObservationIgnored private var build: Task<Void, Never>?
    @ObservationIgnored private var saving: Task<Void, Never>?
    /// While the user scrubs, the player follows the finger instead of driving the playhead.
    @ObservationIgnored var scrubbing = false
    @ObservationIgnored private var seeking = false
    @ObservationIgnored private var nextSeek: Double?

    var canUndo: Bool { !undoStack.isEmpty }
    var canRedo: Bool { !redoStack.isEmpty }
    var selected: Clip? { project.clip(selection) }
    var duration: Double { project.totalDuration }

    init(_ p: Project) {
        project = p
        player.actionAtItemEnd = .pause
    }

    func open() {
        try? AVAudioSession.sharedInstance().setCategory(.playback)
        if observer == nil {
            observer = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 30), queue: .main) { [weak self] t in
                MainActor.assumeIsolated {
                    guard let self, self.playing, !self.scrubbing else { return }
                    self.time = min(t.seconds, self.duration)
                    if self.player.timeControlStatus == .paused || self.time >= self.duration - 0.03 { self.pause() }
                }
            }
        }
        rebuild(now: true)
    }

    func close() {
        pause()
        build?.cancel()
        if let observer { player.removeTimeObserver(observer) }
        observer = nil
        player.replaceCurrentItem(with: nil)
        save()
    }

    // MARK: edits

    /// Every change goes through here. Changes with the same key (a slider drag) undo as one step.
    func edit(_ key: String? = nil, _ change: (inout Project) -> Void) {
        var p = project
        change(&p)
        guard p != project else { return }
        if key == nil || key != lastKey {
            undoStack.append(project)
            if undoStack.count > 60 { undoStack.removeFirst() }
        }
        lastKey = key
        redoStack = []
        apply(p)
    }

    /// Ends a slider or trim drag, so the next one is its own undo step.
    func commit() { lastKey = nil }

    func undo() { if let p = undoStack.popLast() { redoStack.append(project); lastKey = nil; apply(p) } }
    func redo() { if let p = redoStack.popLast() { undoStack.append(project); lastKey = nil; apply(p) } }

    private func apply(_ p: Project) {
        project = p
        if p.clip(selection) == nil { selection = nil }
        time = min(time, duration)
        rebuild()
        saving?.cancel()
        saving = Task { try? await Task.sleep(nanoseconds: 600_000_000); if !Task.isCancelled { save() } }
    }

    func save() {
        do { try MediaStore.save(project) } catch { message = "Could not save this project: \(error.localizedDescription)" }
    }

    private func rebuild(now: Bool = false) {
        build?.cancel()
        let p = project
        build = Task {
            if !now { try? await Task.sleep(nanoseconds: 120_000_000) }
            guard !Task.isCancelled else { return }
            guard !p.isEmpty else { player.replaceCurrentItem(with: nil); return }
            do {
                let r = try await Composer.make(p, short: 540)
                guard !Task.isCancelled else { return }
                let resume = playing
                player.replaceCurrentItem(with: r.playerItem())
                await player.seek(to: Composer.time(time), toleranceBefore: .zero, toleranceAfter: .zero)
                if resume { player.play() }
            } catch { if !Task.isCancelled { message = error.localizedDescription } }
        }
    }

    // MARK: playback

    func toggle() { playing ? pause() : play() }
    func play() {
        guard duration > 0 else { return }
        if time >= duration - 0.05 { time = 0 }
        playing = true
        player.seek(to: Composer.time(time), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            Task { @MainActor in if self?.playing == true { self?.player.play() } }
        }
    }
    func pause() { playing = false; player.pause() }

    func seek(_ t: Double) {
        time = clamp(t, 0, duration)
        nextSeek = time
        guard !seeking else { return }
        runSeek()
    }

    /// One seek at a time: the next starts when the last has drawn, so scrubbing stays live.
    private func runSeek() {
        guard let t = nextSeek else { return }
        nextSeek = nil
        seeking = true
        player.seek(to: Composer.time(min(t, max(0, duration - 0.02))), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            Task { @MainActor in self?.seeking = false; self?.runSeek() }
        }
    }

    // MARK: actions

    func split() {
        guard let c = project.splitTarget(at: here, prefer: selection) else { message = "Move the playhead over a clip to split it."; return }
        var right: String?
        edit { right = $0.split(c.id, at: self.here) }
        if let right { selection = right }
    }
    func deleteSelected() { if let id = selection { edit { $0.remove(id) } } }
    func duplicateSelected() { if let id = selection { var n: String?; edit { n = $0.duplicate(id) }; selection = n ?? id } }
    func change(_ key: String, _ f: (inout Clip) -> Void) { if let id = selection { edit("\(key)-\(id)") { $0.update(id, f) } } }

    func add(_ items: [MediaItem], overlay: Bool = false) {
        guard !items.isEmpty else { return }
        let fresh = project.isEmpty
        edit { p in
            if fresh, let f = items.first(where: { $0.kind != .audio }), let w = f.width, let h = f.height { p.aspect = Project.nearestAspect(w, h) }
            if fresh, let f = items.first(where: { $0.kind == .video })?.fps, f > 1 { p.fps = EditorModel.nearestRate(f) }
            for m in items {
                if m.kind == .audio { p.addMedia(m, at: self.here) }
                else if overlay { p.addMedia(m, trackId: p.ensureTrack(.overlay).id, at: self.here) }
                else { p.addMedia(m) }
            }
        }
        selection = nil
    }

    func replaceMedia(_ m: MediaItem) {
        guard let id = selection else { return }
        edit { p in
            p.media.append(m)
            p.update(id) { c in
                c.mediaId = m.id
                c.type = ClipType(rawValue: m.kind.rawValue)!
                if m.kind != .image, m.duration > 0 {
                    c.inPoint = min(c.inPoint, max(0, m.duration - minClip))
                    c.duration = min(c.duration, (m.duration - c.inPoint) / c.speed)
                }
            }
        }
    }

    static func nearestRate(_ f: Double) -> Double {
        let rates: [Double] = [24, 25, 30, 50, 60]
        return rates.min { (a: Double, b: Double) -> Bool in abs(a - f) < abs(b - f) } ?? 30
    }

    /// Media used on the timeline whose file is not on this phone (a project from another device).
    var missing: Int {
        let used = Set(project.clips.compactMap(\.mediaId))
        let found = project.media.filter { used.contains($0.id) && MediaStore.url(for: $0) != nil }
        return used.count - found.count
    }
}

/// Opens .lahlah projects and lahlah-edit.json hand-offs.
enum Importer {
    static func open(_ url: URL, progress: @escaping @MainActor (String) -> Void) async throws -> Project {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        var file = url
        var folder = url.deletingLastPathComponent()
        if (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true {
            folder = url
            file = url.appendingPathComponent("lahlah-edit.json")
            guard FileManager.default.fileExists(atPath: file.path) else { throw LahLahError("There is no lahlah-edit.json in that folder.") }
        }
        let data = try Data(contentsOf: file)
        if var p = try? JSONDecoder().decode(Project.self, from: data) {
            p.id = uid("prj") // never overwrite a project already on this phone
            p.touch()
            return p
        }
        let h = try Handoff.parse(data)
        var media: [String: MediaItem] = [:], failed: [String] = []
        for (i, s) in h.sources.enumerated() {
            await progress("Getting clip \(i + 1) of \(h.sources.count)")
            do { media[s.src] = try await fetch(s.src, folder: folder) } catch { failed.append((s.src as NSString).lastPathComponent) }
        }
        guard !media.isEmpty else {
            throw LahLahError("None of the clips could be opened. If they sit next to the file, choose the whole folder instead. If they are links, they may have expired.")
        }
        return h.project(media: media)
    }

    private static func fetch(_ src: String, folder: URL) async throws -> MediaItem {
        if let u = URL(string: src), u.scheme == "https" {
            let (tmp, response) = try await URLSession.shared.download(from: u)
            defer { try? FileManager.default.removeItem(at: tmp) }
            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw LahLahError("Download failed.") }
            let ext = u.pathExtension.isEmpty ? ((response.suggestedFilename ?? "") as NSString).pathExtension : u.pathExtension
            let named = tmp.deletingLastPathComponent().appendingPathComponent("\(UUID().uuidString).\(ext.isEmpty ? "mp4" : ext)")
            try FileManager.default.moveItem(at: tmp, to: named)
            defer { try? FileManager.default.removeItem(at: named) }
            return try await MediaStore.importFile(named, name: u.lastPathComponent, origin: "higgsfield")
        }
        return try await MediaStore.importFile(folder.appendingPathComponent(src), origin: "handoff")
    }
}
