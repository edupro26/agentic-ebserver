import XCTest

class SignalUITest: BaseWriteTest {

    let appBundleId = "org.whispersystems.signal"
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

        // The top-of-list chat is NOT reliably the self-chat: on a device with other real
        // conversations present, the most-recent/pinned chat can be anyone (confirmed as a
        // real bug on WhatsApp's identical chat-list structure). Signal's self-chat is
        // always labeled "Note to Self", so target that explicitly instead of trusting
        // list order.
        let noteToSelf = app.staticTexts["Note to Self"]
        guard noteToSelf.waitForExistence(timeout: 3.0) else {
            XCTFail("Could not find the 'Note to Self' chat entry.")
            return
        }
        noteToSelf.tap()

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

        // Find the message entry field.
        let messageField = app.textViews.firstMatch
        if !messageField.exists {
            let altMessageField = app.textFields.firstMatch
            if altMessageField.exists {
                typeTextSlowly(messageType.rawValue, into: altMessageField)
            } else {
                XCTFail("Could not find message input field.")
            }
        } else {
            typeTextSlowly(messageType.rawValue, into: messageField)
        }
        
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
