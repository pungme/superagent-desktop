// dictate — Superagent's dictation engine: Apple's on-device SpeechAnalyzer +
// SpeechTranscriber (macOS 26+). Nothing it hears leaves the Mac; the speech
// model is Apple's, downloaded once by the system and shared with every app.
//
// One long-lived process, many dictations, so the model stays loaded between
// them. The app writes frames to stdin and reads JSON lines from stdout.
//
// stdin frames: 1 byte kind, 4 bytes little-endian length, payload.
//   'S' start a dictation   payload JSON {"id":n,"locale":"en-US","words":["Superagent",…]}
//   'A' audio               payload Float32 little-endian samples, 16 kHz mono
//   'E' end                 finish what was heard and say it
//   'X' cancel              throw the dictation away
// stdout lines:
//   {"t":"ready","locale":"en-US"}             once, when it can take audio
//   {"t":"assets","progress":0.4}              while the system downloads the model
//   {"t":"partial","id":n,"text":"…"}          the words so far (the end may change)
//   {"t":"final","id":n,"text":"…","ms":12}   everything, after 'E'; ms = end → text
//   {"t":"error","id":n?,"message":"…"}
//   {"t":"unavailable","message":"…"}          this Mac cannot (older macOS); the app falls back
//
// Bench: `dictate --file x.wav [--words a,b] [--realtime]` prints the final line
// for one 16 kHz mono 16-bit WAV.

import AVFoundation
import Foundation
import Speech

let out = FileHandle.standardOutput
let outLock = NSLock()

func say(_ obj: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return }
  outLock.lock()
  out.write(data)
  out.write("\n".data(using: .utf8)!)
  outLock.unlock()
}

let inputFormat = AVAudioFormat(
  commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!

@available(macOS 26, *)
final class Session: @unchecked Sendable {
  let id: Int
  let analyzer: SpeechAnalyzer
  let transcriber: any SpeechModule
  let builder: AsyncStream<AnalyzerInput>.Continuation
  let converter: AVAudioConverter?
  let target: AVAudioFormat
  var done = ""
  var volatile = ""
  var lastSaid = ""
  var reader: Task<Void, Never>?

  init(id: Int, analyzer: SpeechAnalyzer, transcriber: any SpeechModule,
       builder: AsyncStream<AnalyzerInput>.Continuation, target: AVAudioFormat) {
    self.id = id
    self.analyzer = analyzer
    self.transcriber = transcriber
    self.builder = builder
    self.target = target
    self.converter = target == inputFormat ? nil : AVAudioConverter(from: inputFormat, to: target)
  }

  var text: String {
    (done + volatile).replacingOccurrences(of: "  ", with: " ").trimmingCharacters(in: .whitespaces)
  }

  func feed(_ samples: [Float]) {
    guard !samples.isEmpty,
      let buf = AVAudioPCMBuffer(pcmFormat: inputFormat, frameCapacity: AVAudioFrameCount(samples.count))
    else { return }
    buf.frameLength = AVAudioFrameCount(samples.count)
    samples.withUnsafeBufferPointer { src in
      buf.floatChannelData![0].update(from: src.baseAddress!, count: samples.count)
    }
    guard let converter else {
      builder.yield(AnalyzerInput(buffer: buf))
      return
    }
    let ratio = target.sampleRate / inputFormat.sampleRate
    let cap = AVAudioFrameCount(Double(samples.count) * ratio) + 32
    guard let outBuf = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: cap) else { return }
    var given = false
    var err: NSError?
    converter.convert(to: outBuf, error: &err) { _, status in
      if given {
        status.pointee = .noDataNow
        return nil
      }
      given = true
      status.pointee = .haveData
      return buf
    }
    if err == nil, outBuf.frameLength > 0 { builder.yield(AnalyzerInput(buffer: outBuf)) }
  }
}

@available(macOS 26, *)
actor Engine {
  var session: Session?
  var locale = Locale(identifier: "en-US")
  var installed = Set<String>()

  func pickLocale(_ wanted: String?) async -> Locale {
    let asked = Locale(identifier: wanted ?? Locale.current.identifier)
    if let l = await SpeechTranscriber.supportedLocale(equivalentTo: asked) { return l }
    return await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US"))
      ?? Locale(identifier: "en-US")
  }

  /// Which of Apple's two models: SpeechTranscriber (the newer, long-form one)
  /// or DictationTranscriber (the keyboard's dictation). DICTATE_ENGINE picks.
  let useDictation = ProcessInfo.processInfo.environment["DICTATE_ENGINE"] == "dictation"

  func makeTranscriber(_ locale: Locale) -> any SpeechModule {
    if useDictation {
      return DictationTranscriber(
        locale: locale, contentHints: [.shortForm], transcriptionOptions: [.punctuation],
        reportingOptions: [.volatileResults, .frequentFinalization], attributeOptions: [])
    }
    return SpeechTranscriber(
      locale: locale, transcriptionOptions: [],
      reportingOptions: [.volatileResults, .fastResults], attributeOptions: [])
  }

  /// Each result as (text, final), whichever model made it.
  func results(_ m: any SpeechModule) -> AsyncThrowingStream<(String, Bool), Error> {
    AsyncThrowingStream { c in
      let t = Task {
        do {
          if let d = m as? DictationTranscriber {
            for try await r in d.results { c.yield((String(r.text.characters), r.isFinal)) }
          } else if let st = m as? SpeechTranscriber {
            for try await r in st.results { c.yield((String(r.text.characters), r.isFinal)) }
          }
          c.finish()
        } catch { c.finish(throwing: error) }
      }
      c.onTermination = { _ in t.cancel() }
    }
  }

  /// The model for a locale, downloaded by the system the first time.
  func ensureAssets(_ locale: Locale) async throws {
    if installed.contains(locale.identifier) { return }
    let t = makeTranscriber(locale)
    if let req = try await AssetInventory.assetInstallationRequest(supporting: [t]) {
      let progress = req.progress
      let watch = Task {
        while !Task.isCancelled && !progress.isFinished {
          say(["t": "assets", "progress": progress.fractionCompleted])
          try? await Task.sleep(nanoseconds: 300_000_000)
        }
      }
      try await req.downloadAndInstall()
      watch.cancel()
    }
    installed.insert(locale.identifier)
  }

  func warm(_ wanted: String?) async {
    do {
      locale = await pickLocale(wanted)
      try await ensureAssets(locale)
      say(["t": "ready", "locale": locale.identifier])
    } catch {
      say(["t": "error", "message": "Speech model: \(error.localizedDescription)"])
    }
  }

  func start(id: Int, wanted: String?, words: [String]) async {
    session?.builder.finish()
    session?.reader?.cancel()
    session = nil
    do {
      let loc = await pickLocale(wanted)
      try await ensureAssets(loc)
      let transcriber = makeTranscriber(loc)
      let target =
        await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) ?? inputFormat
      // The words the person is likely to say (project and agent names): given
      // to the analyzer up front, so the first words already know them.
      let ctx = AnalysisContext()
      if !words.isEmpty { ctx.contextualStrings[.general] = Array(words.prefix(100)) }
      let (input, builder) = AsyncStream<AnalyzerInput>.makeStream()
      let analyzer = SpeechAnalyzer(
        inputSequence: input, modules: [transcriber],
        options: SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .processLifetime),
        analysisContext: ctx)
      let s = Session(id: id, analyzer: analyzer, transcriber: transcriber, builder: builder, target: target)
      let stream = results(transcriber)
      s.reader = Task {
        do {
          for try await (piece, isFinal) in stream {
            if isFinal {
              s.done += piece
              s.volatile = ""
            } else {
              s.volatile = piece
            }
            let now = s.text
            if now != s.lastSaid {
              s.lastSaid = now
              say(["t": "partial", "id": id, "text": now])
            }
          }
        } catch {
          say(["t": "error", "id": id, "message": error.localizedDescription])
        }
      }
      session = s
    } catch {
      say(["t": "error", "id": id, "message": error.localizedDescription])
    }
  }

  func audio(_ samples: [Float]) { session?.feed(samples) }

  func end() async {
    guard let s = session else { return }
    session = nil
    let t0 = DispatchTime.now().uptimeNanoseconds
    s.builder.finish()
    do {
      try await s.analyzer.finalizeAndFinishThroughEndOfInput()
    } catch {
      say(["t": "error", "id": s.id, "message": error.localizedDescription])
    }
    await s.reader?.value
    let ms = Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000
    say(["t": "final", "id": s.id, "text": s.text, "ms": Int(ms.rounded())])
  }

  func cancel() async {
    guard let s = session else { return }
    session = nil
    s.builder.finish()
    await s.analyzer.cancelAndFinishNow()
    s.reader?.cancel()
  }
}

// --- stdin ----------------------------------------------------------------------

func readExactly(_ n: Int) -> Data? {
  var data = Data()
  while data.count < n {
    let chunk = FileHandle.standardInput.readData(ofLength: n - data.count)
    if chunk.isEmpty { return nil }
    data.append(chunk)
  }
  return data
}

func floats(_ d: Data) -> [Float] {
  d.withUnsafeBytes { raw in Array(raw.bindMemory(to: Float.self)) }
}

func wavSamples(_ path: String) -> [Float] {
  guard let d = FileManager.default.contents(atPath: path) else { return [] }
  var at = 12
  while at + 8 <= d.count {
    let id = String(data: d.subdata(in: at..<at + 4), encoding: .ascii) ?? ""
    let size = Int(d.subdata(in: at + 4..<at + 8).withUnsafeBytes { $0.load(as: UInt32.self) })
    if id == "data" {
      let body = d.subdata(in: at + 8..<min(d.count, at + 8 + size))
      return body.withUnsafeBytes { raw in raw.bindMemory(to: Int16.self).map { Float($0) / 32768 } }
    }
    at += 8 + size
  }
  return []
}

@available(macOS 26, *)
func runBench(_ args: [String]) async {
  let path = args[args.firstIndex(of: "--file")! + 1]
  let words = args.firstIndex(of: "--words").map { args[$0 + 1].split(separator: ",").map(String.init) } ?? []
  let realtime = args.contains("--realtime")
  let engine = Engine()
  await engine.warm("en-US")
  await engine.start(id: 1, wanted: "en-US", words: words)
  let samples = wavSamples(path)
  let step = 1600  // 100 ms, what the app sends at a time
  var i = 0
  while i < samples.count {
    await engine.audio(Array(samples[i..<min(samples.count, i + step)]))
    i += step
    if realtime { try? await Task.sleep(nanoseconds: 100_000_000) }
  }
  await engine.end()
}

@main
struct Main {
  static func main() async {
    setvbuf(stdout, nil, _IOLBF, 0)
    guard #available(macOS 26, *) else {
      say(["t": "unavailable", "message": "Needs macOS 26 or later"])
      return
    }
    guard SpeechTranscriber.isAvailable else {
      say(["t": "unavailable", "message": "On-device speech recognition is not available on this Mac"])
      return
    }
    let args = CommandLine.arguments
    if args.contains("--file") {
      await runBench(args)
      return
    }
    let engine = Engine()
    let wanted = args.firstIndex(of: "--locale").map { args[$0 + 1] }
    await engine.warm(wanted)
    // Frames are read on a thread of their own and handed to the engine in order.
    let (frames, push) = AsyncStream<(UInt8, Data)>.makeStream()
    Thread.detachNewThread {
      while let head = readExactly(5) {
        let kind = head[head.startIndex]
        let len = Int(head.subdata(in: head.startIndex + 1..<head.startIndex + 5)
          .withUnsafeBytes { $0.load(as: UInt32.self) })
        guard let body = len > 0 ? readExactly(len) : Data() else { break }
        push.yield((kind, body))
      }
      push.finish()
    }
    for await (kind, body) in frames {
      switch kind {
      case UInt8(ascii: "S"):
        let o = (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
        await engine.start(
          id: o["id"] as? Int ?? 0, wanted: o["locale"] as? String ?? wanted,
          words: o["words"] as? [String] ?? [])
      case UInt8(ascii: "A"): await engine.audio(floats(body))
      case UInt8(ascii: "E"): await engine.end()
      case UInt8(ascii: "X"): await engine.cancel()
      default: break
      }
    }
  }
}
