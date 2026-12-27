// focusctx — the eyes and the hand of "dictate anywhere" (src/main/dictate-anywhere.ts).
// It reads WHERE the person is writing (never what is written) and puts dictated text there.
//
//   focusctx trusted            {"trusted":true|false}      Accessibility allowed for the app
//   focusctx request            {"trusted":…}               asks macOS for it (the system's own prompt)
//   focusctx ctx                {"bundleId":…,"appName":…,"windowTitle":…,"role":…,"subrole":…,
//                                "label":…,"placeholder":…,"url":…,"editable":true|false,"pid":n}
//   focusctx insert             text on stdin; puts it at the caret: first by accessibility
//                               (selected text of the focused field), else by paste with the
//                               clipboard saved and put back.  {"ok":true,"how":"ax"|"paste"} or
//                               {"ok":false,"why":"…"}
//   focusctx insert --pid N     only if the app in front is still process N (the one the words were
//                               meant for); otherwise nothing is typed.
//   focusctx insert --field F   only if the focused field is still F (what `ctx` gave as "field");
//                               in another field by now, nothing is typed.
//
// Never reads a field's value. A password field (AXSecureTextField) is refused for insert as well.
// It posts one key (⌘V) and only for `insert`, which the app runs only after the person held the
// dictate shortcut. Read-only for everything else.
import AppKit
import ApplicationServices
import Foundation

func out(_ o: [String: Any]) {
  if let d = try? JSONSerialization.data(withJSONObject: o), let s = String(data: d, encoding: .utf8) {
    print(s)
  }
}

func str(_ el: AXUIElement, _ attr: String) -> String? {
  var v: CFTypeRef?
  guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, let s = v as? String, !s.isEmpty else {
    return nil
  }
  return s
}

func elem(_ el: AXUIElement, _ attr: String) -> AXUIElement? {
  var v: CFTypeRef?
  guard AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, let r = v,
    CFGetTypeID(r) == AXUIElementGetTypeID()
  else { return nil }
  return (r as! AXUIElement)
}

func trusted(prompt: Bool) -> Bool {
  let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
  return AXIsProcessTrustedWithOptions([key: prompt] as CFDictionary)
}

func front() -> NSRunningApplication? { NSWorkspace.shared.frontmostApplication }

func focused(of app: AXUIElement) -> AXUIElement? { elem(app, kAXFocusedUIElementAttribute as String) }

/// Which field this is, to know it again in a later run: the element itself, and where it stands
/// (an app may make a new element for the same field while it redraws).
func fieldMark(_ el: AXUIElement) -> String {
  var at = "-"
  var v: CFTypeRef?
  if AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &v) == .success, let r = v,
    CFGetTypeID(r) == AXValueGetTypeID()
  {
    var p = CGPoint.zero
    if AXValueGetValue(r as! AXValue, .cgPoint, &p) { at = "\(Int(p.x)),\(Int(p.y))" }
  }
  return "\(CFHash(el))@\(at)"
}

/// The same element, or one standing in the same place.
func sameField(_ a: String, _ b: String) -> Bool {
  let x = a.split(separator: "@"), y = b.split(separator: "@")
  guard x.count == 2, y.count == 2 else { return true }
  return x[0] == y[0] || (x[1] == y[1] && x[1] != "-")
}

let editableRoles: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXWebArea", "AXSecureTextField"]

func context() -> [String: Any] {
  guard let app = front() else { return [:] }
  var o: [String: Any] = ["pid": Int(app.processIdentifier)]
  if let b = app.bundleIdentifier { o["bundleId"] = b }
  if let n = app.localizedName { o["appName"] = n }
  guard trusted(prompt: false) else { o["editable"] = false; o["untrusted"] = true; return o }
  let ax = AXUIElementCreateApplication(app.processIdentifier)
  if let win = elem(ax, kAXFocusedWindowAttribute as String) {
    if let t = str(win, kAXTitleAttribute as String) { o["windowTitle"] = String(t.prefix(120)) }
    if let d = str(win, "AXDocument") { o["url"] = d }
  }
  if let f = focused(of: ax) {
    o["field"] = fieldMark(f)
    let role = str(f, kAXRoleAttribute as String)
    if let r = role { o["role"] = r }
    if let s = str(f, kAXSubroleAttribute as String) { o["subrole"] = s }
    let label = str(f, kAXTitleAttribute as String) ?? str(f, kAXDescriptionAttribute as String)
    if let l = label { o["label"] = String(l.prefix(80)) }
    if let p = str(f, "AXPlaceholderValue") { o["placeholder"] = String(p.prefix(80)) }
    var settable: DarwinBoolean = false
    AXUIElementIsAttributeSettable(f, kAXValueAttribute as CFString, &settable)
    o["editable"] = settable.boolValue || (role.map { editableRoles.contains($0) } ?? false)
  } else {
    o["editable"] = false
  }
  return o
}

func pasteInsert(_ text: String) -> Bool {
  let pb = NSPasteboard.general
  // Keep the whole clipboard (every type of every item) and put it back after the paste.
  var saved: [[(NSPasteboard.PasteboardType, Data)]] = []
  for item in pb.pasteboardItems ?? [] {
    var one: [(NSPasteboard.PasteboardType, Data)] = []
    for t in item.types { if let d = item.data(forType: t) { one.append((t, d)) } }
    saved.append(one)
  }
  pb.clearContents()
  pb.setString(text, forType: .string)
  let src = CGEventSource(stateID: .combinedSessionState)
  guard let down = CGEvent(keyboardEventSource: src, virtualKey: 9, keyDown: true),
    let up = CGEvent(keyboardEventSource: src, virtualKey: 9, keyDown: false)
  else { return false }
  down.flags = .maskCommand
  up.flags = .maskCommand
  down.post(tap: .cghidEventTap)
  up.post(tap: .cghidEventTap)
  Thread.sleep(forTimeInterval: 0.25)
  pb.clearContents()
  for one in saved {
    let item = NSPasteboardItem()
    for (t, d) in one { item.setData(d, forType: t) }
    pb.writeObjects([item])
  }
  return true
}

func insert(_ text: String, expectPid: Int32?, expectField: String?) {
  guard trusted(prompt: false) else { return out(["ok": false, "why": "accessibility"]) }
  guard let app = front() else { return out(["ok": false, "why": "no app"]) }
  if let p = expectPid, p != app.processIdentifier { return out(["ok": false, "why": "app changed"]) }
  let ax = AXUIElementCreateApplication(app.processIdentifier)
  let f = focused(of: ax)
  if let want = expectField, f.map({ !sameField(want, fieldMark($0)) }) ?? true {
    return out(["ok": false, "why": "field changed"])
  }
  if let f = f {
    if str(f, kAXRoleAttribute as String) == "AXSecureTextField" || str(f, kAXSubroleAttribute as String) == "AXSecureTextField" {
      return out(["ok": false, "why": "password field"])
    }
    // Accessibility first: the field's own insert, nothing else on the Mac is touched.
    var settable: DarwinBoolean = false
    if AXUIElementIsAttributeSettable(f, kAXSelectedTextAttribute as CFString, &settable) == .success, settable.boolValue,
      AXUIElementSetAttributeValue(f, kAXSelectedTextAttribute as CFString, text as CFString) == .success
    {
      return out(["ok": true, "how": "ax"])
    }
  }
  if pasteInsert(text) { out(["ok": true, "how": "paste"]) } else { out(["ok": false, "why": "paste failed"]) }
}

let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "trusted": out(["trusted": trusted(prompt: false)])
case "request": out(["trusted": trusted(prompt: true)])
case "ctx": out(context())
case "insert":
  var pid: Int32? = nil
  if let i = args.firstIndex(of: "--pid"), args.count > i + 1 { pid = Int32(args[i + 1]) }
  var field: String? = nil
  if let i = args.firstIndex(of: "--field"), args.count > i + 1 { field = args[i + 1] }
  let data = FileHandle.standardInput.readDataToEndOfFile()
  let text = String(data: data, encoding: .utf8) ?? ""
  if text.isEmpty { out(["ok": false, "why": "empty"]) } else { insert(text, expectPid: pid, expectField: field) }
default:
  out(["ok": false, "why": "usage"])
  exit(2)
}
