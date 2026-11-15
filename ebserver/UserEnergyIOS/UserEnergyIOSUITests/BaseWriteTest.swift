import XCTest
import UIKit

class BaseWriteTest: XCTestCase {

    private var batterySamples: [(timestampMs: Int64, levelPercent: Int, state: String)] = []
    private var pollingActive = false
    private let batteryPollingQueue = DispatchQueue(label: "userenergy.batteryPolling")

    override func setUpWithError() throws {
        // Put setup code here. This method is called before the invocation of each test method in the class.

        // In UI tests it is usually best to stop immediately when a failure occurs.
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        // Put teardown code here. This method is called after the invocation of each test method in the class.
    }

    // Brackets the whole test (setUp + test method + tearDown), mirroring how the
    // Android side polls battery for the full duration of the instrumented test run.
    override func invokeTest() {
        startBatteryPolling()
        super.invokeTest()
        stopBatteryPollingAndReport()
    }

    private func startBatteryPolling() {
        UIDevice.current.isBatteryMonitoringEnabled = true
        batterySamples.removeAll()
        pollingActive = true
        batteryPollingQueue.async { [weak self] in
            while self?.pollingActive == true {
                self?.recordBatterySample()
                Thread.sleep(forTimeInterval: 1.0)
            }
        }
    }

    private func recordBatterySample() {
        let level = UIDevice.current.batteryLevel
        let percent = level < 0 ? -1 : Int((level * 100).rounded())
        let state: String
        switch UIDevice.current.batteryState {
        case .charging: state = "charging"
        case .full: state = "full"
        case .unplugged: state = "unplugged"
        default: state = "unknown"
        }
        let timestampMs = Int64(Date().timeIntervalSince1970 * 1000)
        batterySamples.append((timestampMs, percent, state))
    }

    private func stopBatteryPollingAndReport() {
        pollingActive = false
        // Give the polling loop a moment to exit its current sleep before we read the final sample.
        Thread.sleep(forTimeInterval: 1.1)
        recordBatterySample()

        print("USERENERGY_BATTERY_CSV_BEGIN")
        print("timestamp_ms,battery_level_percent,battery_state")
        for sample in batterySamples {
            print("\(sample.timestampMs),\(sample.levelPercent),\(sample.state)")
        }
        print("USERENERGY_BATTERY_CSV_END")
    }

    /// Helper function to type text in a more controlled manner if standard typeText() is too fast.
    func typeTextSlowly(_ text: String, into element: XCUIElement, delay: TimeInterval = 0.05) {
        element.tap()
        for char in text {
            element.typeText(String(char))
            Thread.sleep(forTimeInterval: delay)
        }
    }
}
