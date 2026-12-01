// Checks the PHONE's engine code on a Mac, against real recordings (a simulator has no speech
// model for SpeechTranscriber, so the UI tests there script the words instead).
// SpeechRun.swift is compiled UNCHANGED from the iOS app; each recording is fed 100 ms at a time at
// speaking pace through its Feeder, as the microphone tap does, and the time from the last piece to
// the final text is printed.
//
//   S=../superagent-ios/SuperAgent/Sources/Features/Chat
//   swiftc -O -parse-as-library -swift-version 5 -o /tmp/speechrun-check \
//     app/scripts/dictation-bench/speechrun-check.swift $S/SpeechRun.swift
//   /tmp/speechrun-check .superagent/dictation/samples/*.wav
//
// 2026-12-01, 8 recordings: 38-145 ms from stop to final text, the same words as native/dictate.
import AVFoundation
import Foundation
import Speech

@main struct Check {
    static func main() async {
        let paths = Array(CommandLine.arguments.dropFirst())
        guard await SpeechTranscriber.isAvailable else { print("SpeechTranscriber not available here"); return }
        for path in paths {
            let t0 = Date()
            guard let f = try? AVAudioFile(forReading: URL(fileURLWithPath: path)),
                  let run = try? await SpeechRun.make(locale: Locale(identifier: "en-US"), onText: { _ in }) else { print("setup failed"); continue }
            let chunk = AVAudioFrameCount(f.processingFormat.sampleRate / 10)
            var first: Double?
            while f.framePosition < f.length, let buf = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: chunk) {
                guard (try? f.read(into: buf)) != nil, buf.frameLength > 0 else { break }
                run.feeder.feed(buf)
                try? await Task.sleep(for: .milliseconds(100))
                if first == nil { first = Date().timeIntervalSince(t0) }
            }
            let stopAt = Date()
            let text = await run.finish()
            let ms = Int(Date().timeIntervalSince(stopAt) * 1000)
            print("\(URL(fileURLWithPath: path).lastPathComponent)\t\(ms) ms\t\(text)")
        }
    }
}
