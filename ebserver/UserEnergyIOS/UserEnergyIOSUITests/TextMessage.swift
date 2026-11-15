import Foundation

public enum TextMessage: String {
    case long = "Lorem ipsum dolor sit amet, consectetuer adipiscing elit. Aenean commodo ligula eget dolor. Aenean massa. Cum sociis natoque penatibus et magnis dis parturient montes, nascetur ridiculus mus. Donec quam felis, ultricies nec, pellentesque eu, pretium quis, sem. Nulla consequat massa quis enim. Donec pede justo, fringilla vel, aliquet nec, vulputate eget, arcu. In enim justo, rhoncus ut, imperdiet a, venenatis vitae, justo. Nullam dictum felis eu pede mollis pretium. Integer tincidu"
    case medium = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed non urna vitae elit tristique tincidunt. Aliquam erat volutpat. Vivamus sit amet magna vel libero pulvinar suscipit non et velit. Suspendisse potenti"
    case short = "Lorem ipsum dolor sit amet, consectetur adipiscing elit. Integer nec odio vitae mauris hendrerit feugiat"
    case ack = "Yes"

    // `TextMessage(rawValue:)` matches against the message *content* (the raw string
    // above), not its size name — so `TextMessage(rawValue: "short")` always returns nil.
    // Every call site wants to look up by size name (from a MESSAGE_SIZE env var), so use
    // this instead.
    init?(sizeName: String) {
        switch sizeName.lowercased() {
        case "long": self = .long
        case "medium": self = .medium
        case "short": self = .short
        case "ack": self = .ack
        default: return nil
        }
    }
}
