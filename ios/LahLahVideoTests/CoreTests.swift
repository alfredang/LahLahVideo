import XCTest
@testable import LahLah_Video

final class CoreTests: XCTestCase {
    func testThemeIsLightUntilChosen() {
        XCTAssertEqual(Appearance.light.style, .light)
        XCTAssertEqual(Appearance.dark.style, .dark)
        XCTAssertEqual(Appearance.system.style, .unspecified)
        XCTAssertEqual(Appearance.allCases.map(\.title), ["Light", "Dark", "System"])
    }

    func video(_ d: Double, _ name: String = "a.mp4") -> MediaItem { MediaItem(name: name, kind: .video, duration: d, width: 1080, height: 1920, hasAudio: true) }

    func testMainTrackIsMagneticAndTransitionsOverlap() {
        var p = Project()
        let a = p.addMedia(video(5)), b = p.addMedia(video(4))
        XCTAssertEqual(p.clip(b.id)!.start, 5, accuracy: 0.001)
        p.setTransition(b.id, .crossfade, duration: 0.5)
        XCTAssertEqual(p.clip(b.id)!.start, 4.5, accuracy: 0.001)
        XCTAssertEqual(p.totalDuration, 8.5, accuracy: 0.001)
        p.remove(a.id)
        XCTAssertEqual(p.clip(b.id)!.start, 0)
    }

    func testTransitionNeverLongerThanHalfAClip() {
        var p = Project()
        p.addMedia(video(1)); let b = p.addMedia(video(4))
        p.setTransition(b.id, .slide, duration: 3)
        XCTAssertEqual(p.totalDuration, 4.5, accuracy: 0.001)
    }

    func testSplitKeepsSourceContinuous() {
        var p = Project()
        let a = p.addMedia(video(10))
        p.setSpeed(a.id, 2)
        let id = p.split(a.id, at: 2)
        let right = p.clip(id)!
        XCTAssertEqual(right.inPoint, 4, accuracy: 0.001)
        XCTAssertEqual(right.duration, 3, accuracy: 0.001)
        XCTAssertEqual(p.totalDuration, 5, accuracy: 0.001)
        XCTAssertNil(p.split(a.id, at: 0.01))
    }

    func testTrimStaysInsideTheSource() {
        var p = Project()
        let a = p.addMedia(video(5))
        p.trim(a.id, .end, by: 10)
        XCTAssertEqual(p.clip(a.id)!.duration, 5)
        p.trim(a.id, .start, by: 1)
        XCTAssertEqual(p.clip(a.id)!.inPoint, 1)
        p.trim(a.id, .start, by: -9)
        XCTAssertEqual(p.clip(a.id)!.inPoint, 0)
        p.trim(a.id, .end, by: -99)
        XCTAssertEqual(p.clip(a.id)!.duration, minClip)
    }

    func testMoveReordersAndDuplicateFollowsOriginal() {
        var p = Project()
        let a = p.addMedia(video(2, "a")), b = p.addMedia(video(2, "b")), c = p.addMedia(video(2, "c"))
        p.move(c.id, to: 0)
        XCTAssertEqual(p.mainClips.map(\.id), [c.id, a.id, b.id])
        let copy = p.duplicate(c.id)!
        XCTAssertEqual(p.mainClips.map(\.id), [c.id, copy, a.id, b.id])
    }

    func testKeyframesAndFades() {
        var c = Clip(trackId: "t", type: .image, start: 0, duration: 4)
        c.keyframes = [Keyframe(t: 0, scale: 1), Keyframe(t: 4, scale: 2)]
        c.fadeIn = 1
        XCTAssertEqual(c.visual(at: 2).scale, 1.5, accuracy: 0.001)
        XCTAssertEqual(c.visual(at: 2).opacity, 1)
        XCTAssertEqual(c.fade(at: 0.5), 0.5, accuracy: 0.001)
    }

    func testDesktopProjectOpensAndRoundTrips() throws {
        // As the desktop app writes it: optional fields missing, extra ones present.
        let json = """
        {"schema":"lahlah-project/1","id":"prj_1","name":"Desk","aspect":"16:9","fps":24,"background":{"type":"color","color":"#112233"},
        "ducking":false,"media":[{"id":"m1","name":"a.mp4","kind":"video","path":"/Users/x/a.mp4","url":"","duration":6,"thumb":"data:x"}],
        "tracks":[{"id":"t_main","type":"main","name":"Main"},{"id":"t_text","type":"text","name":"Text","hidden":true}],
        "clips":[{"id":"c1","trackId":"t_main","type":"video","mediaId":"m1","start":0,"inPoint":1,"duration":3,"speed":1,"volume":1,"muted":false,
        "fadeIn":0,"fadeOut":0,"transform":{"x":0,"y":0,"scale":1,"rotation":0,"flipH":false,"flipV":false,"opacity":1,"crop":{"l":0,"t":0,"r":0,"b":0}},
        "adjust":{"brightness":0,"contrast":1,"saturation":1,"temperature":0,"vignette":0}}],"createdAt":1,"updatedAt":2}
        """
        let p = try JSONDecoder().decode(Project.self, from: Data(json.utf8))
        XCTAssertEqual(p.aspect, .wide)
        XCTAssertEqual(p.clips[0].inPoint, 1)
        let again = try JSONDecoder().decode(Project.self, from: JSONEncoder().encode(p))
        XCTAssertEqual(p, again)
        XCTAssertThrowsError(try JSONDecoder().decode(Project.self, from: Data(json.replacingOccurrences(of: "project/1", with: "other/1").utf8)))
    }

    func testHandoffLaysOutShotsTextCaptionsAndMusic() throws {
        let json = """
        {"schema":"lahlah-edit/1","title":"Ep1","platform":"tiktok","fps":24,"clips":[
        {"id":"S1","src":"a.mp4","trim_in":0.5,"trim_out":4.5,"caption":"Tin"},{"scene":1,"shot":2,"src":"b.mp4","duration":5,"transition_in":"crossfade","voiceover":"Hi"}],
        "audio":[{"src":"m.mp3","volume":0.6,"type":"music"}]}
        """
        let h = try Handoff.parse(Data(json.utf8))
        let p = h.project(media: ["a.mp4": video(5), "b.mp4": video(5), "m.mp3": MediaItem(name: "m", kind: .audio, duration: 20)])
        XCTAssertEqual(p.aspect, .tall); XCTAssertEqual(p.fps, 24)
        XCTAssertEqual(p.mainClips.map(\.duration), [4, 5])
        XCTAssertEqual(p.mainClips[1].start, 3.5, accuracy: 0.001)
        XCTAssertEqual(p.mainClips[1].label, "S01-SH02")
        XCTAssertEqual(p.clips(on: "t_text").first?.text?.content, "Tin")
        XCTAssertEqual(p.clips(on: "t_caption").first?.text?.content, "Hi")
        XCTAssertEqual(p.clips(on: "t_music").first?.audioRole, .music)
        XCTAssertThrowsError(try Handoff.parse(Data(#"{"schema":"x","clips":[]}"#.utf8)))
    }

    func testSRT() {
        let caps = SRT.parse("1\r\n00:00:01,500 --> 00:00:03,000\r\nHello <b>you</b>\r\n\r\n2\r\n00:01:00,000 --> 00:01:02,000\r\nTwo\r\nlines\r\n")
        XCTAssertEqual(caps, [.init(start: 1.5, end: 3, text: "Hello you"), .init(start: 60, end: 62, text: "Two\nlines")])
        XCTAssertEqual(SRT.stamp(3661.25), "01:01:01,250")
    }
}
