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

        // The top-of-list chat is NOT reliably the self-chat: on a device with no prior
        // self-chat history (confirmed on iPad), the most-recent/pinned chat can be any
        // real conversation (e.g. a family group), which must never receive an automated
        // message. Instead, always go through New Chat -> the contact picker's own entry,
        // which WhatsApp always labels with "Message yourself" regardless of chat history
        // or device.
        let newChatButton = app.buttons["NavigationBar_NewChatButton"]
        guard newChatButton.waitForExistence(timeout: 3.0) else {
            XCTFail("Could not find New Chat button.")
            return
        }
        newChatButton.tap()
        Thread.sleep(forTimeInterval: 1.5)

        let selfChatCell = app.cells.matching(NSPredicate(format: "label CONTAINS[c] %@", "Message yourself")).firstMatch
        guard selfChatCell.waitForExistence(timeout: 3.0) else {
            XCTFail("Could not find the 'Message yourself' entry in the New Chat picker.")
            return
        }
        selfChatCell.tap()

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

        // `.textViews.firstMatch` is unreliable on iPad: the split-view sidebar's chat-list
        // search bar ('TokenizedSearchBar_TextView') remains in the tree alongside the open
        // chat and matches first, so typing landed in the search field instead of the
        // message composer (confirmed live). WhatsApp's real composer always carries the
        // identifier 'ChatBar_ComposerTextView' — target that explicitly.
        let messageField = app.textViews["ChatBar_ComposerTextView"]
        guard messageField.waitForExistence(timeout: 3.0) else {
            XCTFail("Could not find message input field.")
            return
        }
        typeTextSlowly(messageType.rawValue, into: messageField)
        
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
