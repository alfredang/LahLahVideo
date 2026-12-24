import CoreImage
import CoreImage.CIFilterBuiltins
import UIKit

/// Draws one frame of a project. The preview and the export both come through here.
/// Core Image counts y upwards; the project format counts it downwards.
final class FramePainter: @unchecked Sendable {
    let project: Project
    let size: CGSize
    /// Upright stills for photos, text and stickers, by clip id.
    private let stills: [String: CIImage]
    private let main: [Clip]
    private let layers: [Clip]
    private let k: CGFloat
    private var canvas: CGRect { CGRect(origin: .zero, size: size) }

    init(project: Project, size: CGSize) {
        self.project = project
        self.size = size
        k = size.width / project.canvas.width
        main = project.mainTrack.hidden == true ? [] : project.mainClips
        // Tracks are listed top first, so draw them in reverse.
        layers = project.tracks.reversed().filter { [.overlay, .text, .caption].contains($0.type) && $0.hidden != true }.flatMap { project.clips(on: $0.id) }
        var s: [String: CIImage] = [:]
        for c in main + layers {
            if c.type == .image, let m = project.media(of: c), let u = MediaStore.url(for: m) {
                s[c.id] = MediaStore.loadImage(u, side: max(size.width, size.height) * 1.5)?.cgImage.map { CIImage(cgImage: $0) }
            } else if c.type == .text || c.type == .sticker {
                s[c.id] = Raster.image(c, canvasWidth: project.canvas.width, k: k)?.cgImage.map { CIImage(cgImage: $0) }
            }
        }
        stills = s
    }

    /// `video` returns the upright source frame of a video clip.
    func frame(at t: Double, video: (Clip) -> CIImage?) -> CIImage {
        var out = CIImage(color: .black).cropped(to: canvas)
        let active = main.filter { t >= $0.start - 1e-4 && t < $0.end - 1e-4 }
        if active.count >= 2, let a = active.first, let b = active.last {
            let overlap = max(0.001, a.end - b.start)
            out = transition(b.transitionIn?.type ?? .crossfade, mainFrame(a, t, video), mainFrame(b, t, video), clamp((t - b.start) / overlap, 0, 1))
        } else if let c = active.first {
            out = mainFrame(c, t, video)
        }
        for c in layers where t >= c.start - 1e-3 && t < c.end - 1e-3 {
            guard let img = c.type == .video ? video(c) : stills[c.id] else { continue }
            out = place(c, img, max(0, t - c.start), extraOpacity: c.fade(at: max(0, t - c.start))).composited(over: out)
        }
        return out.cropped(to: canvas)
    }

    private func mainFrame(_ c: Clip, _ t: Double, _ video: (Clip) -> CIImage?) -> CIImage {
        let black = CIImage(color: .black).cropped(to: canvas)
        guard let img = c.type == .video ? video(c) : stills[c.id] else { return black }
        let local = t - c.start
        var back = CIImage(color: CIColor(color: UIColor(hex: project.background.color))).cropped(to: canvas)
        if project.background.type == "blur" {
            let graded = grade(oriented(c, img), c.adjust)
            let f = max(size.width / graded.extent.width, size.height / graded.extent.height)
            back = centred(graded.transformed(by: CGAffineTransform(scaleX: f, y: f))).clampedToExtent()
                .applyingGaussianBlur(sigma: 30 * k).cropped(to: canvas)
        }
        let whole = place(c, img, local).composited(over: back).cropped(to: canvas)
        let fade = c.fade(at: local)
        return fade >= 1 ? whole : opacity(whole, fade).composited(over: black)
    }

    private func centred(_ i: CIImage) -> CIImage { i.transformed(by: CGAffineTransform(translationX: size.width / 2 - i.extent.midX, y: size.height / 2 - i.extent.midY)) }

    private func oriented(_ c: Clip, _ image: CIImage) -> CIImage {
        var i = image
        let cr = c.transform.crop, e = i.extent
        if cr != Crop() {
            i = i.cropped(to: CGRect(x: e.minX + cr.l * e.width, y: e.minY + cr.b * e.height, width: max(1, e.width * (1 - cr.l - cr.r)), height: max(1, e.height * (1 - cr.t - cr.b))))
        }
        if c.transform.flipH || c.transform.flipV { i = i.transformed(by: CGAffineTransform(scaleX: c.transform.flipH ? -1 : 1, y: c.transform.flipV ? -1 : 1)) }
        return i
    }

    private func place(_ c: Clip, _ image: CIImage, _ local: Double, extraOpacity: Double = 1) -> CIImage {
        let v = c.visual(at: local)
        var i = grade(oriented(c, image), c.adjust)
        let fit = c.type == .text || c.type == .sticker ? 1 : min(size.width / i.extent.width, size.height / i.extent.height)
        let s = max(0.01, fit * v.scale)
        let m = CGAffineTransform(translationX: -i.extent.midX, y: -i.extent.midY)
            .concatenating(CGAffineTransform(scaleX: s, y: s))
            .concatenating(CGAffineTransform(rotationAngle: -c.transform.rotation * .pi / 180))
            .concatenating(CGAffineTransform(translationX: size.width * (0.5 + v.x), y: size.height * (0.5 - v.y)))
        i = i.transformed(by: m, highQualityDownsample: s < 0.5)
        let o = clamp(v.opacity, 0, 1) * extraOpacity
        return o < 0.999 ? opacity(i, o) : i
    }

    private func opacity(_ i: CIImage, _ o: Double) -> CIImage {
        i.applyingFilter("CIColorMatrix", parameters: ["inputAVector": CIVector(x: 0, y: 0, z: 0, w: o)])
    }

    // MARK: colour

    private func grade(_ image: CIImage, _ a: Adjust) -> CIImage {
        var i = image
        let e = image.extent
        if a.brightness != 0 || a.contrast != 1 || a.saturation != 1 {
            i = i.applyingFilter("CIColorControls", parameters: [kCIInputBrightnessKey: a.brightness * 0.5, kCIInputContrastKey: a.contrast, kCIInputSaturationKey: a.saturation])
        }
        if a.temperature != 0 {
            let g = FramePainter.temperatureGains(a.temperature)
            i = i.applyingFilter("CIColorMatrix", parameters: ["inputRVector": CIVector(x: g.r, y: 0, z: 0, w: 0), "inputGVector": CIVector(x: 0, y: g.g, z: 0, w: 0), "inputBVector": CIVector(x: 0, y: 0, z: g.b, w: 0)])
        }
        if let h = a.hue, h != 0 { i = i.applyingFilter("CIHueAdjust", parameters: [kCIInputAngleKey: h * .pi / 180]) }
        if a.invert == true { i = i.applyingFilter("CIColorInvert") }
        if let s = a.sharpen, s > 0 { i = i.applyingFilter("CIUnsharpMask", parameters: [kCIInputRadiusKey: 2.5, kCIInputIntensityKey: s * 2]).cropped(to: e) }
        if let b = a.blur, b > 0 {
            let fit = min(size.width / e.width, size.height / e.height)
            i = i.clampedToExtent().applyingGaussianBlur(sigma: b * 40 * k / max(0.01, fit)).cropped(to: e)
        }
        if let g = a.grain, g > 0, let noise = CIFilter(name: "CIRandomGenerator")?.outputImage {
            let grey = noise.applyingFilter("CIColorMatrix", parameters: [
                "inputRVector": CIVector(x: 1, y: 0, z: 0, w: 0), "inputGVector": CIVector(x: 1, y: 0, z: 0, w: 0), "inputBVector": CIVector(x: 1, y: 0, z: 0, w: 0),
                "inputAVector": CIVector(x: 0, y: 0, z: 0, w: 0), "inputBiasVector": CIVector(x: 0, y: 0, z: 0, w: g * 0.3)]).cropped(to: e)
            i = grey.applyingFilter("CISoftLightBlendMode", parameters: [kCIInputBackgroundImageKey: i]).cropped(to: e)
        }
        if a.vignette > 0 {
            let r = hypot(e.width, e.height) / 2
            let f = CIFilter.radialGradient()
            f.center = CGPoint(x: e.midX, y: e.midY)
            f.radius0 = Float(r * (0.75 - 0.4 * a.vignette)); f.radius1 = Float(r * 1.05)
            f.color0 = CIColor(red: 0, green: 0, blue: 0, alpha: 0)
            f.color1 = CIColor(red: 0, green: 0, blue: 0, alpha: 0.35 + 0.55 * a.vignette)
            if let v = f.outputImage { i = v.cropped(to: e).composited(over: i).cropped(to: e) }
        }
        return i
    }

    static func temperatureGains(_ t: Double) -> (r: Double, g: Double, b: Double) {
        t >= 0 ? (1 + 0.1 * t, 1 - 0.06 * t, 1 - 0.38 * t) : (1 + 0.32 * t, 1 + 0.08 * t, 1 - 0.1 * t)
    }

    // MARK: transitions (same pictures as FFmpeg's xfade names in src/export/ffmpeg.ts)

    private func transition(_ type: TransitionType, _ a: CIImage, _ b: CIImage, _ p: Double) -> CIImage {
        let w = size.width, h = size.height
        func moved(_ i: CIImage, _ x: Double, _ y: Double) -> CIImage { i.transformed(by: CGAffineTransform(translationX: x * w, y: y * h)) }
        func through(_ c: CIColor) -> CIImage {
            let back = CIImage(color: c).cropped(to: canvas)
            return p < 0.5 ? opacity(a, 1 - 2 * p).composited(over: back) : opacity(b, 2 * p - 1).composited(over: back)
        }
        func circle(_ inside: CIImage, _ outside: CIImage, _ f: Double) -> CIImage {
            let g = CIFilter.radialGradient()
            let r = hypot(w, h) / 2 * f
            g.center = CGPoint(x: w / 2, y: h / 2); g.radius0 = Float(r); g.radius1 = Float(r + 3)
            g.color0 = .white; g.color1 = .black
            return inside.applyingFilter("CIBlendWithMask", parameters: [kCIInputBackgroundImageKey: outside, kCIInputMaskImageKey: g.outputImage!.cropped(to: canvas)])
        }
        switch type {
        case .cut: return b
        case .crossfade: return opacity(b, p).composited(over: a)
        case .dip: return through(.black)
        case .flash: return through(.white)
        case .slide: return moved(b, 1 - p, 0).composited(over: moved(a, -p, 0))
        case .slideright: return moved(b, p - 1, 0).composited(over: moved(a, p, 0))
        case .slideup: return moved(b, 0, p - 1).composited(over: moved(a, 0, p))
        case .slidedown: return moved(b, 0, 1 - p).composited(over: moved(a, 0, -p))
        case .wipe: return b.cropped(to: CGRect(x: w * (1 - p), y: 0, width: w * p, height: h)).composited(over: a)
        case .wiperight: return b.cropped(to: CGRect(x: 0, y: 0, width: w * p, height: h)).composited(over: a)
        case .wipeup: return b.cropped(to: CGRect(x: 0, y: 0, width: w, height: h * p)).composited(over: a)
        case .wipedown: return b.cropped(to: CGRect(x: 0, y: h * (1 - p), width: w, height: h * p)).composited(over: a)
        case .circleopen: return circle(b, a, p)
        case .circleclose: return circle(a, b, 1 - p)
        case .zoom:
            let s = 1 + p * 1.5
            let big = a.transformed(by: CGAffineTransform(translationX: -w / 2, y: -h / 2).concatenating(CGAffineTransform(scaleX: s, y: s)).concatenating(CGAffineTransform(translationX: w / 2, y: h / 2)))
            return opacity(b, clamp((p - 0.4) / 0.6, 0, 1)).composited(over: big).cropped(to: canvas)
        }
    }
}
