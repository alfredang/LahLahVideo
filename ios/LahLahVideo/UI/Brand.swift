import SwiftUI

/// Light is LahLah Ember, the look the LahLah phone apps share: warm paper, dark ink, white cards and one ember accent.
/// The clip colours, and everything in dark, come from src/styles/tokens.css.
enum Brand {
    static func dual(_ light: String, _ dark: String) -> Color { Color(UIColor { UIColor(hex: $0.userInterfaceStyle == .dark ? dark : light) }) }
    static let ember = Color(UIColor(hex: "#e8743b"))
    static let onEmber = Color(UIColor(hex: "#1c1b19"))
    /// Ember for text, icons and controls: deeper, so it stays readable when small.
    static let emberInk = dual("#b24a18", "#f3a27a")
    static let back = dual("#f3f1eb", "#141417")
    static let panel = dual("#ffffff", "#1f1f24")
    static let ink = dual("#1c1b19", "#f2f2f5")
    static let muted = dual("#6b6961", "#a5a5b0")
    static let line = dual("#e4e0d6", "#ffffff24")
    static let video = dual("#cddffa", "#2c456e")
    static let text = dual("#e3d7fb", "#4a3a75")
    static let sticker = dual("#fce4c3", "#6b4a1f")
    static let audio = dual("#cdeedd", "#23573f")
}

/// The theme chosen in Settings. Light unless the user picks another.
enum Appearance: String, CaseIterable, Identifiable {
    case light, dark, system
    static let key = "appearance"
    var id: Self { self }
    var title: String { rawValue.capitalized }
    var style: UIUserInterfaceStyle { self == .light ? .light : self == .dark ? .dark : .unspecified }
}

/// Sets the theme on the window, so the editor, sheets and alerts follow it, and going back to System takes effect at once
/// (`preferredColorScheme` does neither reliably).
struct WindowAppearance: UIViewRepresentable {
    let appearance: Appearance
    func makeUIView(context: Context) -> Probe { Probe() }
    func updateUIView(_ v: Probe, context: Context) { v.style = appearance.style }
    final class Probe: UIView {
        var style: UIUserInterfaceStyle = .light { didSet { window?.overrideUserInterfaceStyle = style } }
        override func didMoveToWindow() { super.didMoveToWindow(); window?.overrideUserInterfaceStyle = style }
    }
}

struct EmberButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.headline).foregroundStyle(Brand.onEmber).padding(.horizontal, 18).padding(.vertical, 12)
            .background(Brand.ember.opacity(configuration.isPressed ? 0.8 : 1), in: RoundedRectangle(cornerRadius: 14))
    }
}
