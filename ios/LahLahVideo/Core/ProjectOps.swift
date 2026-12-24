import Foundation

// Timeline rules, ported from src/lib/project.ts. The main track is magnetic: its clips sit end to
// end and overlap only by their transition. Keep the two in step (ProjectOpsTests mirrors the web tests).

let minClip = 0.1
let imageDefault = 4.0

extension Project {
    var mainTrack: Track { tracks.first { $0.type == .main }! }
    var totalDuration: Double { clips.map(\.end).max() ?? 0 }
    var canvas: CGSize { aspect.size }
    var mainClips: [Clip] { clips(on: mainTrack.id) }
    var isEmpty: Bool { clips.isEmpty }

    func clips(on trackId: String) -> [Clip] { clips.filter { $0.trackId == trackId }.sorted { $0.start < $1.start } }
    func clip(_ id: String?) -> Clip? { clips.first { $0.id == id } }
    func track(of c: Clip) -> Track? { tracks.first { $0.id == c.trackId } }
    func media(of c: Clip) -> MediaItem? { c.mediaId.flatMap { id in media.first { $0.id == id } } }
    func firstTrack(_ type: TrackType) -> Track? { tracks.first { $0.type == type } }
    func trackEnd(_ id: String) -> Double { clips(on: id).map(\.end).max() ?? 0 }

    static func transitionLength(_ prev: Clip?, _ c: Clip) -> Double {
        guard let prev, let t = c.transitionIn, t.type != .cut else { return 0 }
        let most = min(prev.duration, c.duration) / 2
        return round3(clamp(t.duration, 0.1, max(0.1, most)))
    }

    mutating func layoutMain() {
        var prev: Clip?
        var end = 0.0
        for c in mainClips {
            let d = Project.transitionLength(prev, c)
            let start = prev == nil ? 0 : round3(end - d)
            if let i = clips.firstIndex(where: { $0.id == c.id }) { clips[i].start = start }
            end = start + c.duration
            prev = c
        }
    }

    mutating func touch() {
        layoutMain()
        updatedAt = (Date().timeIntervalSince1970 * 1000).rounded()
    }

    mutating func ensureTrack(_ type: TrackType) -> Track {
        if let t = firstTrack(type) { return t }
        let names: [TrackType: String] = [.main: "Main", .overlay: "Overlay", .text: "Text", .caption: "Captions", .audio: "Audio"]
        let t = Track(id: uid("trk"), type: type, name: names[type]!)
        tracks.insert(t, at: type == .audio ? tracks.count : 0)
        return t
    }

    @discardableResult
    mutating func addMedia(_ m: MediaItem, trackId: String? = nil, at: Double? = nil) -> Clip {
        if !media.contains(where: { $0.id == m.id }) { media.append(m) }
        let tid = trackId ?? (m.kind == .audio ? ensureTrack(.audio).id : mainTrack.id)
        let track = tracks.first { $0.id == tid }!
        let duration = m.kind == .image ? imageDefault : max(minClip, m.duration > 0 ? m.duration : imageDefault)
        let start = track.type == .main ? trackEnd(tid) + 0.001 : (at ?? trackEnd(tid))
        var c = Clip(trackId: tid, type: ClipType(rawValue: m.kind.rawValue)!, start: start, duration: duration, mediaId: m.id)
        if m.kind == .audio { c.audioRole = m.origin == "recording" ? .vo : (track.name.lowercased().contains("music") ? .music : .sfx) }
        if track.type == .overlay { c.transform.scale = 0.5 }
        clips.append(c)
        touch()
        return clip(c.id)!
    }

    @discardableResult
    mutating func addText(_ content: String, at: Double, duration: Double = 3, preset: String = "clean", y: Double? = nil) -> Clip {
        var c = Clip(trackId: ensureTrack(.text).id, type: .text, start: max(0, at), duration: duration)
        c.text = TextPreset.style(content, preset)
        if let y { c.transform.y = y }
        clips.append(c); touch()
        return c
    }

    @discardableResult
    mutating func addSticker(_ emoji: String, at: Double) -> Clip {
        var c = Clip(trackId: ensureTrack(.overlay).id, type: .sticker, start: max(0, at), duration: 3)
        c.sticker = emoji
        c.transform.y = 0.05
        clips.append(c); touch()
        return c
    }

    @discardableResult
    mutating func addCaption(_ start: Double, _ end: Double, _ text: String) -> Clip {
        var c = Clip(trackId: ensureTrack(.caption).id, type: .text, start: round3(start), duration: round3(max(minClip, end - start)))
        c.text = TextPreset.style(text, "caption")
        c.transform.y = aspect == .wide ? 0.38 : 0.28
        clips.append(c); touch()
        return c
    }

    mutating func update(_ id: String, _ change: (inout Clip) -> Void) {
        guard let i = clips.firstIndex(where: { $0.id == id }) else { return }
        change(&clips[i])
        touch()
    }

    mutating func remove(_ id: String) {
        clips.removeAll { $0.id == id }
        touch()
    }

    /// Splits a clip at timeline time t; returns the id of the right-hand part.
    @discardableResult
    mutating func split(_ id: String, at t: Double) -> String? {
        guard let i = clips.firstIndex(where: { $0.id == id }) else { return nil }
        let c = clips[i]
        guard t > c.start + minClip / 2, t < c.end - minClip / 2 else { return nil }
        let leftDur = round3(t - c.start)
        var left = c, right = c
        left.duration = leftDur
        left.fadeOut = 0
        left.keyframes = c.keyframes?.filter { $0.t <= leftDur }
        right.id = uid("clip")
        right.start = round3(t)
        right.inPoint = c.type == .video || c.type == .audio ? round3(c.inPoint + leftDur * c.speed) : c.inPoint
        right.duration = round3(c.duration - leftDur)
        right.transitionIn = nil
        right.fadeIn = 0
        right.keyframes = c.keyframes?.filter { $0.t > leftDur }.map { var k = $0; k.t = round3(k.t - leftDur); return k }
        clips.replaceSubrange(i...i, with: [left, right])
        touch()
        return right.id
    }

    /// The clip a split would cut: the selected one if it is under the playhead, else the main clip.
    /// The start of the video frame on screen when the playhead is at [t]. The player shows the frame at or before the
    /// playhead, so anything added at the exact playhead time would be missing from the picture the user is looking at.
    func shownFrame(at t: Double) -> Double { (t * fps + 1e-3).rounded(.down) / fps }

    func splitTarget(at t: Double, prefer: String?) -> Clip? {
        let under = { (c: Clip) in c.start < t && c.end > t }
        if let c = clip(prefer), under(c) { return c }
        return mainClips.first(where: under) ?? clips.first(where: under)
    }

    @discardableResult
    mutating func duplicate(_ id: String) -> String? {
        guard let c = clip(id) else { return nil }
        var copy = c
        copy.id = uid("clip")
        copy.start = c.end
        if track(of: c)?.type == .main {
            copy.start += 0.0005
            for i in clips.indices where clips[i].trackId == c.trackId && clips[i].start > c.start { clips[i].start += c.duration }
        }
        clips.append(copy)
        touch()
        return copy.id
    }

    func sourceLimit(_ c: Clip) -> Double {
        guard let m = media(of: c), m.kind != .image, m.duration > 0 else { return .infinity }
        return m.duration
    }

    enum Edge { case start, end }

    mutating func trim(_ id: String, _ edge: Edge, by dt: Double) {
        guard let c = clip(id) else { return }
        let limit = sourceLimit(c)
        let timed = c.type == .video || c.type == .audio
        update(id) { c in
            switch edge {
            case .start:
                var d = timed ? max(dt, -c.inPoint / c.speed) : max(dt, -c.start)
                d = min(d, c.duration - minClip)
                c.start = round3(max(0, c.start + d))
                if timed { c.inPoint = round3(c.inPoint + d * c.speed) }
                c.duration = round3(c.duration - d)
            case .end:
                var dur = c.duration + dt
                if limit.isFinite { dur = min(dur, (limit - c.inPoint) / c.speed) }
                c.duration = round3(max(minClip, dur))
            }
        }
    }

    mutating func setSpeed(_ id: String, _ speed: Double) {
        guard let c = clip(id) else { return }
        let limit = sourceLimit(c)
        update(id) { c in
            let s = round3(clamp(speed, 0.25, 4))
            var duration = c.duration * c.speed / s
            if limit.isFinite { duration = min(duration, (limit - c.inPoint) / s) }
            c.speed = s
            c.duration = round3(max(minClip, duration))
        }
    }

    /// Main track: reorder by drop position. Other tracks: move freely.
    mutating func move(_ id: String, to start: Double) {
        guard let c = clip(id), let t = track(of: c) else { return }
        guard t.type == .main else { return update(id) { $0.start = round3(max(0, start)) } }
        var order = mainClips.filter { $0.id != id }
        let idx = order.firstIndex { start < $0.start + $0.duration / 2 } ?? order.count
        order.insert(c, at: idx)
        for (i, x) in order.enumerated() { clips[clips.firstIndex { $0.id == x.id }!].start = Double(i) * 1000 }
        touch()
    }

    mutating func setTransition(_ id: String, _ type: TransitionType, duration: Double = 0.5) {
        update(id) { $0.transitionIn = type == .cut ? nil : Transition(type: type, duration: duration) }
    }

    static func nearestAspect(_ w: Double, _ h: Double) -> Aspect {
        guard w > 0, h > 0 else { return .tall }
        func off(_ a: Aspect) -> Double { abs(log(w / h / (a.size.width / a.size.height))) }
        return Aspect.allCases.min { off($0) < off($1) }!
    }
}

// MARK: - Keyframes and fades, shared by preview and export

struct VisualState: Equatable { var x: Double, y: Double, scale: Double, opacity: Double }

extension Clip {
    func visual(at local: Double) -> VisualState {
        func value(_ get: (Keyframe) -> Double?, _ base: Double) -> Double {
            let pts = (keyframes ?? []).compactMap { k in get(k).map { (k.t, $0) } }.sorted { $0.0 < $1.0 }
            guard let first = pts.first, let last = pts.last else { return base }
            if local <= first.0 { return first.1 }
            if local >= last.0 { return last.1 }
            for (a, b) in zip(pts, pts.dropFirst()) where local >= a.0 && local <= b.0 {
                let f = b.0 == a.0 ? 0 : (local - a.0) / (b.0 - a.0)
                return a.1 + (b.1 - a.1) * f
            }
            return base
        }
        return VisualState(x: value({ $0.x }, transform.x), y: value({ $0.y }, transform.y),
                           scale: value({ $0.scale }, transform.scale), opacity: value({ $0.opacity }, transform.opacity))
    }

    func fade(at local: Double) -> Double {
        var f = 1.0
        if fadeIn > 0, local < fadeIn { f = min(f, local / fadeIn) }
        if fadeOut > 0, local > duration - fadeOut { f = min(f, (duration - local) / fadeOut) }
        return clamp(f, 0, 1)
    }
}

// MARK: - Presets

enum TextPreset {
    static let all: [(id: String, name: String)] = [
        ("clean", "Clean white"), ("tiktok", "Bold caption"), ("boxed", "Boxed label"), ("yellow", "Yellow pop"),
        ("neon", "Neon night"), ("headline", "Big headline"), ("lowerthird", "Lower third"),
    ]

    static func style(_ content: String, _ preset: String) -> TextStyle {
        func s(_ font: String, _ size: Double, _ color: String, bg: String? = nil, stroke: String? = nil, bold: Bool = true, align: String = "center") -> TextStyle {
            TextStyle(content: content, preset: preset, font: font, size: size, color: color, bg: bg, stroke: stroke, bold: bold, italic: nil, align: align)
        }
        switch preset {
        case "tiktok": return s("Arial Black, Arial, sans-serif", 84, "#ffffff", stroke: "#000000")
        case "boxed": return s("Inter, Arial, sans-serif", 64, "#111111", bg: "#ffffff")
        case "yellow": return s("Arial Black, Arial, sans-serif", 76, "#ffd400", stroke: "#000000")
        case "neon": return s("Trebuchet MS, Arial, sans-serif", 80, "#33f6ff", stroke: "#ff2bd6")
        case "headline": return s("Georgia, serif", 110, "#ffffff", stroke: "#000000")
        case "lowerthird": return s("Inter, Arial, sans-serif", 54, "#ffffff", bg: "#000000b3", bold: false, align: "left")
        case "caption": return s("Arial, sans-serif", 60, "#ffffff", stroke: "#000000")
        default: return s("Inter, Arial, sans-serif", 72, "#ffffff", stroke: "#000000")
        }
    }
}

struct Look: Identifiable { let id: String; let name: String; let adjust: Adjust; let swatch: String }

let looks: [Look] = [
    Look(id: "none", name: "Original", adjust: Adjust(), swatch: "#8a8f98"),
    Look(id: "kopi-warm", name: "Kopi Warm", adjust: Adjust(brightness: 0.02, contrast: 1.05, saturation: 1.15, temperature: 0.45, vignette: 0.15, look: "kopi-warm"), swatch: "#b5783a"),
    Look(id: "shiok-pop", name: "Shiok Pop", adjust: Adjust(brightness: 0.03, contrast: 1.2, saturation: 1.55, temperature: 0.05, look: "shiok-pop"), swatch: "#ff4f8b"),
    Look(id: "noir", name: "Noir", adjust: Adjust(contrast: 1.35, saturation: 0, vignette: 0.35, look: "noir"), swatch: "#222222"),
    Look(id: "vintage", name: "Vintage", adjust: Adjust(brightness: 0.02, contrast: 0.9, saturation: 0.7, temperature: 0.35, vignette: 0.5, look: "vintage"), swatch: "#c9a66b"),
    Look(id: "cool-night", name: "Cool Night", adjust: Adjust(brightness: -0.05, contrast: 1.1, saturation: 0.9, temperature: -0.55, vignette: 0.25, look: "cool-night"), swatch: "#3a6df0"),
    Look(id: "soft-film", name: "Soft Film", adjust: Adjust(brightness: 0.05, contrast: 0.85, saturation: 0.9, temperature: 0.1, vignette: 0.1, look: "soft-film"), swatch: "#d9c7b8"),
    Look(id: "golden-hour", name: "Golden Hour", adjust: Adjust(brightness: 0.05, contrast: 1.05, saturation: 1.25, temperature: 0.7, vignette: 0.2, look: "golden-hour"), swatch: "#ffb02e"),
]

let stickers = ["🔥", "😂", "😍", "👍", "👏", "🎉", "💯", "✨", "❤️", "😮", "🤯", "🙌", "💰", "☕", "🌧️", "⭐", "✅", "❌", "👉", "📌", "🎬", "📈", "🪙", "🇸🇬"]
