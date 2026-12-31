// Who started this helper. It carries Superagent's own macOS rights, so it answers only the app's main
// process: signed by the same team as this file, under the app's own identifier (its Helper processes have
// others). The app cannot be run as plain Node or with an inspector (electronFuses in electron-builder.yml).

import Foundation
import Security

/// The team this very file is signed by; nil for one built from source.
func ownTeam() -> String? {
  var me: SecCode?
  var file: SecStaticCode?
  var info: CFDictionary?
  guard SecCodeCopySelf([], &me) == errSecSuccess, let me, SecCodeCheckValidity(me, [], nil) == errSecSuccess,
    SecCodeCopyStaticCode(me, [], &file) == errSecSuccess, let file,
    SecCodeCopySigningInformation(file, SecCSFlags(rawValue: kSecCSSigningInformation), &info) == errSecSuccess
  else { return nil }
  return (info as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String
}

/// Why the process that started this one is not to be answered, or nil when it is Superagent.
func notOurs(team: String?, app: String = "dev.superagent.app") -> String? {
  guard let team, !team.isEmpty, team.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else {
    return "Only a signed copy of Superagent can hear the call"
  }
  let no = "Only Superagent itself can hear the call"
  let parent = getppid()
  var code: SecCode?
  var wanted: SecRequirement?
  let text = "anchor apple generic and identifier \"\(app)\" and certificate leaf[subject.OU] = \"\(team)\""
  guard parent > 1,
    SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid as String: parent] as CFDictionary, [], &code) == errSecSuccess, let code,
    SecRequirementCreateWithString(text as CFString, [], &wanted) == errSecSuccess, let wanted,
    SecCodeCheckValidity(code, [], wanted) == errSecSuccess,
    // Still the same one: it did not end meanwhile and leave its number to another.
    getppid() == parent
  else { return no }
  return nil
}
