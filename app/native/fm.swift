// fm — Apple's own language models for the small, fast jobs (titles, the Dot's first words,
// intent). One long-lived process started by main (src/main/apple-model.ts), spoken to over stdio.
//
// Two models:
//   on-device  SystemLanguageModel (macOS 26+): runs on this Mac, offline, no quota, ~4-8K context.
//   pcc        PrivateCloudComputeLanguageModel (macOS 27+): Apple's Private Cloud Compute, 32K
//              context, a daily per-user quota, and a managed entitlement this helper may not carry.
//              Any failure there (unavailable, quota, network, no entitlement) falls back to on-device
//              and says why in `fallback`. Compiled in only with -D HAS_PCC (an SDK that has it,
//              native/build.sh checks); without it every pcc ask answers on-device ("pcc osTooOld").
//
// stdin, one JSON object per line:
//   {"t":"status"}
//   {"t":"prewarm"}
//   {"t":"ask","id":n,"prompt":"…","instructions":"…"?,"model":"on-device"|"pcc"?,"maxTokens":n?,
//    "temperature":x?,"stream":true?}
//   {"t":"cancel","id":n}
// stdout, one JSON object per line:
//   {"t":"ready"}
//   {"t":"status","onDevice":"available"|<reason>,"pcc":"available"|<reason>,"quota":"below"|"approaching"|"reached"|null}
//   {"t":"delta","id":n,"text":<the whole answer so far>}            (only with "stream":true)
//   {"t":"done","id":n,"text":"…","model":"on-device"|"pcc","firstMs":x,"ms":y,"fallback":"…"?}
//   {"t":"error","id":n,"code":"unavailable"|"quota"|"network"|"context"|"guardrail"|"cancelled"|"other","message":"…"}

import Foundation
import FoundationModels
import Security

let out = FileHandle.standardOutput
let outLock = NSLock()
func emit(_ o: [String: Any?]) {
  var clean: [String: Any] = [:]
  for (k, v) in o { if let v { clean[k] = v } }
  guard let d = try? JSONSerialization.data(withJSONObject: clean) else { return }
  outLock.lock()
  out.write(d)
  out.write("\n".data(using: .utf8)!)
  outLock.unlock()
}

func onDeviceStatus() -> String {
  switch SystemLanguageModel.default.availability {
  case .available: return "available"
  case .unavailable(.deviceNotEligible): return "deviceNotEligible"
  case .unavailable(.appleIntelligenceNotEnabled): return "appleIntelligenceNotEnabled"
  case .unavailable(.modelNotReady): return "modelNotReady"
  case .unavailable: return "unavailable"
  }
}

// Fail closed before even constructing the model: an environment flag is not an entitlement.
func pccEntitled() -> Bool {
  guard let task = SecTaskCreateFromSelf(nil),
        let value = SecTaskCopyValueForEntitlement(task, "com.apple.developer.private-cloud-compute" as CFString, nil)
  else { return false }
  return (value as? Bool) == true
}

func pccStatus() -> (String, String?) {
  guard pccEntitled() else { return ("notEntitled", nil) }
#if HAS_PCC
  if #available(macOS 27.0, iOS 27.0, *) {
    let m = PrivateCloudComputeLanguageModel()
    let a: String
    switch m.availability {
    case .available: a = "available"
    case .unavailable(.deviceNotEligible): a = "deviceNotEligible"
    case .unavailable(.systemNotReady): a = "systemNotReady"
    case .unavailable: a = "unavailable"
    }
    let q = m.quotaUsage
    let quota: String
    switch q.status {
    case .limitReached: quota = "reached"
    case .belowLimit(let b): quota = b.isApproachingLimit ? "approaching" : "below"
    @unknown default: quota = "unknown"
    }
    return (a, quota)
  }
#endif
  return ("osTooOld", nil)
}

func errorCode(_ e: Error) -> (String, String) {
  if e is CancellationError { return ("cancelled", "cancelled") }
#if HAS_PCC
  if #available(macOS 27.0, iOS 27.0, *), let p = e as? PrivateCloudComputeLanguageModel.Error {
    switch p {
    case .quotaLimitReached: return ("quota", p.debugDescription)
    case .networkFailure: return ("network", p.debugDescription)
    case .serviceUnavailable: return ("unavailable", p.debugDescription)
    @unknown default: return ("other", p.debugDescription)
    }
  }
#endif
  if let g = e as? LanguageModelSession.GenerationError {
    switch g {
    case .exceededContextWindowSize: return ("context", String(describing: g))
    case .guardrailViolation, .refusal: return ("guardrail", String(describing: g))
    case .assetsUnavailable: return ("unavailable", String(describing: g))
    case .rateLimited: return ("quota", String(describing: g))
    default: return ("other", String(describing: g))
    }
  }
  return ("other", String(describing: e))
}

struct Ask {
  let id: Int
  let prompt: String
  let instructions: String?
  let model: String
  let maxTokens: Int?
  let temperature: Double?
  let stream: Bool
}

/// One answer from one model; throws what the model threw.
func run(_ a: Ask, pcc: Bool, started: Date) async throws -> (String, Double) {
  let options = GenerationOptions(temperature: a.temperature, maximumResponseTokens: a.maxTokens)
  let session: LanguageModelSession
#if HAS_PCC
  if pcc, pccEntitled(), #available(macOS 27.0, iOS 27.0, *) {
    session = LanguageModelSession(model: PrivateCloudComputeLanguageModel(), instructions: a.instructions)
  } else {
    session = LanguageModelSession(model: SystemLanguageModel.default, instructions: a.instructions)
  }
#else
  session = LanguageModelSession(model: SystemLanguageModel.default, instructions: a.instructions)
#endif
  var text = ""
  var firstMs: Double = -1
  for try await snap in session.streamResponse(to: a.prompt, options: options) {
    try Task.checkCancellation()
    text = snap.content
    if firstMs < 0 && !text.isEmpty { firstMs = Date().timeIntervalSince(started) * 1000 }
    if a.stream { emit(["t": "delta", "id": a.id, "text": text]) }
  }
  return (text, firstMs)
}

func answer(_ a: Ask) async {
  let started = Date()
  var fallback: String? = nil
  if a.model == "pcc" {
    let (avail, quota) = pccStatus()
    if avail != "available" {
      fallback = "pcc " + avail
    } else if quota == "reached" {
      fallback = "pcc quota reached"
    } else {
      do {
        let (text, firstMs) = try await run(a, pcc: true, started: started)
        emit(["t": "done", "id": a.id, "text": text, "model": "pcc", "firstMs": firstMs,
              "ms": Date().timeIntervalSince(started) * 1000])
        return
      } catch {
        let (code, msg) = errorCode(error)
        if code == "cancelled" { emit(["t": "error", "id": a.id, "code": code, "message": msg]); return }
        fallback = "pcc " + code + ": " + String(msg.prefix(2000))
      }
    }
  }
  guard onDeviceStatus() == "available" else {
    emit(["t": "error", "id": a.id, "code": "unavailable", "message": "on-device " + onDeviceStatus() + (fallback.map { "; " + $0 } ?? "")])
    return
  }
  do {
    let (text, firstMs) = try await run(a, pcc: false, started: Date())
    emit(["t": "done", "id": a.id, "text": text, "model": "on-device", "firstMs": firstMs,
          "ms": Date().timeIntervalSince(started) * 1000, "fallback": fallback])
  } catch {
    let (code, msg) = errorCode(error)
    emit(["t": "error", "id": a.id, "code": code, "message": msg])
  }
}

var tasks: [Int: Task<Void, Never>] = [:]
let tasksLock = NSLock()

func handle(_ o: [String: Any]) {
  guard let t = o["t"] as? String else { return }
  switch t {
  case "status":
    // PCC is looked at only when asked: without the entitlement iOS ends a process that touches it,
    // and a signed Mac build may do the same. The app asks only where PCC is switched on.
    if (o["pcc"] as? Bool) == true {
      let (p, q) = pccStatus()
      emit(["t": "status", "onDevice": onDeviceStatus(), "pcc": p, "quota": q])
    } else {
      emit(["t": "status", "onDevice": onDeviceStatus(), "pcc": "notAsked"])
    }
  case "prewarm":
    if onDeviceStatus() == "available" { LanguageModelSession().prewarm() }
  case "cancel":
    let id = (o["id"] as? NSNumber)?.intValue ?? 0
    tasksLock.lock(); let task = tasks.removeValue(forKey: id); tasksLock.unlock()
    task?.cancel()
  case "ask":
    guard let prompt = o["prompt"] as? String else { return }
    let a = Ask(
      id: (o["id"] as? NSNumber)?.intValue ?? 0,
      prompt: prompt,
      instructions: o["instructions"] as? String,
      model: (o["model"] as? String) ?? "on-device",
      maxTokens: (o["maxTokens"] as? NSNumber)?.intValue,
      temperature: (o["temperature"] as? NSNumber)?.doubleValue,
      stream: (o["stream"] as? Bool) ?? false
    )
    let task = Task {
      await answer(a)
      _ = tasksLock.withLock { tasks.removeValue(forKey: a.id) }
    }
    tasksLock.lock(); tasks[a.id] = task; tasksLock.unlock()
  default:
    break
  }
}

// One-off use from a terminal: `fm status`, `fm ask [--pcc] "prompt"` (the measurements in the
// commit came from these).
let argv = CommandLine.arguments
if argv.count > 1 {
  if argv[1] == "status" {
    let (p, q) = pccStatus()
    print("on-device: \(onDeviceStatus())  pcc: \(p)  quota: \(q ?? "-")")
    exit(0)
  }
  if argv[1] == "ask" {
    let pcc = argv.contains("--pcc")
    let prompt = argv.dropFirst(2).filter { $0 != "--pcc" }.joined(separator: " ")
    let sem = DispatchSemaphore(value: 0)
    let a = Ask(id: 1, prompt: prompt, instructions: nil, model: pcc ? "pcc" : "on-device", maxTokens: nil, temperature: nil, stream: false)
    Task { await answer(a); sem.signal() }
    sem.wait()
    exit(0)
  }
}

emit(["t": "ready"])
DispatchQueue.global().async {
  while let line = readLine() {
    guard let d = line.data(using: .utf8),
      let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
    else { continue }
    handle(o)
  }
  exit(0)  // the app went away
}
RunLoop.main.run()
