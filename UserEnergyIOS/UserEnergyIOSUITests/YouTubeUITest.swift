import XCTest

class YouTubeUITest: BaseWriteTest {

    let appBundleId = "com.google.ios.youtube"
    let automationDelay: TimeInterval = 2.0
    // Same video the Android YouTubeTest opens, see YouTubeActivity.YOUTUBE_VIDEO_ID.
    let videoId = "xOMMV_qXcQ8"

    enum Resolution: String {
        case highest = "HIGHEST", high = "HIGH", medium = "MEDIUM", low = "LOW"
    }

    func testPlayVideo() throws {
        // Read environment variables (default to 30s / highest, matching Android's defaults)
        let durationStr = ProcessInfo.processInfo.environment["DURATION"] ?? "S30"
        let durationMs = durationStringToMs(durationStr)
        let resolution = Resolution(rawValue: (ProcessInfo.processInfo.environment["RESOLUTION"] ?? "HIGHEST").uppercased()) ?? .highest

        XCUIDevice.shared.orientation = .portrait
        openVideoDeepLink()

        let app = XCUIApplication(bundleIdentifier: appBundleId)
        var cameToForeground = app.wait(for: .runningForeground, timeout: 20.0)
        if !cameToForeground {
            // Universal link resolution to the YouTube app is occasionally slow on cold
            // launch; retry once before giving up.
            print("YouTube didn't come to foreground in time, retrying the deep link once...")
            openVideoDeepLink()
            cameToForeground = app.wait(for: .runningForeground, timeout: 20.0)
        }
        Thread.sleep(forTimeInterval: automationDelay)

        // Force landscape so YouTube switches into its fullscreen player, mirroring
        // Android's device.setOrientationLeft() in YouTubeTest.play_video().
        XCUIDevice.shared.orientation = .landscapeLeft
        Thread.sleep(forTimeInterval: 2.0)

        // 1. Set quality (best-effort, mirrors Android's setVideoQuality() which is also
        // wrapped in try/catch and just logs on failure rather than failing the test).
        setVideoQuality(app: app, resolution: resolution)

        // 2. Skip to 2/3 of the video (mirrors Android's skipToTwoThirds()).
        skipToTwoThirds(app: app)

        // Sleep for the requested duration to measure power
        print("Playing YouTube video \(videoId) for \(durationMs) ms...")
        Thread.sleep(forTimeInterval: TimeInterval(durationMs) / 1000.0)

        // Cleanup
        app.terminate()
        XCUIDevice.shared.orientation = .portrait
        Thread.sleep(forTimeInterval: 1.0)
    }

    // Opens the player's "Player settings" sheet and selects a quality tier. The sheet's
    // rows and the quality list itself expose no accessibility labels or individual
    // cells (confirmed empirically: 0 cells/tables/collectionViews/switches, and no
    // buttons/otherElements/staticTexts carry per-row text either), so this taps by
    // position, same positional assumption Android's setVideoQuality() makes for its
    // own settings menu. Calibrated live: fraction 0.08 = Auto, fraction ~0.22 lands on
    // the first real resolution row below Auto (confirmed: "1440p60 HDR", the best
    // available for this video) — matching Android's own "Auto = index 0, highest =
    // index 1" convention. The list re-scrolls to keep the current selection visible
    // each time it's reopened, so lower tiers below the first real row can't be
    // reliably calibrated the same way; HIGH/MEDIUM/LOW below are untested best-effort,
    // same spirit as Android's own try/catch-and-log fallback for this exact step.
    private func setVideoQuality(app: XCUIApplication, resolution: Resolution) {
        guard let resolutionList = openAdvancedResolutionList(app: app) else {
            print("Set Quality Failed: could not reach the Advanced resolution list")
            return
        }
        let targetYFraction: CGFloat
        switch resolution {
        case .highest: targetYFraction = 0.22 // confirmed: highest available (e.g. 1440p60 HDR)
        case .high: targetYFraction = 0.36    // untested best-effort
        case .medium: targetYFraction = 0.5   // untested best-effort
        case .low: targetYFraction = 0.92     // untested best-effort
        }
        resolutionList.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: targetYFraction)).tap()
        print("Selected quality tier \(resolution.rawValue)")
        Thread.sleep(forTimeInterval: 1.0)
    }

    // Navigates Settings -> Quality -> Advanced and returns the resolution list element.
    private func openAdvancedResolutionList(app: XCUIApplication) -> XCUIElement? {
        let center = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let settingsButton = app.buttons["id.player.overflow.button"]

        // `.isHittable` (not `.exists`) since the controls can remain in the accessibility
        // tree for a moment after they've already visually faded out.
        var controlsVisible = settingsButton.isHittable
        var revealAttempts = 0
        while !controlsVisible && revealAttempts < 4 {
            center.tap()
            Thread.sleep(forTimeInterval: 0.3)
            controlsVisible = settingsButton.isHittable
            revealAttempts += 1
        }
        guard controlsVisible else { return nil }
        settingsButton.tap()
        Thread.sleep(forTimeInterval: 1.0)

        let sheetRows = app.buttons.allElementsBoundByIndex
            .filter { $0.frame.width == 400 && $0.frame.height == 48 }
            .sorted { $0.frame.origin.y < $1.frame.origin.y }
        guard let qualityRow = sheetRows.first else { return nil }
        qualityRow.tap()
        Thread.sleep(forTimeInterval: 1.0)

        guard let firstScreenList = app.buttons.allElementsBoundByIndex
            .first(where: { $0.frame.width == 400 && $0.frame.height > 100 }) else { return nil }
        firstScreenList.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65)).tap()
        Thread.sleep(forTimeInterval: 1.0)

        return app.buttons.allElementsBoundByIndex.first(where: { $0.frame.width == 400 && $0.frame.height > 300 })
    }

    // Seeks to roughly 2/3 through the video using the player's scrubber, mirroring
    // Android's skipToTwoThirds() which drags the SeekBar to 66% of its width.
    private func skipToTwoThirds(app: XCUIApplication) {
        let center = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let scrubber = app.otherElements["id.player.scrubber.slider"]

        // `.exists` only checks tree membership, not visual presence — the scrubber view
        // apparently stays in the accessibility tree for a moment after it's already
        // faded out, so a screenshot taken right after an `.exists` check showed no
        // controls on screen at all. `.isHittable` also verifies it's actually visible
        // and interactive right now.
        var controlsVisible = scrubber.isHittable
        var revealAttempts = 0
        while !controlsVisible && revealAttempts < 4 {
            center.tap()
            Thread.sleep(forTimeInterval: 0.3)
            controlsVisible = scrubber.isHittable
            revealAttempts += 1
        }
        guard controlsVisible else {
            print("Error skipping video: scrubber not found")
            return
        }

        // Per live guidance: the drag must start exactly on the scrubber thumb (not just
        // anywhere on the track, and not screen-center), otherwise the touch falls
        // through to the video surface and either does nothing or triggers YouTube's
        // "press and hold to fast-forward 2x" gesture instead. The X-axis math derived
        // from the scrubber's accessibility frame was verified correct against a real
        // screenshot (predicted thumb position matched the visible one exactly), but the
        // accessibility frame's Y-center was off — its hittable region apparently
        // extends further upward than the thin visual bar. 0.805 is the bar's real
        // vertical position, confirmed visually on this device.
        let scrubberFrame = scrubber.frame // {{62, 260}, {720, 56}} on this device
        let appFrame = app.frame
        let trackStartXFraction = scrubberFrame.minX / appFrame.width
        let trackWidthFraction = scrubberFrame.width / appFrame.width
        let yFraction: CGFloat = 0.805

        let currentFraction = parseElapsedFraction(scrubber.value as? String) ?? 0.0
        let startXFraction = trackStartXFraction + trackWidthFraction * currentFraction
        let endXFraction = trackStartXFraction + trackWidthFraction * 0.66

        let start = app.coordinate(withNormalizedOffset: CGVector(dx: startXFraction, dy: yFraction))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: endXFraction, dy: yFraction))
        start.press(forDuration: 0.5, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.1)
        print("Skipped to 2/3 of video. New value: \(scrubber.value ?? "unknown")")
        Thread.sleep(forTimeInterval: 2.0) // Wait for buffer after seek

        // Ensure playing (seeking sometimes pauses), matching Android's ensureVideoPlaying().
        // The same button/identifier is reused for both states; its label flips to "Play"
        // when paused.
        let playPauseButton = app.buttons["id.player.pause.button"]
        if playPauseButton.exists && playPauseButton.label.lowercased() == "play" {
            playPauseButton.tap()
        }
    }

    // Parses the scrubber's accessibility value, e.g. "15 seconds of 8 minutes 14
    // seconds", into an elapsed/total fraction.
    private func parseElapsedFraction(_ value: String?) -> Double? {
        guard let value = value else { return nil }
        let parts = value.components(separatedBy: " of ")
        guard parts.count == 2 else { return nil }
        guard let elapsed = parseDurationString(parts[0]), let total = parseDurationString(parts[1]), total > 0 else { return nil }
        return elapsed / total
    }

    private func parseDurationString(_ text: String) -> Double? {
        var totalSeconds = 0.0
        var foundAny = false
        let scanner = Scanner(string: text)
        while !scanner.isAtEnd {
            guard let number = scanner.scanDouble() else {
                _ = scanner.scanUpToCharacters(from: .decimalDigits)
                continue
            }
            let unitStart = scanner.currentIndex
            _ = scanner.scanUpToString(" ")
            let word = text[unitStart..<scanner.currentIndex].trimmingCharacters(in: .whitespaces).lowercased()
            if word.hasPrefix("hour") {
                totalSeconds += number * 3600
            } else if word.hasPrefix("minute") {
                totalSeconds += number * 60
            } else if word.hasPrefix("second") {
                totalSeconds += number
            }
            foundAny = true
        }
        return foundAny ? totalSeconds : nil
    }

    // Routes through our own app's "Open Deep Link" button (see ContentView.swift) since
    // XCUITest can't call UIApplication.open(_:) on a third-party app directly, and real
    // devices refuse to automate Safari as a relay. This mirrors Android's
    // YouTubeActivity.openYouTubeVideo(), which fires the same `vnd.youtube:<id>` intent
    // from within the instrumented app.
    private func openVideoDeepLink() {
        let mainApp = XCUIApplication()
        mainApp.launchEnvironment["OPEN_URL"] = "https://www.youtube.com/watch?v=\(videoId)"
        mainApp.launch()

        let openButton = mainApp.buttons["OpenDeepLinkButton"]
        if openButton.waitForExistence(timeout: 5.0) {
            openButton.tap()
        }

        Thread.sleep(forTimeInterval: 1.0)

        // The system may show a one-time "Open in YouTube?" confirmation the first time
        // this app opens another app via URL scheme; accept it if present.
        let openInYouTube = mainApp.buttons["Open"]
        if openInYouTube.waitForExistence(timeout: 2.0) {
            openInYouTube.tap()
        }
    }

    private func durationStringToMs(_ d: String) -> Int {
        switch d.uppercased() {
        case "S15": return 15000
        case "S30": return 30000
        case "S60": return 60000
        default: return 30000
        }
    }
}
