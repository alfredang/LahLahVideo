import CoreImage
import UIKit

extension UIColor {
    /// "#rrggbb" or "#rrggbbaa"
    convenience init(hex: String) {
        let s = hex.trimmingCharacters(in: CharacterSet(charactersIn: "# "))
        let v = UInt64(s, radix: 16) ?? 0
        let a = s.count == 8
        func part(_ shift: UInt64) -> CGFloat { CGFloat((v >> shift) & 0xff) / 255 }
        self.init(red: part(a ? 24 : 16), green: part(a ? 16 : 8), blue: part(a ? 8 : 0), alpha: a ? part(0) : 1)
    }
}

/// Text and stickers drawn to an image at k output pixels per reference pixel (see src/lib/raster.ts).
enum Raster {
    static func image(_ c: Clip, canvasWidth: CGFloat, k: CGFloat) -> UIImage? {
        if c.type == .sticker, let s = c.sticker { return sticker(s, k: k) }
        if c.type == .text, let t = c.text, !t.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return text(t, maxWidth: canvasWidth * 0.88, k: k) }
        return nil
    }

    static func font(_ s: TextStyle, size: CGFloat) -> UIFont {
        var f: UIFont
        if s.font.hasPrefix("Arial Black") { f = .systemFont(ofSize: size, weight: .black) }
        else if s.font.hasPrefix("Georgia") { f = UIFont(name: s.bold ? "Georgia-Bold" : "Georgia", size: size) ?? .systemFont(ofSize: size) }
        else if s.font.hasPrefix("Trebuchet") { f = UIFont(name: s.bold ? "TrebuchetMS-Bold" : "TrebuchetMS", size: size) ?? .systemFont(ofSize: size) }
        else { f = .systemFont(ofSize: size, weight: s.bold ? .bold : .medium) }
        if s.italic == true, let d = f.fontDescriptor.withSymbolicTraits(f.fontDescriptor.symbolicTraits.union(.traitItalic)) { f = UIFont(descriptor: d, size: size) }
        return f
    }

    private static func render(_ size: CGSize, _ draw: (CGContext) -> Void) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        format.preferredRange = .standard
        return UIGraphicsImageRenderer(size: size, format: format).image { draw($0.cgContext) }
    }

    static func text(_ s: TextStyle, maxWidth: CGFloat, k: CGFloat) -> UIImage {
        let size = max(8, s.size * k)
        let para = NSMutableParagraphStyle()
        para.alignment = s.align == "left" ? .left : s.align == "right" ? .right : .center
        para.minimumLineHeight = size * 1.2
        para.maximumLineHeight = size * 1.2
        let base: [NSAttributedString.Key: Any] = [.font: font(s, size: size), .paragraphStyle: para, .foregroundColor: UIColor(hex: s.color)]
        let fill = NSAttributedString(string: s.content, attributes: base)
        let box = fill.boundingRect(with: CGSize(width: maxWidth * k, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
        let pad = s.bg != nil ? size * 0.35 : s.stroke != nil ? size * 0.12 : size * 0.05
        let canvas = CGSize(width: ceil(box.width + pad * 2 + 2), height: ceil(box.height + pad * 2))
        let area = CGRect(x: pad, y: pad, width: canvas.width - pad * 2, height: canvas.height - pad * 2)
        return render(canvas) { _ in
            if let bg = s.bg {
                UIColor(hex: bg).setFill()
                UIBezierPath(roundedRect: CGRect(origin: .zero, size: canvas), cornerRadius: size * 0.25).fill()
            }
            if let stroke = s.stroke {
                var a = base
                a[.strokeColor] = UIColor(hex: stroke)
                a[.strokeWidth] = 14 // percent of the font size, as on the desktop
                NSAttributedString(string: s.content, attributes: a).draw(with: area, options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
            }
            fill.draw(with: area, options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
        }
    }

    static func sticker(_ emoji: String, k: CGFloat) -> UIImage {
        let size = 220 * k
        let str = NSAttributedString(string: emoji, attributes: [.font: UIFont.systemFont(ofSize: size)])
        let b = str.size()
        let side = ceil(size * 1.3)
        return render(CGSize(width: side, height: side)) { _ in str.draw(at: CGPoint(x: (side - b.width) / 2, y: (side - b.height) / 2)) }
    }
}
