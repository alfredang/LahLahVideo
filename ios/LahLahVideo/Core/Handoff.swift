import Foundation

// lahlah-edit/1, the hand-off file from the higgsfield-video skill, and SRT captions.
// Same rules as src/lib/handoff.ts. Never rename its fields.

struct Handoff: Decodable {
    struct Shot: Decodable {
        var id: String?; var scene: Int?; var shot: Int?; var src: String?; var duration: Double?
        var trim_in: Double?; var trim_out: Double?; var transition_in: String?; var caption: String?; var voiceover: String?
    }
    struct Audio: Decodable { var src: String?; var start: Double?; var volume: Double?; var type: String? }
    struct Caption: Decodable, Equatable { var start: Double; var end: Double; var text: String }

    var schema: String
    var title: String?; var platform: String?; var aspect: String?; var fps: Double?
    var higgsfield_project: HiggsfieldRef?
    var clips: [Shot]
    var audio: [Audio]?
    var captions: [Caption]?

    static func parse(_ data: Data) throws -> Handoff {
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw LahLahError("This file is not JSON.") }
        guard let schema = json["schema"] as? String, schema.hasPrefix("lahlah-edit/") else {
            throw LahLahError("This is not a LahLah hand-off file (schema should be \"lahlah-edit/1\").")
        }
        guard let h = try? JSONDecoder().decode(Handoff.self, from: data) else { throw LahLahError("This hand-off file has a field LahLah Video cannot read.") }
        guard h.clips.contains(where: { !($0.src ?? "").isEmpty }) else { throw LahLahError("The hand-off file has no clips.") }
        return h
    }

    var canvas: Aspect {
        if let a = aspect.flatMap({ Aspect(rawValue: $0.replacingOccurrences(of: " ", with: "")) }) { return a }
        return platform?.lowercased() == "youtube" ? .wide : .tall
    }

    /// Every distinct source with a guess at its kind.
    var sources: [(src: String, kind: MediaKind)] {
        var seen = Set<String>(), out: [(String, MediaKind)] = []
        for s in clips.compactMap(\.src) where !s.isEmpty && seen.insert(s).inserted {
            out.append((s, s.range(of: #"\.(png|jpe?g|webp|gif)(\?|$)"#, options: [.regularExpression, .caseInsensitive]) != nil ? .image : .video))
        }
        for s in (audio ?? []).compactMap(\.src) where !s.isEmpty && seen.insert(s).inserted { out.append((s, .audio)) }
        return out
    }

    static func transition(_ v: String?) -> TransitionType {
        let s = (v ?? "cut").lowercased()
        let has = { (words: [String]) in words.contains { s.contains($0) } }
        if has(["cross", "fade", "dissolve", "mix"]) && !has(["black", "dip"]) { return .crossfade }
        if has(["slide", "push"]) { return .slide }
        if has(["zoom"]) { return .zoom }
        if has(["wipe"]) { return .wipe }
        if has(["dip", "black"]) { return .dip }
        return .cut
    }

    func project(media: [String: MediaItem]) -> Project {
        let name = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        var p = Project(name: name.isEmpty ? "Higgsfield edit" : name, aspect: canvas)
        if let fps, [24, 25, 30, 50, 60].contains(fps) { p.fps = fps }
        p.higgsfield = higgsfield_project
        p.platform = platform
        var placed: [(id: String, shot: Shot)] = []
        for shot in clips {
            guard let src = shot.src, let m = media[src] else { continue }
            let c = p.addMedia(m, trackId: p.mainTrack.id)
            let inPoint = max(0, shot.trim_in ?? 0)
            let length = m.kind == .image ? Double.infinity : (m.duration > 0 ? m.duration : shot.duration ?? 5)
            var end = shot.trim_out ?? shot.duration.map { inPoint + $0 } ?? length
            if !end.isFinite { end = inPoint + 4 }
            end = min(end, length)
            let t = Handoff.transition(shot.transition_in)
            p.update(c.id) {
                $0.inPoint = m.kind == .image ? 0 : inPoint
                $0.duration = max(minClip, end - inPoint)
                $0.transitionIn = t == .cut ? nil : Transition(type: t, duration: 0.5)
                $0.label = shot.id ?? shot.scene.map { String(format: "S%02d-SH%02d", $0, shot.shot ?? 1) }
            }
            placed.append((c.id, shot))
        }
        for (id, shot) in placed {
            guard let c = p.clip(id), let text = shot.caption?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { continue }
            p.addText(text, at: c.start, duration: c.duration, preset: "tiktok", y: p.aspect == .wide ? -0.32 : -0.3)
        }
        if let captions, !captions.isEmpty {
            for cap in captions where cap.end > cap.start && !cap.text.trimmingCharacters(in: .whitespaces).isEmpty { p.addCaption(cap.start, cap.end, cap.text) }
        } else {
            for (id, shot) in placed {
                if let c = p.clip(id), let vo = shot.voiceover?.trimmingCharacters(in: .whitespacesAndNewlines), !vo.isEmpty { p.addCaption(c.start, c.end, vo) }
            }
        }
        for a in audio ?? [] {
            guard let src = a.src, let m = media[src] else { continue }
            let role: AudioRole = a.type == "music" ? .music : a.type == "vo" ? .vo : .sfx
            let c = p.addMedia(m, trackId: role == .music ? "t_music" : "t_voice", at: max(0, a.start ?? 0))
            p.update(c.id) { $0.volume = clamp(a.volume ?? 1, 0, 2); $0.audioRole = role }
        }
        return p
    }
}

enum SRT {
    static func time(_ s: String) -> Double? {
        let parts = s.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".").split(separator: " ").first?.split(separator: ":") ?? []
        guard parts.count == 3, let h = Double(parts[0]), let m = Double(parts[1]), let sec = Double(parts[2]) else { return nil }
        return h * 3600 + m * 60 + sec
    }

    static func parse(_ text: String) -> [Handoff.Caption] {
        let clean = text.replacingOccurrences(of: "\r", with: "").replacingOccurrences(of: "\u{FEFF}", with: "")
        return clean.components(separatedBy: "\n\n").compactMap { block in
            let lines = block.components(separatedBy: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
            guard let i = lines.firstIndex(where: { $0.contains("-->") }) else { return nil }
            let t = lines[i].components(separatedBy: "-->")
            let body = lines.dropFirst(i + 1).joined(separator: "\n").replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
            guard let a = time(t[0]), let z = time(t[1]), !body.isEmpty else { return nil }
            return Handoff.Caption(start: a, end: z, text: body)
        }
    }

    static func stamp(_ t: Double) -> String {
        let ms = Int((max(0, t) * 1000).rounded())
        return String(format: "%02d:%02d:%02d,%03d", ms / 3_600_000, ms % 3_600_000 / 60_000, ms % 60_000 / 1000, ms % 1000)
    }

    static func write(_ p: Project) -> String {
        let ids = Set(p.tracks.filter { $0.type == .caption }.map(\.id))
        return p.clips.filter { ids.contains($0.trackId) && $0.text != nil }.sorted { $0.start < $1.start }.enumerated()
            .map { "\($0 + 1)\n\(stamp($1.start)) --> \(stamp($1.end))\n\($1.text!.content)\n" }.joined(separator: "\n")
    }
}
