import UIKit

/// The built-in "Kopi & Coins" demo and lo-fi loop, drawn and synthesised on the phone (see src/lib/demo.ts).
enum Demo {
    private static let w: CGFloat = 1080, h: CGFloat = 1920

    private static func gradient(_ g: CGContext, _ a: String, _ b: String) {
        let grad = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB), colors: [UIColor(hex: a).cgColor, UIColor(hex: b).cgColor] as CFArray, locations: [0, 1])!
        g.drawLinearGradient(grad, start: .zero, end: CGPoint(x: 0, y: h), options: [])
    }
    private static func oval(_ g: CGContext, _ x: CGFloat, _ y: CGFloat, _ rx: CGFloat, _ ry: CGFloat, fill: String) {
        g.setFillColor(UIColor(hex: fill).cgColor)
        g.fillEllipse(in: CGRect(x: x - rx, y: y - ry, width: rx * 2, height: ry * 2))
    }
    private static func ring(_ g: CGContext, _ x: CGFloat, _ y: CGFloat, _ rx: CGFloat, _ ry: CGFloat, _ c: String, _ line: CGFloat) {
        g.setStrokeColor(UIColor(hex: c).cgColor); g.setLineWidth(line)
        g.strokeEllipse(in: CGRect(x: x - rx, y: y - ry, width: rx * 2, height: ry * 2))
    }
    private static func coin(_ g: CGContext, _ x: CGFloat, _ y: CGFloat, _ r: CGFloat) {
        oval(g, x, y + r * 0.12, r, r * 0.42, fill: "#c98a1b")
        oval(g, x, y, r, r * 0.42, fill: "#ffcf4a")
        ring(g, x, y, r * 0.72, r * 0.3, "#e3a82a", r * 0.08)
    }

    private static let scenes: [(String, (CGContext) -> Void)] = [
        ("Rainy window", { g in
            gradient(g, "#0b1e3a", "#28507a")
            g.setStrokeColor(UIColor(red: 0.75, green: 0.86, blue: 1, alpha: 0.35).cgColor); g.setLineWidth(4)
            for i in 0..<160 {
                let x = CGFloat(i * 97 % Int(w)), y = CGFloat(i * 263 % Int(h))
                g.strokeLineSegments(between: [CGPoint(x: x, y: y), CGPoint(x: x - 18, y: y + 70)])
            }
            g.setStrokeColor(UIColor(hex: "#3a2516").cgColor); g.setLineWidth(40)
            g.stroke(CGRect(x: 120, y: 300, width: w - 240, height: h - 900))
            g.strokeLineSegments(between: [CGPoint(x: w / 2, y: 300), CGPoint(x: w / 2, y: h - 600)])
            g.setFillColor(UIColor(hex: "#5b3a22").cgColor); g.fill(CGRect(x: 0, y: h - 520, width: w, height: 520))
        }),
        ("Biscuit tin", { g in
            gradient(g, "#4a2a14", "#a0612c")
            oval(g, w / 2, h * 0.62, 360, 140, fill: "#1f6f8b")
            g.fill(CGRect(x: w / 2 - 360, y: h * 0.45, width: 720, height: h * 0.17))
            oval(g, w / 2, h * 0.45, 360, 140, fill: "#2a8fb2")
            ring(g, w / 2, h * 0.45, 330, 120, "#ffd36b", 16)
        }),
        ("Coins", { g in
            gradient(g, "#0f4c4a", "#1b8a7a")
            for s in 0..<3 {
                let x: CGFloat = 260 + CGFloat(s) * 280
                for i in 0..<(6 + s * 3) { let y: CGFloat = h * 0.72 - CGFloat(i) * 46; coin(g, x, y, 120) }
            }
        }),
        ("Save first", { g in
            gradient(g, "#ff5f7e", "#ffb347")
            coin(g, w / 2, h * 0.5, 330)
            let s = NSAttributedString(string: "$", attributes: [.font: UIFont(name: "Georgia-Bold", size: 260)!, .foregroundColor: UIColor(hex: "#b5730f")])
            s.draw(at: CGPoint(x: w / 2 - s.size().width / 2, y: h * 0.5 - s.size().height / 2))
        }),
    ]

    static func music() throws -> MediaItem {
        let seconds = 12.0, rate = 22050.0, n = Int(seconds * rate)
        var data = Data()
        func put<T: FixedWidthInteger>(_ v: T) { withUnsafeBytes(of: v.littleEndian) { data.append(contentsOf: $0) } }
        data.append(Data("RIFF".utf8)); put(UInt32(36 + n * 2)); data.append(Data("WAVEfmt ".utf8))
        put(UInt32(16)); put(UInt16(1)); put(UInt16(1)); put(UInt32(rate)); put(UInt32(rate * 2)); put(UInt16(2)); put(UInt16(16))
        data.append(Data("data".utf8)); put(UInt32(n * 2))
        let chords: [[Double]] = [[220, 261.63, 329.63], [174.61, 220, 261.63], [196, 246.94, 293.66], [164.81, 207.65, 246.94]]
        for i in 0..<n {
            let t = Double(i) / rate
            let ch = chords[Int(t / 1.5) % 4]
            let note: Double = ch[Int(t / 0.375) % 3] * 2
            let turn: Double = 2 * Double.pi * t
            var s: Double = 0
            for f in ch { s += sin(turn * f) * 0.08 }
            let beat: Double = t.truncatingRemainder(dividingBy: 0.375)
            let pluck: Double = sin(turn * note) * exp(-beat * 9)
            s += pluck * 0.18
            let envelope: Double = min(1.0, min(t / 0.5, seconds - t))
            let level: Double = clamp(s * envelope, -1.0, 1.0)
            put(Int16(level * 32767))
        }
        let u = MediaStore.newFile("wav")
        try data.write(to: u)
        return MediaItem(name: "Lo-fi kopi loop", kind: .audio, path: u.lastPathComponent, duration: seconds, hasAudio: true, origin: "demo")
    }

    static func project() throws -> Project {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1; format.opaque = true; format.preferredRange = .standard
        var p = Project(name: "Kopi & Coins demo")
        var ids: [String] = []
        for (name, paint) in scenes {
            let u = MediaStore.newFile("png")
            try UIGraphicsImageRenderer(size: CGSize(width: w, height: h), format: format).pngData { paint($0.cgContext) }.write(to: u)
            let c = p.addMedia(MediaItem(name: name, kind: .image, path: u.lastPathComponent, width: w, height: h, origin: "demo"))
            p.update(c.id) { $0.duration = 3.2 }
            ids.append(c.id)
        }
        p.update(ids[0]) { $0.keyframes = [Keyframe(t: 0, scale: 1), Keyframe(t: 3.2, scale: 1.15)]; $0.fadeIn = 0.4 }
        p.update(ids[2]) { $0.adjust = looks[1].adjust }
        p.setTransition(ids[1], .crossfade)
        p.setTransition(ids[2], .slide, duration: 0.4)
        p.setTransition(ids[3], .zoom)
        p.update(ids[3]) { $0.fadeOut = 0.6 }
        p.addText("Kopi & Coins", at: 0.2, duration: 2.6, preset: "headline", y: -0.3)
        p.addText("Save first, spend later", at: 8.2, duration: 3.1, preset: "yellow", y: -0.28)
        p.addSticker("☕", at: 3.2)
        for (i, l) in ["Every rainy day, Ah Ma opened the same old tin.", "Inside: coins from every kopi she skipped.", "Small coins. Big rainy-day fund.", "Your turn. Save first."].enumerated() {
            p.addCaption(Double(i) * 2.8 + 0.2, Double(i) * 2.8 + 2.9, l)
        }
        let c = p.addMedia(try music(), trackId: "t_music", at: 0)
        let end = p.mainClips.last!.end
        p.update(c.id) { $0.volume = 0.5; $0.fadeOut = 1; $0.duration = end }
        return p
    }
}
