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
//   {"t":"segment","id":n,"from":s,"to":s,"text":"…"}  a meeting: one finished stretch, seconds from its start
//   {"t":"words","id":n,"text":"…"}            a meeting: what is being said now (may still change)
//   {"t":"heard","id":n,"to":s}                a meeting: everything up to here is worked out
//   {"t":"error","id":n?,"message":"…"}
//   {"t":"unavailable","message":"…"}          this Mac cannot (older macOS); the app falls back
//
// A meeting (main/meetings/): `S` with {"timed":true} answers segment / words / heard instead of the
// whole text again and again, so an hour costs no more per second than a minute.
//   dictate --locales                          {"t":"locales","supported":[…],"installed":[…]} and ends
//   dictate --transcribe <audio file> [--from s] [--to s] [--locale l]
//     the same lines for a file, as fast as the Mac can, read in small pieces; ends with "final"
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
  let timed: Bool
  var done = ""
  var volatile = ""
  var lastSaid = ""
  var reader: Task<Void, Never>?
  /// A meeting's words broke off.
  var broke = false

  init(id: Int, analyzer: SpeechAnalyzer, transcriber: any SpeechModule,
       builder: AsyncStream<AnalyzerInput>.Continuation, target: AVAudioFormat, timed: Bool = false) {
    self.id = id
    self.timed = timed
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

/// A meeting's results: each finished stretch once with its times, and what is being said now.
@available(macOS 26, *)
/// False when it broke off: "final" must not follow, or what is missing would count as heard.
func tellSegments(_ st: SpeechTranscriber, id: Int, offset: Double) async -> Bool {
  func at(_ t: CMTime) -> Double { ((offset + t.seconds) * 100).rounded() / 100 }
  do {
    for try await r in st.results {
      let text = String(r.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
      if !r.isFinal {
        say(["t": "words", "id": id, "text": text])
        continue
      }
      if !text.isEmpty {
        say(["t": "segment", "id": id, "from": at(r.range.start), "to": at(r.range.end), "text": text])
      }
      say(["t": "heard", "id": id, "to": at(r.range.end)])
    }
    return true
  } catch is CancellationError {
    return false
  } catch {
    say(["t": "error", "id": id, "message": error.localizedDescription])
    return false
  }
}

/// An audio file in pieces of a second, in the format the analyzer wants.
@available(macOS 26, *)
final class FilePieces: @unchecked Sendable {
  let file: AVAudioFile
  let converter: AVAudioConverter
  let target: AVAudioFormat
  let last: AVAudioFramePosition
  let seconds: Double
  var ended = false
  var failed: Error?

  init(path: String, target: AVAudioFormat, from: Double, to: Double?) throws {
    file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
    let rate = file.processingFormat.sampleRate
    seconds = Double(file.length) / rate
    last = min(file.length, to.map { AVAudioFramePosition($0 * rate) } ?? file.length)
    file.framePosition = min(last, AVAudioFramePosition(max(0, from) * rate))
    self.target = target
    guard let c = AVAudioConverter(from: file.processingFormat, to: target) else {
      throw NSError(domain: "dictate", code: 1, userInfo: [NSLocalizedDescriptionKey: "This sound cannot be read"])
    }
    c.downmix = true
    converter = c
  }

  func next() -> AnalyzerInput? {
    if ended || failed != nil { return nil }
    guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: AVAudioFrameCount(target.sampleRate)) else { return nil }
    var err: NSError?
    let status = converter.convert(to: out, error: &err) { [self] want, state in
      let left = last - file.framePosition
      guard left > 0, let buf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: max(want, 1)) else {
        state.pointee = .endOfStream
        return nil
      }
      do { try file.read(into: buf, frameCount: AVAudioFrameCount(min(left, AVAudioFramePosition(buf.frameCapacity)))) } catch {
        failed = error
        state.pointee = .endOfStream
        return nil
      }
      state.pointee = buf.frameLength > 0 ? .haveData : .endOfStream
      return buf.frameLength > 0 ? buf : nil
    }
    if let err { failed = err }
    if status == .endOfStream || status == .error { ended = true }
    return out.frameLength > 0 ? AnalyzerInput(buffer: out) : nil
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

  func start(id: Int, wanted: String?, words: [String], timed: Bool = false) async {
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
      let s = Session(id: id, analyzer: analyzer, transcriber: transcriber, builder: builder, target: target, timed: timed)
      if timed, let st = transcriber as? SpeechTranscriber {
        s.reader = Task { if !(await tellSegments(st, id: id, offset: 0)) { s.broke = true } }
        session = s
        return
      }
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

  func audio(_ samples: [Float]) { autoreleasepool { session?.feed(samples) } }

  /// A file, read as the analyzer asks for it: memory stays flat however long it is.
  func transcribe(path: String, from: Double, to: Double?, wanted: String?) async {
    do {
      let loc = await pickLocale(wanted)
      try await ensureAssets(loc)
      let st = SpeechTranscriber(
        locale: loc, transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
      let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [st]) ?? inputFormat
      let pieces = try FilePieces(path: path, target: target, from: from, to: to)
      say(["t": "length", "id": 0, "seconds": pieces.seconds])
      let analyzer = SpeechAnalyzer(
        modules: [st], options: SpeechAnalyzer.Options(priority: .userInitiated, modelRetention: .whileInUse))
      let reader = Task { await tellSegments(st, id: 0, offset: from) }
      let t0 = DispatchTime.now().uptimeNanoseconds
      // One piece at a time: the next is read when this one is taken, and no more than a minute ahead.
      let last = try await analyzer.analyzeSequence(AsyncStream(unfolding: { pieces.next() }))
      if let last { try await analyzer.finalizeAndFinish(through: last) } else { await analyzer.cancelAndFinishNow() }
      guard await reader.value else {
        say(["t": "error", "id": 0, "message": "The speech engine stopped"])
        return
      }
      if let e = pieces.failed { throw e }
      say(["t": "final", "id": 0, "text": "", "ms": Int(Double(DispatchTime.now().uptimeNanoseconds - t0) / 1_000_000)])
    } catch {
      say(["t": "error", "id": 0, "message": error.localizedDescription])
    }
  }

  func end() async {
    guard let s = session else { return }
    session = nil
    let t0 = DispatchTime.now().uptimeNanoseconds
    s.builder.finish()
    do {
      try await s.analyzer.finalizeAndFinishThroughEndOfInput()
    } catch {
      say(["t": "error", "id": s.id, "message": error.localizedDescription])
      s.broke = true
    }
    await s.reader?.value
    if s.timed && s.broke {
      say(["t": "error", "id": s.id, "message": "The speech engine stopped"])
      return
    }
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
    let more: Bool = autoreleasepool {
      let chunk = FileHandle.standardInput.readData(ofLength: n - data.count)
      data.append(chunk)
      return !chunk.isEmpty
    }
    if !more { return nil }
  }
  return data
}

// A frame's Data is let go at once, or an hour of sound stays in memory.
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
    if args.contains("--locales") {
      let sup = await SpeechTranscriber.supportedLocales.map { $0.identifier(.bcp47) }.sorted()
      let ins = await SpeechTranscriber.installedLocales.map { $0.identifier(.bcp47) }.sorted()
      say(["t": "locales", "supported": sup, "installed": ins])
      return
    }
    func value(_ name: String) -> String? {
      guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
      return args[i + 1]
    }
    if let path = value("--transcribe") {
      await Engine().transcribe(
        path: path, from: value("--from").flatMap(Double.init) ?? 0, to: value("--to").flatMap(Double.init),
        wanted: value("--locale"))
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
          words: o["words"] as? [String] ?? [], timed: o["timed"] as? Bool ?? false)
      case UInt8(ascii: "A"): await engine.audio(floats(body))
      case UInt8(ascii: "E"): await engine.end()
      case UInt8(ascii: "X"): await engine.cancel()
      default: break
      }
    }
  }
}
