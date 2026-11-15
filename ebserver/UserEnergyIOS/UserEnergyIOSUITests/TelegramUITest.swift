import XCTest

class TelegramUITest: BaseWriteTest {

    let appBundleId = "ph.telegra.Telegraph"
    let automationDelay: TimeInterval = 2.0

    func testSendMessage() throws {
        let messageSizeString = ProcessInfo.processInfo.environment["MESSAGE_SIZE"] ?? "SHORT"
        
        guard let messageType = TextMessage(sizeName: messageSizeString) else {
            XCTFail("Invalid message size provided: \(messageSizeString)")
            return
        }
        
        let app = XCUIApplication(bundleIdentifier: appBundleId)
        app.launch()

        Thread.sleep(forTimeInterval: automationDelay)

        // The top-of-list chat is NOT reliably a self-chat (confirmed: on this iPad, the
        // first chat is a real contact/group). Telegram's actual self-chat equivalent is
        // "Saved Messages", reached via Settings -> Saved Messages, never through the chat
        // list itself. Telegram's tab bar icons (Contacts/Calls/Chats/Settings) expose no
        // accessibility labels or identifiers on this build, so the Settings tab is reached
        // by tapping its normalized position — NOTE: this offset is relative to the sidebar
        // column width in iPad's split-view layout (fraction of the full app frame, not of
        // a single-column screen), so it will need recalibration if run on iPhone, which
        // has no sidebar and lays the tab bar across the full screen width.
        let settingsTabCoordinate = app.coordinate(withNormalizedOffset: CGVector(dx: 0.237, dy: 0.950))
        settingsTabCoordinate.tap()
        Thread.sleep(forTimeInterval: 1.5)

        let savedMessagesRow = app.otherElements["Saved Messages"]
        guard savedMessagesRow.waitForExistence(timeout: 3.0) else {
            XCTFail("Could not find the 'Saved Messages' row in Settings.")
            return
        }
        savedMessagesRow.tap()

        Thread.sleep(forTimeInterval: 1.0)

        // DEBUG: verify we're in a real chat before ever typing or sending anything.
        let safetyCheck = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        safetyCheck.lifetime = .keepAlways
        safetyCheck.name = "chat_opened"
        add(safetyCheck)
        if ProcessInfo.processInfo.environment["DRY_RUN"] == "1" {
            app.terminate()
            return
        }

        // `.textViews.firstMatch` is unreliable here: on iPad, Settings' navigation stack
        // in the split-view sidebar can retain an unrelated screen (e.g. "My Profile" and
        // its Bio field) from earlier navigation, whose TextView exists in the accessibility
        // tree simultaneously with the real composer and can sort first — but it isn't
        // actually on screen, so it isn't hittable (confirmed live: typing failed with "Not
        // hittable"). Pick the first textView that's actually hittable instead.
        guard let messageField = app.textViews.allElementsBoundByIndex.first(where: { $0.isHittable }) else {
            XCTFail("Could not find message input field.")
            return
        }
        typeTextSlowly(messageType.rawValue, into: messageField)
        
        // Find the send button.
        let sendButton = app.buttons["Send"].firstMatch
        if sendButton.waitForExistence(timeout: 2.0) {
            sendButton.tap()
        }
        
        Thread.sleep(forTimeInterval: 0.25)
        
        app.terminate()
        Thread.sleep(forTimeInterval: 1.0)
    }
}
