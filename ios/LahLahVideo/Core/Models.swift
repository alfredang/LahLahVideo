import Foundation

// The lahlah-project/1 model, field for field the same as src/lib/types.ts, so a .lahlah file
// opens on the desktop and on the phone. Decoding is lenient: optional fields fall back to defaults.

enum MediaKind: String, Codable { case video, image, audio }
enum TrackType: String, Codable { case main, overlay, text, caption, audio }
enum ClipType: String, Codable { case video, image, audio, text, sticker }
enum AudioRole: String, Codable { case music, vo, sfx }

enum TransitionType: String, Codable, CaseIterable {
    case cut, crossfade, slide, zoom, wipe, dip, slideright, slideup, slidedown, wiperight, wipeup, wipedown, circleopen, circleclose, flash
}

enum Aspect: String, Codable, CaseIterable, Identifiable {
    case tall = "9:16", wide = "16:9", square = "1:1", portrait = "4:5"
    var id: String { rawValue }
    var size: CGSize {
        switch self {
        case .tall: return CGSize(width: 1080, height: 1920)
        case .wide: return CGSize(width: 1920, height: 1080)
        case .square: return CGSize(width: 1080, height: 1080)
        case .portrait: return CGSize(width: 1080, height: 1350)
        }
    }
    var hint: String {
        switch self {
        case .tall: return "TikTok, Shorts, Reels"
        case .wide: return "YouTube"
        case .square: return "Square feed post"
        case .portrait: return "Instagram portrait"
        }
    }
}

extension KeyedDecodingContainer {
    func value<T: Decodable>(_ key: Key, _ fallback: T) -> T { ((try? decodeIfPresent(T.self, forKey: key)) ?? nil) ?? fallback }
    func maybe<T: Decodable>(_ key: Key) -> T? { (try? decodeIfPresent(T.self, forKey: key)) ?? nil }
}

struct MediaItem: Codable, Identifiable, Equatable {
    var id: String
    var name: String
    var kind: MediaKind
    /// On the phone: a file name inside the app's Media folder. On the desktop: an absolute path.
    var path: String?
    var url: String = ""
    var duration: Double = 0
    var width: Double?
    var height: Double?
    var hasAudio: Bool?
    var fps: Double?
    var origin: String?

    init(id: String = uid("med"), name: String, kind: MediaKind, path: String? = nil, url: String = "", duration: Double = 0,
         width: Double? = nil, height: Double? = nil, hasAudio: Bool? = nil, fps: Double? = nil, origin: String? = "local") {
        self.id = id; self.name = name; self.kind = kind; self.path = path; self.url = url; self.duration = duration
        self.width = width; self.height = height; self.hasAudio = hasAudio; self.fps = fps; self.origin = origin
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(MediaKind.self, forKey: .kind)
        name = c.value(.name, "Media")
        path = c.maybe(.path); url = c.value(.url, ""); duration = c.value(.duration, 0)
        width = c.maybe(.width); height = c.maybe(.height); hasAudio = c.maybe(.hasAudio); fps = c.maybe(.fps); origin = c.maybe(.origin)
    }
}

struct Track: Codable, Identifiable, Equatable {
    var id: String
    var type: TrackType
    var name: String
    var muted: Bool?
    var hidden: Bool?
    var locked: Bool?
    var volume: Double?
}

struct Marker: Codable, Identifiable, Equatable { var id: String; var t: Double; var color: String; var label: String? }

struct Crop: Codable, Equatable {
    var l = 0.0, t = 0.0, r = 0.0, b = 0.0
}

struct Transform: Codable, Equatable {
    var x = 0.0, y = 0.0, scale = 1.0, rotation = 0.0
    var flipH = false, flipV = false
    var opacity = 1.0
    var crop = Crop()
    init() {}
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        x = c.value(.x, 0); y = c.value(.y, 0); scale = c.value(.scale, 1); rotation = c.value(.rotation, 0)
        flipH = c.value(.flipH, false); flipV = c.value(.flipV, false); opacity = c.value(.opacity, 1); crop = c.value(.crop, Crop())
    }
}

struct Adjust: Codable, Equatable {
    var brightness = 0.0, contrast = 1.0, saturation = 1.0, temperature = 0.0, vignette = 0.0
    var look: String?
    var blur: Double?, sharpen: Double?, grain: Double?, hue: Double?
    var invert: Bool?
    init(brightness: Double = 0, contrast: Double = 1, saturation: Double = 1, temperature: Double = 0, vignette: Double = 0, look: String? = nil) {
        self.brightness = brightness; self.contrast = contrast; self.saturation = saturation
        self.temperature = temperature; self.vignette = vignette; self.look = look
    }
    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        brightness = c.value(.brightness, 0); contrast = c.value(.contrast, 1); saturation = c.value(.saturation, 1)
        temperature = c.value(.temperature, 0); vignette = c.value(.vignette, 0); look = c.maybe(.look)
        blur = c.maybe(.blur); sharpen = c.maybe(.sharpen); grain = c.maybe(.grain); hue = c.maybe(.hue); invert = c.maybe(.invert)
    }
}

struct Keyframe: Codable, Equatable { var t: Double; var x: Double?; var y: Double?; var scale: Double?; var opacity: Double? }

struct TextStyle: Codable, Equatable {
    var content: String
    var preset: String
    var font: String
    var size: Double
    var color: String
    var bg: String?
    var stroke: String?
    var bold: Bool
    var italic: Bool?
    var align: String
}

struct Transition: Codable, Equatable { var type: TransitionType; var duration: Double }

struct Clip: Codable, Identifiable, Equatable {
    var id: String = uid("clip")
    var trackId: String
    var type: ClipType
    var mediaId: String?
    var start: Double
    var inPoint = 0.0
    var duration: Double
    var speed = 1.0
    var volume = 1.0
    var muted = false
    var fadeIn = 0.0
    var fadeOut = 0.0
    var transform = Transform()
    var adjust = Adjust()
    var transitionIn: Transition?
    var keyframes: [Keyframe]?
    var text: TextStyle?
    var sticker: String?
    var audioRole: AudioRole?
    var label: String?

    var end: Double { start + duration }

    init(trackId: String, type: ClipType, start: Double, duration: Double, mediaId: String? = nil) {
        self.trackId = trackId; self.type = type; self.start = start; self.duration = duration; self.mediaId = mediaId
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        trackId = try c.decode(String.self, forKey: .trackId)
        type = try c.decode(ClipType.self, forKey: .type)
        start = try c.decode(Double.self, forKey: .start)
        duration = try c.decode(Double.self, forKey: .duration)
        mediaId = c.maybe(.mediaId); inPoint = c.value(.inPoint, 0); speed = max(0.05, c.value(.speed, 1)); volume = c.value(.volume, 1)
        muted = c.value(.muted, false); fadeIn = c.value(.fadeIn, 0); fadeOut = c.value(.fadeOut, 0)
        transform = c.value(.transform, Transform()); adjust = c.value(.adjust, Adjust())
        transitionIn = c.maybe(.transitionIn); keyframes = c.maybe(.keyframes); text = c.maybe(.text)
        sticker = c.maybe(.sticker); audioRole = c.maybe(.audioRole); label = c.maybe(.label)
    }
}

struct Background: Codable, Equatable { var type = "blur"; var color = "#000000" }
struct HiggsfieldRef: Codable, Equatable { var name: String?; var url: String? }

struct Project: Codable, Identifiable, Equatable {
    static let schemaId = "lahlah-project/1"
    var schema = Project.schemaId
    var id: String = uid("prj")
    var name: String
    var aspect: Aspect
    var fps = 30.0
    var background = Background()
    var ducking = true
    var media: [MediaItem] = []
    var tracks: [Track]
    var clips: [Clip] = []
    var markers: [Marker]?
    var higgsfield: HiggsfieldRef?
    var platform: String?
    var createdAt: Double
    var updatedAt: Double

    init(name: String = "Untitled video", aspect: Aspect = .tall) {
        self.name = name; self.aspect = aspect
        let now = (Date().timeIntervalSince1970 * 1000).rounded()
        createdAt = now; updatedAt = now
        tracks = [
            Track(id: "t_text", type: .text, name: "Text"),
            Track(id: "t_caption", type: .caption, name: "Captions"),
            Track(id: "t_overlay", type: .overlay, name: "Overlay"),
            Track(id: "t_main", type: .main, name: "Main video"),
            Track(id: "t_music", type: .audio, name: "Music"),
            Track(id: "t_voice", type: .audio, name: "Voice-over & SFX"),
        ]
    }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        schema = try c.decode(String.self, forKey: .schema)
        tracks = try c.decode([Track].self, forKey: .tracks)
        clips = try c.decode([Clip].self, forKey: .clips)
        guard schema == Project.schemaId, tracks.contains(where: { $0.type == .main }) else {
            throw LahLahError("This is not a LahLah Video project file.")
        }
        id = c.value(.id, uid("prj")); name = c.value(.name, "Untitled video"); aspect = c.value(.aspect, .tall)
        fps = min(60, max(1, c.value(.fps, 30))); background = c.value(.background, Background()); ducking = c.value(.ducking, true)
        media = c.value(.media, []); markers = c.maybe(.markers); higgsfield = c.maybe(.higgsfield); platform = c.maybe(.platform)
        createdAt = c.value(.createdAt, 0); updatedAt = c.value(.updatedAt, 0)
    }
}

struct LahLahError: LocalizedError {
    let message: String
    init(_ m: String) { message = m }
    var errorDescription: String? { message }
}

func uid(_ prefix: String) -> String { "\(prefix)_\(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(14).lowercased())" }
func round3(_ v: Double) -> Double { (v * 1000).rounded() / 1000 }
func clamp<T: Comparable>(_ v: T, _ lo: T, _ hi: T) -> T { min(hi, max(lo, v)) }
