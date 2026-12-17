// voice — the Dot's spoken replies, kept warm. One long-lived process using
// Apple's on-device speech synthesis (AVSpeechSynthesizer) with the Mac's own
// voice. `say` starts a new process and loads the voice every time (~700 ms
// before the first sound); here the voice is loaded once, so a reply starts in
// tens of milliseconds. Nothing is sent anywhere.
//
// stdin, one JSON object per line:
//   {"t":"speak","id":n,"text":"…"}   say this (replaces what is being said); "volume":0…1 optional (tests use 0)
//   {"t":"stop"}               cut off at once
// stdout, one JSON object per line:
//   {"t":"ready"}  {"t":"start","id":n}  {"t":"end","id":n}  (end also after a stop)

import AVFoundation
import Foundation

let out = FileHandle.standardOutput
func emit(_ t: String, _ id: Int? = nil) {
  let tail = id.map { ",\"id\":\($0)" } ?? ""
  out.write((("{\"t\":\"" + t + "\"" + tail + "}\n").data(using: .utf8))!)
}

final class Utterance: AVSpeechUtterance {
  var id = 0
}

final class Voice: NSObject, AVSpeechSynthesizerDelegate {
  let synth = AVSpeechSynthesizer()
  var voice: AVSpeechSynthesisVoice? = AVSpeechSynthesisVoice(language: AVSpeechSynthesisVoice.currentLanguageCode())
  var active = false

  override init() {
    super.init()
    synth.delegate = self
  }

  /// Load the voice once, into buffers nobody hears.
  func warm() {
    let u = AVSpeechUtterance(string: "Ready.")
    u.voice = voice
    synth.write(u) { _ in }
  }

  func speak(_ text: String, id: Int, volume: Float = 1) {
    if synth.isSpeaking { synth.stopSpeaking(at: .immediate) }
    let u = Utterance(string: text)
    u.id = id
    u.voice = voice
    u.volume = volume
    synth.speak(u)
  }

  func stop() {
    synth.stopSpeaking(at: .immediate)
  }

  func speechSynthesizer(_ s: AVSpeechSynthesizer, didStart u: AVSpeechUtterance) { active = true; emit("start", (u as? Utterance)?.id) }
  func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) { active = false; emit("end", (u as? Utterance)?.id) }
  func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) { active = false; emit("end", (u as? Utterance)?.id) }
}

let v = Voice()
v.warm()
emit("ready")

DispatchQueue.global().async {
  while let line = readLine() {
    guard let d = line.data(using: .utf8),
      let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
      let t = o["t"] as? String
    else { continue }
    DispatchQueue.main.async {
      if t == "speak", let text = o["text"] as? String { v.speak(text, id: (o["id"] as? NSNumber)?.intValue ?? 0, volume: (o["volume"] as? NSNumber)?.floatValue ?? 1) }
      else if t == "stop" { v.stop() }
    }
  }
  exit(0)  // the app went away
}
RunLoop.main.run()
