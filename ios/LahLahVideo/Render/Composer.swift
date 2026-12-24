import AVFoundation
import CoreImage
import UIKit

/// A project turned into something AVPlayer can play and AVAssetExportSession can write.
struct Rendition {
    let asset: AVComposition
    let video: AVVideoComposition
    let audio: AVAudioMix
    let duration: Double

    func playerItem() -> AVPlayerItem {
        let item = AVPlayerItem(asset: asset)
        item.videoComposition = video
        item.audioMix = audio
        item.audioTimePitchAlgorithm = .spectral
        return item
    }
}

final class LahLahInstruction: NSObject, AVVideoCompositionInstructionProtocol {
    let timeRange: CMTimeRange
    let enablePostProcessing = false
    let containsTweening = true
    let requiredSourceTrackIDs: [NSValue]?
    let passthroughTrackID = kCMPersistentTrackID_Invalid
    let painter: FramePainter
    /// Clip id -> composition track and the turn that makes its frames upright.
    let sources: [String: (track: CMPersistentTrackID, turn: CGAffineTransform)]

    init(range: CMTimeRange, tracks: Set<CMPersistentTrackID>, painter: FramePainter, sources: [String: (track: CMPersistentTrackID, turn: CGAffineTransform)]) {
        timeRange = range
        requiredSourceTrackIDs = tracks.sorted().map { NSNumber(value: $0) }
        self.painter = painter
        self.sources = sources
    }
}

final class LahLahCompositor: NSObject, AVVideoCompositing {
    // No colour management inside Core Image: the numbers behave like FFmpeg's eq on BT.709 video.
    private let context = CIContext(options: [.workingColorSpace: NSNull(), .outputColorSpace: NSNull(), .cacheIntermediates: false])
    private let queue = DispatchQueue(label: "lahlah.compositor", qos: .userInitiated)
    private let lock = NSLock()
    private var generation = 0

    let sourcePixelBufferAttributes: [String: any Sendable]? = [kCVPixelBufferPixelFormatTypeKey as String: [kCVPixelFormatType_32BGRA], kCVPixelBufferMetalCompatibilityKey as String: true]
    let requiredPixelBufferAttributesForRenderContext: [String: any Sendable] = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferMetalCompatibilityKey as String: true]

    func renderContextChanged(_ newRenderContext: AVVideoCompositionRenderContext) {}

    func cancelAllPendingVideoCompositionRequests() {
        lock.lock(); generation += 1; lock.unlock()
    }

    func startRequest(_ request: AVAsynchronousVideoCompositionRequest) {
        lock.lock(); let mine = generation; lock.unlock()
        queue.async { [self] in
            lock.lock(); let stale = mine != generation; lock.unlock()
            if stale { return request.finishCancelledRequest() }
            autoreleasepool {
                guard let ins = request.videoCompositionInstruction as? LahLahInstruction, let out = request.renderContext.newPixelBuffer() else {
                    return request.finish(with: LahLahError("Could not draw this frame."))
                }
                let image = ins.painter.frame(at: request.compositionTime.seconds) { clip in
                    guard let s = ins.sources[clip.id], let buf = request.sourceFrame(byTrackID: s.track) else { return nil }
                    return LahLahCompositor.upright(CIImage(cvPixelBuffer: buf, options: [.colorSpace: NSNull()]), s.turn)
                }
                context.render(image, to: out, bounds: CGRect(origin: .zero, size: ins.painter.size), colorSpace: nil)
                request.finish(withComposedVideoFrame: out)
            }
        }
    }

    static func upright(_ i: CIImage, _ turn: CGAffineTransform) -> CIImage {
        guard !turn.isIdentity else { return i }
        let flip = CGAffineTransform(scaleX: 1, y: -1)
        let r = i.transformed(by: flip.concatenating(turn).concatenating(flip))
        return r.transformed(by: CGAffineTransform(translationX: -r.extent.minX, y: -r.extent.minY))
    }
}

enum Composer {
    static let scale: CMTimeScale = 6000
    static func time(_ s: Double) -> CMTime { CMTime(value: CMTimeValue((s * Double(scale)).rounded()), timescale: scale) }

    /// Even output size; `short` is the shorter side in pixels (720, 1080 or 2160).
    static func size(_ p: Project, short: CGFloat) -> CGSize {
        let c = p.canvas, f = short / min(c.width, c.height)
        return CGSize(width: max(2, (c.width * f / 2).rounded() * 2), height: max(2, (c.height * f / 2).rounded() * 2))
    }

    static func make(_ p: Project, short: CGFloat, fps: Double? = nil) async throws -> Rendition {
        let total = p.totalDuration
        guard total > 0 else { throw LahLahError("The timeline is empty. Add a clip first.") }
        let comp = AVMutableComposition()
        let size = size(p, short: short)
        let painter = FramePainter(project: p, size: size)

        // AVFoundation only asks for frames where there is a video track, so photos and text need a blank one underneath.
        let blank = AVURLAsset(url: try await BlankVideo.url())
        guard let base = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid),
              let blankTrack = try await blank.loadTracks(withMediaType: .video).first else { throw LahLahError("Could not start the video engine.") }
        let blankRange = try await blankTrack.load(.timeRange)
        try base.insertTimeRange(blankRange, of: blankTrack, at: .zero)
        base.scaleTimeRange(CMTimeRange(start: .zero, duration: blankRange.duration), toDuration: time(total))

        var assets: [String: AVURLAsset] = [:]
        func asset(_ m: MediaItem) -> AVURLAsset? {
            if let a = assets[m.id] { return a }
            guard let u = MediaStore.url(for: m) else { return nil }
            let a = AVURLAsset(url: u, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
            assets[m.id] = a
            return a
        }

        // Clips that do not overlap share a track; each new overlap adds one.
        struct Lane { let track: AVMutableCompositionTrack; var end: CMTime }
        var videoLanes: [Lane] = [], audioLanes: [Lane] = []
        func place(_ src: AVAssetTrack, _ c: Clip, _ lanes: inout [Lane], _ type: AVMediaType) async throws -> CMPersistentTrackID? {
            let start = time(c.start), end = time(c.end)
            let available = try await src.load(.timeRange)
            let from = CMTimeMaximum(available.start, time(c.inPoint))
            let to = CMTimeMinimum(available.end, time(c.inPoint + c.duration * c.speed))
            guard to > from, end > start else { return nil }
            let i: Int
            if let free = lanes.firstIndex(where: { $0.end <= start }) { i = free } else {
                guard let t = comp.addMutableTrack(withMediaType: type, preferredTrackID: kCMPersistentTrackID_Invalid) else { throw LahLahError("Too many clips at the same time.") }
                lanes.append(Lane(track: t, end: .zero)); i = lanes.count - 1
            }
            let range = CMTimeRange(start: from, end: to)
            try lanes[i].track.insertTimeRange(range, of: src, at: start)
            // Also stretches a source whose picture ends a frame early, so no black frame shows at a cut.
            if range.duration != end - start { lanes[i].track.scaleTimeRange(CMTimeRange(start: start, duration: range.duration), toDuration: end - start) }
            lanes[i].end = end
            return lanes[i].track.trackID
        }

        let hidden = Set(p.tracks.filter { $0.hidden == true }.map(\.id))
        let ordered = p.clips.filter { !hidden.contains($0.trackId) }.sorted { $0.start < $1.start }
        var sources: [String: (track: CMPersistentTrackID, turn: CGAffineTransform)] = [:]
        for c in ordered where c.type == .video {
            guard let m = p.media(of: c), let a = asset(m), let t = try await a.loadTracks(withMediaType: .video).first else { continue }
            if let id = try await place(t, c, &videoLanes, .video) { sources[c.id] = (id, try await t.load(.preferredTransform)) }
        }

        // Sound
        let voice = ordered.filter { $0.audioRole == .vo && !$0.muted && p.track(of: $0)?.muted != true }.map { ($0.start, $0.end) }
        var params: [CMPersistentTrackID: AVMutableAudioMixInputParameters] = [:]
        for c in ordered where c.type == .video || c.type == .audio {
            let lane = p.track(of: c)
            let level = c.volume * (lane?.volume ?? 1)
            guard !c.muted, lane?.muted != true, level > 0, let m = p.media(of: c), let a = asset(m), let t = try await a.loadTracks(withMediaType: .audio).first,
                  let id = try await place(t, c, &audioLanes, .audio) else { continue }
            let mix = params[id] ?? AVMutableAudioMixInputParameters()
            mix.trackID = id
            let points = volumePoints(c, level: level, duck: p.ducking && c.audioRole == .music ? voice : [])
            for (x, y) in zip(points, points.dropFirst()) where time(y.t) > time(x.t) {
                mix.setVolumeRamp(fromStartVolume: Float(x.v), toEndVolume: Float(y.v), timeRange: CMTimeRange(start: time(x.t), end: time(y.t)))
            }
            params[id] = mix
        }
        let mix = AVMutableAudioMix()
        mix.inputParameters = Array(params.values)

        // One instruction per stretch with the same clips on screen, so only those are decoded.
        let end = time(total)
        let cuts = Set([.zero, end] + ordered.filter { sources[$0.id] != nil }.flatMap { [time($0.start), time($0.end)] }).filter { $0 <= end }.sorted()
        let instructions = zip(cuts, cuts.dropFirst()).map { a, b -> LahLahInstruction in
            let on = ordered.filter { sources[$0.id] != nil && time($0.start) < b && time($0.end) > a }
            return LahLahInstruction(range: CMTimeRange(start: a, end: b), tracks: Set(on.map { sources[$0.id]!.track } + [base.trackID]), painter: painter, sources: sources)
        }
        let video = AVMutableVideoComposition()
        video.customVideoCompositorClass = LahLahCompositor.self
        video.renderSize = size
        video.frameDuration = CMTime(value: 100, timescale: CMTimeScale(((fps ?? p.fps) * 100).rounded()))
        video.colorPrimaries = AVVideoColorPrimaries_ITU_R_709_2
        video.colorTransferFunction = AVVideoTransferFunction_ITU_R_709_2
        video.colorYCbCrMatrix = AVVideoYCbCrMatrix_ITU_R_709_2
        video.instructions = instructions
        return Rendition(asset: comp, video: video, audio: mix, duration: total)
    }

    /// Straight-line volume between these points: fades, and music dipping under each voice clip.
    static func volumePoints(_ c: Clip, level: Double, duck: [(Double, Double)]) -> [(t: Double, v: Double)] {
        let ramp = 0.25, low = 0.3
        func ducked(_ t: Double) -> Double {
            var v = 1.0
            for (a, b) in duck {
                let d = t < a ? a - t : t > b ? t - b : 0
                v = min(v, low + (1 - low) * min(1, d / ramp))
            }
            return v
        }
        var ts = [c.start, c.start + c.fadeIn, c.end - c.fadeOut, c.end]
        for (a, b) in duck { ts += [a - ramp, a, b, b + ramp] }
        // The point just inside each end keeps a clip with no fade at full level.
        return Set(ts.filter { $0 >= c.start && $0 <= c.end }.map(round3)).sorted().map { ($0, level * ducked($0) * c.fade(at: $0 - c.start)) }
    }

    static func still(_ p: Project, at t: Double, short: CGFloat) async throws -> CGImage {
        let r = try await make(p, short: short)
        let g = AVAssetImageGenerator(asset: r.asset)
        g.videoComposition = r.video
        g.requestedTimeToleranceBefore = .zero
        g.requestedTimeToleranceAfter = .zero
        return try await g.image(at: time(clamp(t, 0, max(0, r.duration - 0.05)))).image
    }

    static func export(_ p: Project, short: CGFloat, fps: Double, to url: URL, progress: @escaping @MainActor (Double) -> Void) async throws {
        let r = try await make(p, short: short, fps: fps)
        guard let s = AVAssetExportSession(asset: r.asset, presetName: AVAssetExportPresetHighestQuality) else { throw LahLahError("This phone could not start the export.") }
        try? FileManager.default.removeItem(at: url)
        s.outputURL = url
        s.outputFileType = .mp4
        s.videoComposition = r.video
        s.audioMix = r.audio
        s.audioTimePitchAlgorithm = .spectral
        s.shouldOptimizeForNetworkUse = true
        let watch = Task { @MainActor in
            while !Task.isCancelled { progress(Double(s.progress)); try? await Task.sleep(nanoseconds: 150_000_000) }
        }
        await withTaskCancellationHandler { await s.export() } onCancel: { s.cancelExport() }
        watch.cancel()
        if s.status == .cancelled { throw CancellationError() }
        if s.status != .completed { throw LahLahError("Export stopped: \(s.error?.localizedDescription ?? "unknown reason").") }
        await progress(1)
    }
}

/// Small solid-colour videos: the blank base track, and test clips.
enum BlankVideo {
    static func url() async throws -> URL {
        let u = FileManager.default.temporaryDirectory.appendingPathComponent("lahlah-blank-1.mov")
        if FileManager.default.fileExists(atPath: u.path) { return u }
        let work = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).mov")
        try await write(to: work, color: .black, size: CGSize(width: 64, height: 64), seconds: 1, fps: 10)
        try? FileManager.default.moveItem(at: work, to: u)
        return u
    }

    static func write(to url: URL, color: UIColor, size: CGSize, seconds: Double, fps: Int32, transform: CGAffineTransform = .identity) async throws {
        let w = try AVAssetWriter(outputURL: url, fileType: .mov)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: size.width, AVVideoHeightKey: size.height])
        input.transform = transform
        let ad = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: size.width, kCVPixelBufferHeightKey as String: size.height])
        w.add(input)
        guard w.startWriting() else { throw w.error ?? LahLahError("Could not write a video.") }
        w.startSession(atSourceTime: .zero)
        let ctx = CIContext()
        for i in 0..<Int32((seconds * Double(fps)).rounded()) {
            while !input.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 2_000_000) }
            var buf: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(nil, ad.pixelBufferPool!, &buf)
            guard let buf else { throw LahLahError("Out of memory.") }
            ctx.render(CIImage(color: CIColor(color: color)).cropped(to: CGRect(origin: .zero, size: size)), to: buf)
            ad.append(buf, withPresentationTime: CMTime(value: CMTimeValue(i), timescale: fps))
        }
        input.markAsFinished()
        w.endSession(atSourceTime: CMTime(seconds: seconds, preferredTimescale: 600))
        await w.finishWriting()
        if w.status != .completed { throw w.error ?? LahLahError("Could not write a video.") }
    }
}
