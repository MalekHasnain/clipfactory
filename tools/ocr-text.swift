// Reads the text of picture files with the Mac's own text recognition (the Vision framework).
// No network, no AI service, no cost.
//
// Usage:   ocr-text [--lang en-US] /absolute/path/picture.png [/absolute/path/another.jpg …]
// Output:  one JSON line per picture:
//          {"file":"…","lines":[{"text":"…","x":0.10,"y":0.02,"w":0.80,"h":0.04}]}
//          x, y = left and BOTTOM edge of the text box as a share of the picture (0…1),
//          w, h = width and height as a share of the picture.
//          {"file":"…","error":"…"} when a picture cannot be read.
// Built once by the app with:  swiftc -O tools/ocr-text.swift -o bin/ocr-text
import Foundation
import Vision

var language = "en-US"
var detectLanguage = false
var files: [String] = []
var args = Array(CommandLine.arguments.dropFirst())
while !args.isEmpty {
    let a = args.removeFirst()
    if a == "--lang", !args.isEmpty { language = args.removeFirst() } else if a == "--detect-language" { detectLanguage = true } else { files.append(a) }
}

func rounded(_ v: CGFloat) -> Double { Double((v * 1000).rounded() / 1000) }

for file in files {
    var out: [String: Any] = ["file": file, "lines": [[String: Any]]()]
    do {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false // the exact words on screen, not a corrected guess
        if detectLanguage { request.automaticallyDetectsLanguage = true } else { request.recognitionLanguages = [language] }
        let handler = VNImageRequestHandler(url: URL(fileURLWithPath: file), options: [:])
        try handler.perform([request])
        let lines = (request.results ?? []).map { obs -> [String: Any] in
            let b = obs.boundingBox
            return ["text": obs.topCandidates(1).first?.string ?? "", "x": rounded(b.minX), "y": rounded(b.minY), "w": rounded(b.width), "h": rounded(b.height)]
        }
        out["lines"] = lines
    } catch {
        out["error"] = "\(error)"
    }
    let data = try! JSONSerialization.data(withJSONObject: out)
    print(String(data: data, encoding: .utf8)!)
}
