import XCTest

// iOS equivalent of Android's Util#setupGeneralParameters / Util#resetDefaultValues
// (Util.java). Handles the general parameters that have a real iOS implementation -
// brightness, theme, saving (Low Power Mode), and airplane mode (verified OFF only - see
// the Airplane Mode section below for why ON is refused). Refresh rate has no iOS
// implementation at all: this device (iPad Air M4) has a fixed 60Hz display, not
// ProMotion, so there is no user-facing refresh-rate setting to control regardless.
// UIModule.js filters unimplemented axes out of iOS's parameter combinations before this
// class is ever invoked, so their env vars are simply never set.
class SetGeneralParametersUITest: XCTestCase {

    func testSetupGeneralParameters() throws {
        applyBrightnessIfRequested()
        applyThemeIfRequested()
        applySavingIfRequested()
        applyAirplaneIfRequested()
    }

    // Android's resetDefaultValues deletes the underlying settings keys (screen_brightness,
    // ui_night_mode, low_power) so the OS falls back to its own built-in defaults, rather
    // than writing explicit values. iOS exposes no equivalent "delete to restore default" -
    // UIScreen.main.brightness and the Settings toggles only accept concrete values - so this
    // pins the closest reasonable stand-in: full brightness, the schedule-based "Automatic"
    // appearance restored (mirrors deleting ui_night_mode), Low Power Mode off, and airplane
    // mode off.
    func testResetDefaultValues() throws {
        applyBrightness(command: "FULL")
        applyTheme(command: "LIGHT", enableAutomaticSchedule: true)
        applySaving(command: "OFF")
        applyAirplane(command: "OFF")
    }

    // MARK: - Brightness
    //
    // UIScreen.main.brightness is only settable from within a foreground app process (no
    // devicectl/xctrace equivalent), so this drives the main app itself via the same
    // SetBrightnessButton/BRIGHTNESS-env-var path ContentView.swift already exposes.

    private func applyBrightnessIfRequested() {
        guard let raw = ProcessInfo.processInfo.environment["BRIGHTNESS"], !raw.isEmpty else { return }
        applyBrightness(command: raw)
    }

    private func applyBrightness(command: String) {
        let app = XCUIApplication()
        app.launchEnvironment["BRIGHTNESS"] = String(brightnessFraction(for: command))
        app.launch()
        Thread.sleep(forTimeInterval: 1.0)
        let button = app.buttons["SetBrightnessButton"]
        if button.waitForExistence(timeout: 5.0) {
            button.tap()
            Thread.sleep(forTimeInterval: 0.5)
        }
        app.terminate()
    }

    // Matches Android's Bright.java 0-255 scale exactly (FULL=255, HALF=127, ZERO=0 - the
    // three values this project's config.json actually defines) converted to the 0.0-1.0
    // range UIScreen.main.brightness expects, so both platforms apply numerically
    // equivalent brightness levels rather than an approximate 0/0.5/1 split.
    private func brightnessFraction(for command: String) -> Double {
        switch command.uppercased() {
        case "ZERO": return 0.0 / 255.0
        case "HALF": return 127.0 / 255.0
        case "FULL": return 255.0 / 255.0
        default: return 255.0 / 255.0
        }
    }

    // MARK: - Theme

    private func applyThemeIfRequested() {
        guard let raw = ProcessInfo.processInfo.environment["THEME"], !raw.isEmpty else { return }
        applyTheme(command: raw, enableAutomaticSchedule: false)
    }

    // enableAutomaticSchedule restores the schedule-based "Automatic" appearance switch,
    // which defaults ON and silently overrides a pinned light/dark selection later in the
    // day if left enabled - discovered live while wiring up the one-off SetThemeUITest.
    private func applyTheme(command: String, enableAutomaticSchedule: Bool) {
        let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        settings.launch()
        Thread.sleep(forTimeInterval: 1.5)

        let displayBrightness = settings.buttons["com.apple.settings.displayAndBrightness"]
        guard displayBrightness.waitForExistence(timeout: 5.0) else {
            settings.terminate()
            return
        }
        displayBrightness.tap()
        Thread.sleep(forTimeInterval: 1.5)

        let automatic = settings.switches["AUTOMATIC"]
        if enableAutomaticSchedule {
            if automatic.waitForExistence(timeout: 5.0) && (automatic.value as? String) == "0" {
                automatic.tap()
                Thread.sleep(forTimeInterval: 0.5)
            }
        } else {
            if automatic.waitForExistence(timeout: 5.0) && (automatic.value as? String) == "1" {
                automatic.tap()
                Thread.sleep(forTimeInterval: 0.5)
            }
            let targetIdentifier = command.uppercased() == "DARK" ? "DBSDeviceAppearanceOptionDark" : "DBSDeviceAppearanceOptionLight"
            let option = settings.buttons[targetIdentifier]
            if option.waitForExistence(timeout: 5.0), !option.isSelected {
                option.tap()
                Thread.sleep(forTimeInterval: 1.0)
            }
        }

        settings.terminate()
    }

    // MARK: - Saving (Low Power Mode)
    //
    // NOTE: enabling this forces iOS's Auto-Lock setting to 2 minutes with no way to set it
    // back to Never while Low Power Mode stays on (confirmed live via the accessibility
    // tree) - any experiment run under saving=ON needs to complete comfortably inside that
    // window or the device will lock and abort the test.

    private func applySavingIfRequested() {
        guard let raw = ProcessInfo.processInfo.environment["SAVING"], !raw.isEmpty else { return }
        applySaving(command: raw)
    }

    private func applySaving(command: String) {
        let wantsOn = command.uppercased() == "ON"
        let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        settings.launch()
        Thread.sleep(forTimeInterval: 1.5)

        let battery = settings.buttons["com.apple.settings.battery"]
        guard battery.waitForExistence(timeout: 5.0) else {
            settings.terminate()
            return
        }
        battery.tap()
        Thread.sleep(forTimeInterval: 1.5)

        let toggle = settings.switches["LOW_POWER_MODE_IDENTIFIER_SWITCH"]
        if toggle.waitForExistence(timeout: 5.0) {
            let isOn = (toggle.value as? String) == "1"
            if isOn != wantsOn {
                toggle.tap()
                Thread.sleep(forTimeInterval: 0.5)
            }
        }

        settings.terminate()
    }

    // MARK: - Airplane Mode
    //
    // SAFETY: real campaigns run unplugged from USB, over a wireless XCUITest connection to
    // the device. Enabling Airplane Mode turns off Wi-Fi along with cellular, severing that
    // exact connection mid-test - the device is left stuck in Airplane Mode with no way for
    // a later wireless invocation to reach it and turn it back off (needs a human to
    // physically reconnect USB or flip the switch by hand). UIModule.js's iOS parameter
    // filter already restricts this axis to "off" only; XCTFail here is a second line of
    // defense in case "on" ever reaches this class anyway.

    private func applyAirplaneIfRequested() {
        guard let raw = ProcessInfo.processInfo.environment["AIRPLANE"], !raw.isEmpty else { return }
        guard raw.uppercased() == "OFF" else {
            XCTFail("Refusing to enable Airplane Mode: it would sever the wireless XCUITest connection used for unattended campaigns. Airplane must stay OFF on iOS.")
            return
        }
        applyAirplane(command: "OFF")
    }

    private func applyAirplane(command: String) {
        let wantsOn = command.uppercased() == "ON"
        let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
        settings.launch()
        Thread.sleep(forTimeInterval: 1.5)

        let toggle = settings.switches["com.apple.settings.airplaneMode"]
        if toggle.waitForExistence(timeout: 5.0) {
            let isOn = (toggle.value as? String) == "1"
            if isOn != wantsOn {
                toggle.tap()
                Thread.sleep(forTimeInterval: 1.0)
            }
        }

        settings.terminate()
    }
}
