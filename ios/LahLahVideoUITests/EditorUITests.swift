import XCTest

final class EditorUITests: XCTestCase {
    func shot(_ app: XCUIApplication, _ name: String) { let a = XCTAttachment(screenshot: app.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a) }

    @MainActor func testEditTheDemoAndExport() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        XCTAssertTrue(app.buttons["new-video"].waitForExistence(timeout: 60))
        app.buttons["demo"].tap()
        XCTAssertTrue(app.buttons["export"].waitForExistence(timeout: 60))
        sleep(4)
        shot(app, "1-editor")

        let clips = app.buttons.matching(identifier: "clip-image")
        let before = clips.count
        app.buttons["play"].tap(); sleep(3); app.buttons["play"].tap()
        app.buttons["tool-Split"].tap()
        XCTAssertTrue(app.buttons["tool-Delete"].waitForExistence(timeout: 10), "the right half is selected after a split")
        XCTAssertGreaterThanOrEqual(clips.count, before)
        app.buttons["tool-Looks"].tap()
        XCTAssertTrue(app.buttons["Noir"].waitForExistence(timeout: 10))
        app.buttons["Golden Hour"].tap(); sleep(2)
        shot(app, "2-looks")
        app.buttons["done"].tap()
        app.buttons["undo"].tap(); app.buttons["undo"].tap()

        app.buttons["export"].tap()
        XCTAssertTrue(app.buttons["start-export"].waitForExistence(timeout: 10))
        shot(app, "3-export")
        app.buttons["720p"].tap()
        app.buttons["start-export"].tap()
        XCTAssertTrue(app.buttons["save-photos"].waitForExistence(timeout: 300))
        app.buttons["done"].tap()
        // A tap that lands while the panel is still sliding away is ignored by iOS.
        XCTAssertTrue(app.buttons["done"].waitForNonExistence(timeout: 10)); sleep(1)
        app.buttons["back"].tap()
        XCTAssertTrue(app.staticTexts["Your videos"].waitForExistence(timeout: 20))
        shot(app, "4-home")
    }

    @MainActor func testTabsAndTheme() {
        continueAfterFailure = false
        let app = XCUIApplication()
        func tab(_ n: String) { app.buttons[n].firstMatch.tap() }
        app.launch()
        XCTAssertTrue(app.buttons["new-video"].waitForExistence(timeout: 60))
        shot(app, "tab-create")
        tab("Videos"); XCTAssertTrue(app.navigationBars["Videos"].waitForExistence(timeout: 10)); shot(app, "tab-videos")
        tab("Settings"); XCTAssertTrue(app.buttons["Dark"].waitForExistence(timeout: 10)); shot(app, "tab-settings")
        app.buttons["Dark"].tap(); sleep(1); shot(app, "settings-dark")
        app.terminate(); app.launch()
        XCTAssertTrue(app.buttons["new-video"].waitForExistence(timeout: 60)); shot(app, "create-dark")
        tab("Settings"); XCTAssertTrue(app.buttons["Dark"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Dark"].isSelected, "the theme is remembered")
        app.buttons["System"].tap(); XCTAssertTrue(app.buttons["System"].isSelected)
        app.buttons["Light"].tap(); XCTAssertTrue(app.buttons["Light"].isSelected)
        tab("Create"); XCTAssertTrue(app.buttons["new-video"].waitForExistence(timeout: 10))
    }

    /// The App Store screenshots. Run on a 6.9-inch iPhone and a 13-inch iPad, then export the attachments.
    @MainActor func testStoreScreens() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        app.buttons["demo"].tap()
        XCTAssertTrue(app.buttons["export"].waitForExistence(timeout: 60)); sleep(4)
        let play = app.buttons["play"], seconds = { (app.staticTexts.matching(NSPredicate(format: "label CONTAINS ' / 0:'")).firstMatch.label.split(separator: " ").first.map(String.init) ?? "") }
        play.tap()
        for _ in 0..<60 where !(seconds() >= "0:03.8") { usleep(100_000) } // past the crossfade, on the tin
        play.tap(); sleep(3)
        shot(app, "store-1-editor")
        app.buttons["tool-Text"].tap()
        XCTAssertTrue(app.buttons["Boxed label"].waitForExistence(timeout: 10))
        app.buttons["Boxed label"].tap(); sleep(2)
        shot(app, "store-2-text")
        app.buttons["done"].tap(); XCTAssertTrue(app.buttons["done"].waitForNonExistence(timeout: 10)); sleep(1)
        app.buttons["undo"].tap(); app.buttons["undo"].tap()
        app.buttons["tool-Split"].tap()
        app.buttons["tool-Looks"].tap()
        XCTAssertTrue(app.buttons["Golden Hour"].waitForExistence(timeout: 10))
        app.buttons["Golden Hour"].tap(); sleep(2)
        shot(app, "store-3-looks")
        app.buttons["done"].tap(); XCTAssertTrue(app.buttons["done"].waitForNonExistence(timeout: 10)); sleep(1)
        app.buttons["export"].tap()
        XCTAssertTrue(app.buttons["start-export"].waitForExistence(timeout: 10)); sleep(1)
        shot(app, "store-4-export")
    }
}
