import XCTest

/// The screen recording App Review asks for on a first release (Guideline 2.1, Information Needed).
/// Run it on a physical device with the latest iOS while the screen is being recorded.
/// It never opens the photo picker, the Files picker or the share sheet: those show the owner's own things.
final class ReviewWalkthroughUITests: XCTestCase {
    @MainActor func testReviewWalkthrough() {
        continueAfterFailure = false
        let app = XCUIApplication()
        func see(_ n: String, _ t: TimeInterval = 20) { XCTAssertTrue(app.buttons[n].firstMatch.waitForExistence(timeout: t), n) }
        func tap(_ n: String, pause: UInt32 = 2) { see(n); app.buttons[n].firstMatch.tap(); sleep(pause) }
        func closePanel() { tap("done", pause: 0); XCTAssertTrue(app.buttons["done"].waitForNonExistence(timeout: 10)); sleep(1) }

        XCUIDevice.shared.press(.home); sleep(2) // start from the Home Screen, not from the last app used
        app.launch()
        see("new-video", 60); sleep(3)

        // Settings and the theme.
        tap("Settings"); tap("Dark"); tap("Light"); tap("Create")

        // The demo project, played on the timeline.
        tap("demo", pause: 0); see("export", 60); sleep(3)
        tap("play", pause: 5); tap("play", pause: 1)

        // A title, then the clip under the playhead: give it a look, then split it. In this order the look shows in the
        // preview: after a split the right half is selected, but the playhead still shows the left one.
        tap("tool-Text"); tap("Boxed label", pause: 3); closePanel()
        let middle = app.frame.midX
        let clips = app.buttons.matching(identifier: "clip-image").allElementsBoundByIndex
        guard let clip = clips.first(where: { $0.frame.minX < middle && $0.frame.maxX > middle }) else { return XCTFail("no clip under the playhead") }
        clip.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: middle + 12 - clip.frame.minX, dy: clip.frame.height / 2)).tap(); sleep(2)
        tap("tool-Looks"); tap("Noir", pause: 3); tap("Golden Hour", pause: 3); closePanel(); tap("tool-Split")
        tap("play", pause: 3); tap("play", pause: 1)

        // Export to a finished MP4 on the device.
        tap("export"); tap("720p", pause: 1); tap("start-export", pause: 0)
        see("save-photos", 300); sleep(4)
        closePanel()

        // Back to the list of videos.
        tap("back"); tap("Videos", pause: 3)
    }
}
