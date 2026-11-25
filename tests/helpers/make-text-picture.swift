// Test helper (used only by the automatic tests): a picture with one line of white text with a
// black edge in the lower middle — like a subtitle. The ffmpeg on this Mac cannot draw text, so
// the Mac draws it (CoreText: works without a screen).
// Built by tests/subtitles.test.mjs:  xcrun swiftc -O make-text-picture.swift -o make-text-picture
// Usage: make-text-picture "the text" /path/out.png [width height]
import Foundation
import CoreGraphics
import CoreText
import ImageIO

let text = CommandLine.arguments[1]
let out = CommandLine.arguments[2]
let w = CommandLine.arguments.count > 4 ? Int(CommandLine.arguments[3]) ?? 1280 : 1280
let h = CommandLine.arguments.count > 4 ? Int(CommandLine.arguments[4]) ?? 720 : 720

let context = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
context.setFillColor(CGColor(red: 0.25, green: 0.25, blue: 0.25, alpha: 1))
context.fill(CGRect(x: 0, y: 0, width: w, height: h))

let attributes: [NSAttributedString.Key: Any] = [
    kCTFontAttributeName as NSAttributedString.Key: CTFontCreateWithName("Helvetica" as CFString, 44, nil),
    kCTForegroundColorAttributeName as NSAttributedString.Key: CGColor(gray: 1, alpha: 1),
    kCTStrokeWidthAttributeName as NSAttributedString.Key: -4.0, // filled and edged
    kCTStrokeColorAttributeName as NSAttributedString.Key: CGColor(gray: 0, alpha: 1),
]
let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: attributes))
let bounds = CTLineGetBoundsWithOptions(line, .useOpticalBounds)
context.textPosition = CGPoint(x: (CGFloat(w) - bounds.width) / 2, y: 80)
CTLineDraw(line, context)

let destination = CGImageDestinationCreateWithURL(URL(fileURLWithPath: out) as CFURL, "public.png" as CFString, 1, nil)!
CGImageDestinationAddImage(destination, context.makeImage()!, nil)
CGImageDestinationFinalize(destination)
