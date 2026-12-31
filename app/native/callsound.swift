// callsound — what the Mac itself is playing (the others in a call), for a meeting the person records.
// A Core Audio process tap (macOS 14.2+): sound only, never the screen. macOS asks the person once
// ("System Audio Recording"); there is no call that says whether they agreed, and a no is plain
// silence, so the app shows a level and says when it has heard nothing.
//
// Answers only Superagent's own signed main process (onlyours.swift): not a shell, not a copy built from
// source. Runs only while main/meetings records, and ends with its stdin. Nothing is written or sent anywhere.
// stdout: 16 kHz mono Int16 little-endian samples. stderr: one JSON line, {"t":"ready"} or {"t":"error","message":"…"}.

import AVFoundation
import CoreAudio
import Foundation

func tell(_ o: [String: String]) {
  if let d = try? JSONSerialization.data(withJSONObject: o) { FileHandle.standardError.write(d + Data("\n".utf8)) }
}
func fail(_ why: String) -> Never {
  tell(["t": "error", "message": why])
  exit(1)
}

@available(macOS 14.2, *)
final class CallSound {
  var tap = AudioObjectID(kAudioObjectUnknown)
  var device = AudioObjectID(kAudioObjectUnknown)
  var proc: AudioDeviceIOProcID?
  let queue = DispatchQueue(label: "callsound", qos: .userInitiated)
  let out = FileHandle.standardOutput

  func start() {
    let desc = CATapDescription(monoGlobalTapButExcludeProcesses: [])
    desc.name = "Superagent Meetings"
    desc.isPrivate = true
    desc.muteBehavior = .unmuted
    guard AudioHardwareCreateProcessTap(desc, &tap) == noErr else { fail("macOS did not give the Mac’s sound") }
    var asbd = AudioStreamBasicDescription()
    var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    var addr = AudioObjectPropertyAddress(
      mSelector: kAudioTapPropertyFormat, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    guard AudioObjectGetPropertyData(tap, &addr, 0, nil, &size, &asbd) == noErr, let from = AVAudioFormat(streamDescription: &asbd),
      let to = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true),
      let conv = AVAudioConverter(from: from, to: to)
    else { stop(); fail("The Mac’s sound has a format that cannot be read") }
    let about: [String: Any] = [
      kAudioAggregateDeviceNameKey: "Superagent Meetings", kAudioAggregateDeviceUIDKey: UUID().uuidString,
      kAudioAggregateDeviceIsPrivateKey: true, kAudioAggregateDeviceTapAutoStartKey: true,
      kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: desc.uuid.uuidString, kAudioSubTapDriftCompensationKey: true]]
    ]
    guard AudioHardwareCreateAggregateDevice(about as CFDictionary, &device) == noErr else { stop(); fail("The Mac’s sound could not be opened") }
    let made = AudioDeviceCreateIOProcIDWithBlock(&proc, device, queue) { [out] _, input, _, _, _ in
      autoreleasepool {
        guard let buf = AVAudioPCMBuffer(pcmFormat: from, bufferListNoCopy: input, deallocator: nil), buf.frameLength > 0,
          let small = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: AVAudioFrameCount(Double(buf.frameLength) * 16_000 / from.sampleRate) + 32)
        else { return }
        var given = false
        var err: NSError?
        conv.convert(to: small, error: &err) { _, state in
          state.pointee = given ? .noDataNow : .haveData
          defer { given = true }
          return given ? nil : buf
        }
        if err == nil, small.frameLength > 0, let p = small.int16ChannelData?[0] {
          out.write(Data(bytes: p, count: Int(small.frameLength) * 2))
        }
      }
    }
    guard made == noErr, AudioDeviceStart(device, proc) == noErr else { stop(); fail("The Mac’s sound could not be started") }
    tell(["t": "ready"])
  }

  func stop() {
    if device != kAudioObjectUnknown {
      if let proc { AudioDeviceStop(device, proc); AudioDeviceDestroyIOProcID(device, proc) }
      AudioHardwareDestroyAggregateDevice(device)
    }
    if tap != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tap) }
  }
}

@main
enum Main {
  static func main() {
    // Before anything that touches the sound.
    if let why = notOurs(team: ownTeam()) { fail(why) }
    signal(SIGPIPE, SIG_IGN)
    if #available(macOS 14.2, *) {
      let sound = CallSound()
      sound.start()
      // The app closes stdin to end it, and so does the app's own end.
      while !FileHandle.standardInput.availableData.isEmpty {}
      sound.stop()
    } else {
      fail("Needs macOS 14.2 or later")
    }
  }
}
