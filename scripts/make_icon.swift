import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Renders the LahLah Video icon in the LahLah family style (same paper, white disc and ember ring
// as LahLah Voice's scripts/make_icon.swift): a video camera in the ring, centred.
// Usage: swift scripts/make_icon.swift <output.png> [--rounded | --foreground]
// App Store icons must be opaque and square. The macOS icon gets its own rounded shape.
// --foreground is Android's adaptive icon layer: no paper, and small enough for every mask.

let arguments = CommandLine.arguments
let output = URL(fileURLWithPath: arguments[1])
let rounded = arguments.contains("--rounded")
let foreground = arguments.contains("--foreground")
let size = 1024
let side = CGFloat(size)

let space = CGColorSpace(name: CGColorSpace.sRGB)!
let alpha: CGImageAlphaInfo = rounded || foreground ? .premultipliedLast : .noneSkipLast
let context = CGContext(
    data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space,
    bitmapInfo: alpha.rawValue)!

func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor {
    CGColor(colorSpace: space, components: [r, g, b, a])!
}

let ink = color(0.11, 0.106, 0.098)
let ember = color(0.91, 0.455, 0.231)

if rounded {
    // macOS icon grid: 824pt shape centred in the 1024pt canvas.
    let inset: CGFloat = 100
    let rect = CGRect(x: inset, y: inset, width: side - 2 * inset, height: side - 2 * inset)
    context.addPath(CGPath(roundedRect: rect, cornerWidth: 185, cornerHeight: 185, transform: nil))
    context.clip()
}

// Background: warm paper.
let background = CGGradient(
    colorsSpace: space,
    colors: [color(0.985, 0.978, 0.958), color(0.925, 0.912, 0.878)] as CFArray,
    locations: [0, 1])!
if !foreground {
    context.drawLinearGradient(
        background, start: CGPoint(x: 0, y: side), end: CGPoint(x: side, y: 0), options: [])
}

// Everything below is drawn on a 1024 grid, scaled down to fit the macOS shape or Android's masks.
if rounded || foreground {
    let scale: CGFloat = foreground ? 0.76 : 0.8
    context.translateBy(x: side / 2, y: side / 2)
    context.scaleBy(x: scale, y: scale)
    context.translateBy(x: -side / 2, y: -side / 2)
}

let ringCentre = CGPoint(x: 512, y: 512)
let ringRadius: CGFloat = 340

// The white disc, with a soft shadow.
context.saveGState()
context.setShadow(offset: CGSize(width: 0, height: -20), blur: 56, color: color(0, 0, 0, 0.2))
context.setFillColor(color(1, 1, 1))
context.addArc(center: ringCentre, radius: ringRadius, startAngle: 0, endAngle: .pi * 2, clockwise: false)
context.fillPath()
context.restoreGState()

// The ember ring.
context.setStrokeColor(ember)
context.setLineWidth(52)
context.addArc(center: ringCentre, radius: ringRadius - 26, startAngle: 0, endAngle: .pi * 2, clockwise: false)
context.strokePath()

// The video camera: a rounded body and a lens wedge, centred together.
context.setFillColor(ink)
context.setStrokeColor(ink)
let body = CGRect(x: ringCentre.x - 203, y: ringCentre.y - 128, width: 268, height: 256)
context.addPath(CGPath(roundedRect: body, cornerWidth: 52, cornerHeight: 52, transform: nil))
context.fillPath()
context.setLineWidth(30)
context.setLineJoin(.round)
let lens = CGMutablePath()
lens.move(to: CGPoint(x: ringCentre.x + 108, y: ringCentre.y + 36))
lens.addLine(to: CGPoint(x: ringCentre.x + 188, y: ringCentre.y + 100))
lens.addLine(to: CGPoint(x: ringCentre.x + 188, y: ringCentre.y - 100))
lens.addLine(to: CGPoint(x: ringCentre.x + 108, y: ringCentre.y - 36))
lens.closeSubpath()
context.addPath(lens)
context.drawPath(using: .fillStroke)

let image = context.makeImage()!
let destination = CGImageDestinationCreateWithURL(output as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(destination, image, nil)
CGImageDestinationFinalize(destination)
print("Wrote \(output.path)")
