import AVFoundation
import XCTest
@testable import LahLah_Video

/// Exports real videos and looks at the pixels.
final class RenderTests: XCTestCase {
    func clip(_ color: UIColor, _ seconds: Double = 2, size: CGSize = CGSize(width: 360, height: 640), turn: CGAffineTransform = .identity) async throws -> MediaItem {
        let u = MediaStore.newFile("mov")
        try await BlankVideo.write(to: u, color: color, size: size, seconds: seconds, fps: 30, transform: turn)
        return try await MediaStore.probe(u, name: "test")
    }

    func pixel(_ i: CGImage, _ x: Double, _ y: Double) -> (r: Int, g: Int, b: Int) {
        var px = [UInt8](repeating: 0, count: 4)
        let c = CGContext(data: &px, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        c.draw(i, in: CGRect(x: -x * Double(i.width), y: -(1 - y) * Double(i.height), width: Double(i.width), height: Double(i.height)))
        return (Int(px[0]), Int(px[1]), Int(px[2]))
    }

    func testExportHasRightLengthSizeAndCuts() async throws {
        var p = Project()
        p.addMedia(try await clip(.red)); let b = p.addMedia(try await clip(.blue))
        p.setTransition(b.id, .wiperight, duration: 1)
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("t.mp4")
        try await Composer.export(p, short: 720, fps: 30, to: out) { _ in }
        let a = AVURLAsset(url: out)
        let length = try await a.load(.duration).seconds
        XCTAssertEqual(length, 3, accuracy: 0.1)
        let v = try await a.loadTracks(withMediaType: .video)[0].load(.naturalSize)
        XCTAssertEqual(v, CGSize(width: 720, height: 1280))
        let g = AVAssetImageGenerator(asset: a)
        g.requestedTimeToleranceBefore = .zero; g.requestedTimeToleranceAfter = .zero
        func at(_ t: Double) async throws -> CGImage { try await g.image(at: CMTime(seconds: t, preferredTimescale: 600)).image }
        let first = pixel(try await at(0.5), 0.5, 0.5), last = pixel(try await at(2.7), 0.5, 0.5)
        XCTAssertGreaterThan(first.r, 200); XCTAssertLessThan(first.b, 60)
        XCTAssertGreaterThan(last.b, 200); XCTAssertLessThan(last.r, 60)
        let mid = try await at(1.5)
        XCTAssertGreaterThan(pixel(mid, 0.1, 0.5).b, 200, "the new clip comes in from the left")
        XCTAssertGreaterThan(pixel(mid, 0.9, 0.5).r, 200)
    }

    func testSpeedShortensAndSplitPlaysOn() async throws {
        var p = Project()
        let a = p.addMedia(try await clip(.green, 4))
        p.setSpeed(a.id, 2)
        p.split(a.id, at: 1)
        for t in [0.5, 0.99, 1.01, 1.9] { let i = pixel(try await Composer.still(p, at: t, short: 360), 0.5, 0.5); XCTAssertGreaterThan(i.g, 200, "at \(t)") }
    }

    func testPhoneVideoShotUprightIsNotSideways() async throws {
        // A portrait phone clip: stored landscape with a quarter turn.
        let m = try await clip(.red, 1, size: CGSize(width: 640, height: 360), turn: CGAffineTransform(a: 0, b: 1, c: -1, d: 0, tx: 360, ty: 0))
        XCTAssertEqual(m.width, 360); XCTAssertEqual(m.height, 640)
        var p = Project(); p.background = Background(type: "color", color: "#0000ff")
        p.addMedia(m)
        let i = try await Composer.still(p, at: 0.5, short: 360)
        for (x, y) in [(0.03, 0.03), (0.97, 0.97), (0.5, 0.5)] { XCTAssertGreaterThan(pixel(i, x, y).r, 200) }
    }

    func testTextAddedAtThePlayheadIsOnTheFrameInView() async throws {
        let white = { (p: Project, t: Double) async throws -> Int in
            let i = try await Composer.still(p, at: t, short: 360); var n = 0
            for y in stride(from: 0.1, through: 0.4, by: 0.01) { let c = self.pixel(i, 0.5, y); if c.g > 200 && c.b > 200 { n += 1 } }
            return n
        }
        var p = Project()
        p.addMedia(try await clip(.red))
        for t in [1.02, 1.0333, 0.7] { // between two frames, just before one, and on one
            var q = p; q.addText("MMMMMM", at: q.shownFrame(at: t), preset: "boxed", y: -0.25)
            let n = try await white(q, t); XCTAssertGreaterThan(n, 0, "at \(t)")
        }
    }

    func testPositionsTextLooksAndColourBackground() async throws {
        var p = Project(name: "t", aspect: .square)
        p.background = Background(type: "color", color: "#00ff00")
        let a = p.addMedia(try await clip(.red))
        p.addText("HELLO", at: 0, duration: 2, preset: "boxed", y: -0.35)
        var i = try await Composer.still(p, at: 1, short: 540)
        XCTAssertGreaterThan(pixel(i, 0.05, 0.5).g, 200, "background beside a portrait clip")
        XCTAssertGreaterThan(pixel(i, 0.5, 0.6).r, 200)
        let box = pixel(i, 0.5, 0.12) // y is negative upwards, so the label sits near the top
        XCTAssertGreaterThan(box.g, 200); XCTAssertGreaterThan(box.b, 200)
        p.update(a.id) { $0.transform.x = 0.3; $0.adjust = looks[3].adjust }
        i = try await Composer.still(p, at: 1, short: 540)
        let grey = pixel(i, 0.8, 0.5)
        XCTAssertLessThan(abs(grey.r - grey.b), 12, "Noir has no colour")
        XCTAssertGreaterThan(pixel(i, 0.3, 0.5).g, 200)
    }

    func testMusicDipsUnderVoice() {
        let c = Clip(trackId: "t", type: .audio, start: 0, duration: 10)
        let pts = Composer.volumePoints(c, level: 0.8, duck: [(4, 6)])
        XCTAssertEqual(pts.first!.v, 0.8, accuracy: 0.001)
        XCTAssertEqual(pts.first { $0.t == 4 }!.v, 0.24, accuracy: 0.001)
        XCTAssertEqual(pts.last!.v, 0.8, accuracy: 0.001)
    }

    func testDemoRendersWithSound() async throws {
        let p = try Demo.project()
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("demo.mp4")
        try await Composer.export(p, short: 720, fps: 30, to: out) { _ in }
        let a = AVURLAsset(url: out)
        let audio = try await a.loadTracks(withMediaType: .audio)
        XCTAssertEqual(audio.count, 1)
        let d = try await a.load(.duration).seconds
        XCTAssertEqual(d, p.totalDuration, accuracy: 0.15)
        let shot = XCTAttachment(image: UIImage(cgImage: try await Composer.still(p, at: 1.5, short: 720)))
        shot.name = "demo"; shot.lifetime = .keepAlways; add(shot)
    }
}
