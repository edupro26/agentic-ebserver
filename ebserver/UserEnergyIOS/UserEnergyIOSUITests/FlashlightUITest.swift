import XCTest

class FlashlightUITest: BaseWriteTest {

    // Mirrors Android's FlashlightTest.runtest(): if power is OFF, just leave the torch
    // off and measure the baseline for the duration; otherwise turn it on at the
    // requested level, hold for the duration, then turn it off.
    func testRuntest() throws {
        let durationStr = (ProcessInfo.processInfo.environment["DURATION"] ?? "S15").uppercased()
        let powerStr = (ProcessInfo.processInfo.environment["FLASHPOWER"] ?? "off").uppercased()

        let durationSeconds: TimeInterval
        switch durationStr {
        case "S15": durationSeconds = 15
        case "S30": durationSeconds = 30
        case "S60": durationSeconds = 60
        default: durationSeconds = 15
        }

        let app = XCUIApplication()
        // TEST_RUNNER_ environment variables only propagate to this UI test bundle's own
        // process, not to a separately-launched app instance — ContentView.swift (running
        // in the main UserEnergyIOS app process) never saw FLASHPOWER via
        // ProcessInfo.processInfo.environment. Explicitly set launchEnvironment instead,
        // the same technique already proven for YouTubeUITest's deep-link OPEN_URL.
        app.launchEnvironment["FLASHPOWER"] = powerStr
        app.launch()
        Thread.sleep(forTimeInterval: 1.0)

        let onButton = app.buttons["FlashlightOnButton"]
        let offButton = app.buttons["FlashlightOffButton"]

        if powerStr == "OFF" {
            offButton.tap()
            acceptCameraPermissionAlertIfPresent(app: app)
            Thread.sleep(forTimeInterval: durationSeconds)
        } else {
            onButton.tap()
            acceptCameraPermissionAlertIfPresent(app: app)
            Thread.sleep(forTimeInterval: 1.0)

            // VERIFY: "test passed" alone doesn't confirm the hardware actually responded
            // (e.g. no iPad model has a rear flash unit) — read the on-screen status text
            // and attach a screenshot so this is checked, not assumed.
            let status = app.staticTexts["TorchStatusLabel"]
            print("USERENERGY_VERIFY_TORCH_STATUS='\(status.exists ? status.label : "label not found")'")
            let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            attachment.lifetime = .keepAlways
            attachment.name = "torch_status"
            add(attachment)

            Thread.sleep(forTimeInterval: durationSeconds - 1.0)
            offButton.tap()
        }

        Thread.sleep(forTimeInterval: 0.5)
        app.terminate()
    }

    // The very first torch access ever on this device triggers a one-time system camera
    // permission alert; accept it so the run isn't left blocked on it.
    private func acceptCameraPermissionAlertIfPresent(app: XCUIApplication) {
        let alert = app.alerts.firstMatch
        if alert.waitForExistence(timeout: 2.0) {
            let allowButton = alert.buttons["OK"].exists ? alert.buttons["OK"] : alert.buttons["Allow"]
            if allowButton.exists {
                allowButton.tap()
            }
        }
    }
}
