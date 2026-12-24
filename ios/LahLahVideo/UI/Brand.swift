import SwiftUI

/// Colours from src/styles/tokens.css, light and dark.
enum Brand {
    static func dual(_ light: String, _ dark: String) -> Color { Color(UIColor { UIColor(hex: $0.userInterfaceStyle == .dark ? dark : light) }) }
    static let ember = Color(UIColor(hex: "#e8743b"))
    static let onEmber = Color(UIColor(hex: "#1a1a1e"))
    static let emberInk = dual("#ad4b1a", "#f3a27a")
    static let back = dual("#f1f1f3", "#141417")
    static let panel = dual("#ffffff", "#1f1f24")
    static let ink = dual("#1a1a1e", "#f2f2f5")
    static let muted = dual("#66666f", "#a5a5b0")
    static let line = dual("#14141e1f", "#ffffff24")
    static let video = dual("#cddffa", "#2c456e")
    static let text = dual("#e3d7fb", "#4a3a75")
    static let sticker = dual("#fce4c3", "#6b4a1f")
    static let audio = dual("#cdeedd", "#23573f")
}

struct EmberButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.headline).foregroundStyle(Brand.onEmber).padding(.horizontal, 18).padding(.vertical, 12)
            .background(Brand.ember.opacity(configuration.isPressed ? 0.8 : 1), in: RoundedRectangle(cornerRadius: 14))
    }
}
