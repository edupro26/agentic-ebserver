import XCTest

class InstagramUITest: BaseWriteTest {

    let appBundleId = "com.burbn.instagram"
    let automationDelay: TimeInterval = 2.0

    func testRuntest() throws {
        let env = ProcessInfo.processInfo.environment
        let watchDurationMs = Double(env["DURATION_MS"] ?? "30000") ?? 30000.0
        let scrollEveryMs = Double(env["SCROLL_INTERVAL_MS"] ?? "5000") ?? 5000.0
        let likeEveryMs = Double(env["LIKE_INTERVAL_MS"] ?? "10000") ?? 10000.0

        let app = XCUIApplication(bundleIdentifier: appBundleId)
        // Terminate first so a stale state (e.g. a lead-gen form left open from a
        // previous run) doesn't carry over; a fresh launch should return to the home feed.
        app.terminate()
        Thread.sleep(forTimeInterval: 1.0)
        app.launch()

        Thread.sleep(forTimeInterval: automationDelay)
        attachScreenshot(name: "after_launch")

        let startTime = Date().timeIntervalSince1970
        let endTime = startTime + (watchDurationMs / 1000.0)

        var lastScrollTime = startTime
        var lastLikeTime = startTime

        // Event loop
        while Date().timeIntervalSince1970 < endTime {
            let currentTime = Date().timeIntervalSince1970

            if (currentTime - lastScrollTime) * 1000.0 >= scrollEveryMs {
                app.swipeUp()
                lastScrollTime = currentTime
                Thread.sleep(forTimeInterval: 0.5)
                attachScreenshot(name: "after_scroll")
            }

            if (currentTime - lastLikeTime) * 1000.0 >= likeEveryMs {
                likeCurrentPost(app: app)
                lastLikeTime = currentTime
                attachScreenshot(name: "after_like")
            }

            Thread.sleep(forTimeInterval: 0.5) // Small sleep to prevent tight loop
        }

        app.terminate()
        Thread.sleep(forTimeInterval: 1.0)
    }

    // Taps the current post's real like button by accessibility identifier, mirroring
    // Android's InstagramTest.runtest(), which searches for
    // resourceIdMatches(".*(row_feed_button_like|like_button).*") (falling back to
    // description/text containing "Like") and only clicks if found — never a blind tap.
    // A blind double-tap at screen-center was tried first and, live on device, ended up
    // navigating into an unrelated business profile and opening its lead-generation form
    // instead of liking a post, since the feed can show suggested profiles, ads, or video
    // posts (which don't always have a like row in the visible viewport) at that position.
    private func likeCurrentPost(app: XCUIApplication) {
        let likeButton = app.buttons["like-button"].firstMatch
        guard likeButton.isHittable else {
            print("Like button not found/visible, skipping like")
            return
        }
        likeButton.tap()
        print("Tapped like button")
    }

    private func attachScreenshot(name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.lifetime = .keepAlways
        attachment.name = name
        add(attachment)
    }
}
