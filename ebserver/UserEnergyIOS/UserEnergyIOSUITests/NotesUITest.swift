import XCTest

// Replaces Android's GoogleKeepTest: Google Keep isn't available/downloadable on this
// device, so this uses Apple's built-in Notes app instead (no install or login needed).
// Mirrors the same shape: create a note, type the message, briefly let it sit, then
// erase the text before finishing, same as Android's create_note() + eraseText().
class NotesUITest: BaseWriteTest {

    let appBundleId = "com.apple.mobilenotes"
    let automationDelay: TimeInterval = 2.0

    func testCreateNote() throws {
        let messageSizeString = ProcessInfo.processInfo.environment["MESSAGE"] ?? "SHORT"
        guard let messageType = TextMessage(sizeName: messageSizeString) else {
            XCTFail("Invalid message size provided: \(messageSizeString)")
            return
        }

        let app = XCUIApplication(bundleIdentifier: appBundleId)
        app.launch()
        Thread.sleep(forTimeInterval: automationDelay)

        app.buttons["New note"].tap()
        Thread.sleep(forTimeInterval: 1.0)

        let noteBody = app.textViews["Note"]
        guard noteBody.waitForExistence(timeout: 5.0) else {
            XCTFail("Could not find the note body text view.")
            return
        }
        // A new note auto-focuses its text view with the keyboard already up. Type at
        // the same 50ms/char pace as Android's typeMessage(), not XCTest's instant
        // typeText(), to simulate a human actually writing.
        typeTextSlowly(messageType.rawValue, into: noteBody)

        // VERIFY: confirm the text actually landed rather than assuming the keystrokes
        // went somewhere useful.
        print("USERENERGY_VERIFY_NOTE_TEXT_AFTER_TYPING='\(noteBody.value ?? "nil")'")
        let afterTyping = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        afterTyping.lifetime = .keepAlways
        afterTyping.name = "after_typing"
        add(afterTyping)

        // Brief dwell so the note visibly sits with the text before it gets erased.
        Thread.sleep(forTimeInterval: 3.0)

        // Erase the text before finishing, matching Android's eraseText(). No native
        // "select all" gesture needed: sending one backspace per typed character is
        // simple and reliable.
        noteBody.typeText(String(repeating: "\u{8}", count: messageType.rawValue.count))
        Thread.sleep(forTimeInterval: 0.5)

        // VERIFY: confirm the erase actually worked.
        print("USERENERGY_VERIFY_NOTE_TEXT_AFTER_ERASE='\(noteBody.value ?? "nil")'")

        // iPad's Notes layout (sidebar/split-view) has no "Done" button — the note just
        // auto-saves — while iPhone's single-column layout needs it tapped to exit
        // editing. Best-effort: tap it if present, otherwise app.terminate() below closes
        // things regardless (the note is already saved either way).
        let doneButton = app.buttons["Done"]
        if doneButton.exists {
            doneButton.tap()
        }
        Thread.sleep(forTimeInterval: 0.5)
        app.terminate()
    }
}
