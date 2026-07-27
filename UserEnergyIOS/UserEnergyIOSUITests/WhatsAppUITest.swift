import XCTest

class WhatsAppUITest: BaseWriteTest {

    let appBundleId = "net.whatsapp.WhatsApp"
    let automationDelay: TimeInterval = 2.0

    func testSendMessage() throws {
        // Retrieve message size from environment (e.g. from xcodebuild arguments)
        let messageSizeString = ProcessInfo.processInfo.environment["MESSAGE_SIZE"] ?? "SHORT"
        
        guard let messageType = TextMessage(sizeName: messageSizeString) else {
            XCTFail("Invalid message size provided: \(messageSizeString)")
            return
        }
        
        let app = XCUIApplication(bundleIdentifier: appBundleId)
        app.launch()
        
        // Wait for app to settle
        Thread.sleep(forTimeInterval: automationDelay)
        
        // DEBUG: the naive `.cells.firstMatch` matched a zero-height cell (a header/
        // separator, not an actual chat row) — dump the tree to find real chat rows.
        print("USERENERGY_DEBUG_TREE_BEGIN")
        print(app.debugDescription)
        print("USERENERGY_DEBUG_TREE_END")

        // Find the first chat cell with actual height (skips zero-height header/separator
        // cells that `.cells.firstMatch` can otherwise match).
        guard let firstChat = app.cells.allElementsBoundByIndex.first(where: { $0.frame.height > 0 }) else {
            XCTFail("Could not find the first chat.")
            return
        }
        firstChat.tap()

        // Wait for the chat to open
        Thread.sleep(forTimeInterval: 1.0)

        // DEBUG: verify we're in a real chat with the right contact/field before ever
        // typing or sending anything for real.
        let safetyCheck = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        safetyCheck.lifetime = .keepAlways
        safetyCheck.name = "chat_opened"
        add(safetyCheck)
        if ProcessInfo.processInfo.environment["DRY_RUN"] == "1" {
            app.terminate()
            return
        }

        // Find the text field. It's usually a TextView or TextField.
        // In iOS XCUITest, it might be textViews or textFields.
        let messageField = app.textViews.firstMatch
        if !messageField.exists {
            // Fallback to textFields
            let altMessageField = app.textFields.firstMatch
            if altMessageField.exists {
                // 50ms/char, matching Android's typeMessage() pace instead of an instant paste.
                typeTextSlowly(messageType.rawValue, into: altMessageField)
            } else {
                XCTFail("Could not find message input field.")
            }
        } else {
            typeTextSlowly(messageType.rawValue, into: messageField)
        }
        
        // Find and tap the Send button
        let sendButton = app.buttons["Send"].firstMatch
        if sendButton.waitForExistence(timeout: 2.0) {
            sendButton.tap()
        } else {
            // Sometimes it's just an icon without "Send" label. We can try grabbing the last button.
            // Using a heuristic: send is usually the rightmost button on the keyboard toolbar.
            print("Warning: Send button with label 'Send' not found. Ensure Accessibility Identifiers are correct.")
        }
        
        // Wait a bit before terminating
        Thread.sleep(forTimeInterval: 0.25)
        
        app.terminate()
        Thread.sleep(forTimeInterval: 1.0)
    }
}
