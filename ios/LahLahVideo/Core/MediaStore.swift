import AVFoundation
import UIKit

/// Files on the phone: Documents/Projects/<id>.lahlah and Documents/Media/<file>.
/// Media is copied in, so a project keeps working after the original leaves Photos.
enum MediaStore {
    static let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
    static var mediaDir: URL { folder("Media") }
    static var projectsDir: URL { folder("Projects") }

    private static func folder(_ name: String) -> URL {
        let u = documents.appendingPathComponent(name, isDirectory: true)
        try? FileManager.default.createDirectory(at: u, withIntermediateDirectories: true)
        return u
    }

    /// The app container moves between installs, so only the file name is stored.
    static func url(for m: MediaItem) -> URL? {
        guard let path = m.path, !path.isEmpty else { return nil }
        let u = mediaDir.appendingPathComponent((path as NSString).lastPathComponent)
        return FileManager.default.fileExists(atPath: u.path) ? u : nil
    }

    static func newFile(_ ext: String) -> URL { mediaDir.appendingPathComponent("\(uid("m")).\(ext.isEmpty ? "mov" : ext.lowercased())") }

    /// Copies a file into the Media folder and reads its size, length and sound.
    static func importFile(_ source: URL, name: String? = nil, origin: String = "local") async throws -> MediaItem {
        let scoped = source.startAccessingSecurityScopedResource()
        defer { if scoped { source.stopAccessingSecurityScopedResource() } }
        let dest = newFile(source.pathExtension)
        try FileManager.default.copyItem(at: source, to: dest)
        do { return try await probe(dest, name: name ?? source.lastPathComponent, origin: origin) } catch {
            try? FileManager.default.removeItem(at: dest)
            throw error
        }
    }

    static func probe(_ file: URL, name: String, origin: String = "local") async throws -> MediaItem {
        if let src = CGImageSourceCreateWithURL(file as CFURL, nil), CGImageSourceGetCount(src) > 0,
           let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
           let w = props[kCGImagePropertyPixelWidth] as? Double, let h = props[kCGImagePropertyPixelHeight] as? Double {
            let turned = (props[kCGImagePropertyOrientation] as? Int ?? 1) >= 5
            return MediaItem(name: name, kind: .image, path: file.lastPathComponent, width: turned ? h : w, height: turned ? w : h, origin: origin)
        }
        let asset = AVURLAsset(url: file)
        let duration = (try? await asset.load(.duration).seconds) ?? 0
        let audio = (try? await asset.loadTracks(withMediaType: .audio)) ?? []
        if let v = try? await asset.loadTracks(withMediaType: .video).first {
            let (size, transform, fps) = try await v.load(.naturalSize, .preferredTransform, .nominalFrameRate)
            let r = CGRect(origin: .zero, size: size).applying(transform)
            return MediaItem(name: name, kind: .video, path: file.lastPathComponent, duration: round3(duration), width: abs(r.width), height: abs(r.height),
                             hasAudio: !audio.isEmpty, fps: Double(fps), origin: origin)
        }
        guard !audio.isEmpty, duration > 0 else { throw LahLahError("\(name) is not a video, photo or sound this phone can read.") }
        return MediaItem(name: name, kind: .audio, path: file.lastPathComponent, duration: round3(duration), hasAudio: true, origin: origin)
    }

    // MARK: projects

    static func projectURL(_ id: String) -> URL { projectsDir.appendingPathComponent("\(id).lahlah") }

    static func save(_ p: Project) throws {
        let e = JSONEncoder()
        e.outputFormatting = [.prettyPrinted, .sortedKeys]
        try e.encode(p).write(to: projectURL(p.id), options: .atomic)
    }

    static func list() -> [Project] {
        let files = (try? FileManager.default.contentsOfDirectory(at: projectsDir, includingPropertiesForKeys: nil)) ?? []
        return files.filter { $0.pathExtension == "lahlah" }
            .compactMap { try? JSONDecoder().decode(Project.self, from: Data(contentsOf: $0)) }
            .sorted { $0.updatedAt > $1.updatedAt }
    }

    /// Deletes a project and any media no other project uses.
    static func delete(_ p: Project) {
        try? FileManager.default.removeItem(at: projectURL(p.id))
        let used = Set(list().flatMap(\.media).compactMap(\.path))
        for m in p.media where !used.contains(m.path ?? "") { if let u = url(for: m) { try? FileManager.default.removeItem(at: u) } }
    }

    static func thumbnail(_ m: MediaItem, at t: Double = 0, side: CGFloat = 200) async -> UIImage? {
        guard let u = url(for: m) else { return nil }
        switch m.kind {
        case .audio: return nil
        case .image: return loadImage(u, side: side)
        case .video:
            let g = AVAssetImageGenerator(asset: AVURLAsset(url: u))
            g.appliesPreferredTrackTransform = true
            g.maximumSize = CGSize(width: side, height: side)
            g.requestedTimeToleranceBefore = CMTime(seconds: 0.5, preferredTimescale: 600)
            g.requestedTimeToleranceAfter = CMTime(seconds: 0.5, preferredTimescale: 600)
            return (try? await g.image(at: CMTime(seconds: t, preferredTimescale: 600)).image).map(UIImage.init(cgImage:))
        }
    }

    /// Upright and no larger than `side`, so a 48-megapixel photo does not fill memory.
    static func loadImage(_ u: URL, side: CGFloat) -> UIImage? {
        guard let s = CGImageSourceCreateWithURL(u as CFURL, nil) else { return nil }
        let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: side]
        return CGImageSourceCreateThumbnailAtIndex(s, 0, opts as CFDictionary).map(UIImage.init(cgImage:))
    }
}
