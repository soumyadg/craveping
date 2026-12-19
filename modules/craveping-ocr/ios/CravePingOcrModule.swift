// On-device OCR for a screenshot the user shares into CravePing
// (e.g. a reel frame showing the restaurant name). Apple Vision
// only: no network, no cost, image never leaves the phone.
import ExpoModulesCore
import UIKit
import Vision

public final class CravePingOcrModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CravePingOcr")

    AsyncFunction("recognizeText") { (uri: String, languages: [String]) -> [String] in
      // Two sources, both transient, nothing stored:
      // 1) a screenshot file the user shared into CravePing;
      // 2) Instagram's own preview image URL (og:image, CDN-host
      //    allowlisted) for automatic caption-less matching.
      // The reel video is never downloaded or frame-extracted.
      let image: UIImage?
      if uri.hasPrefix("https://") {
        guard let url = URL(string: uri),
              let host = url.host,
              host.hasSuffix("cdninstagram.com") || host.hasSuffix("fbcdn.net"),
              let data = try? Data(contentsOf: url),
              data.count < 5_000_000 else {
          throw Exception(name: "CravePingOcr", description: "Preview image unavailable.")
        }
        image = UIImage(data: data)
      } else {
        let path = uri.hasPrefix("file://")
          ? String(uri.dropFirst("file://".count)).removingPercentEncoding ?? uri
          : uri
        image = UIImage(contentsOfFile: path)
      }
      guard let image, let cgImage = image.cgImage else {
        throw Exception(name: "CravePingOcr", description: "Could not read that image.")
      }
      let request = VNRecognizeTextRequest()
      request.recognitionLevel = .accurate
      request.usesLanguageCorrection = true
      if !languages.isEmpty {
        request.recognitionLanguages = languages
      }
      let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
      try handler.perform([request])
      let lines = (request.results ?? []).compactMap {
        $0.topCandidates(1).first?.string
      }
      return lines
    }
  }
}
