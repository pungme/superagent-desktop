import { describe, expect, it } from 'vitest'
import type { LaidWindow } from './computer-use'
import {
  CONSENT_IDLE_MS,
  consentStands,
  mayGlance,
  appCaution,
  describeControls,
  describeControlsByName,
  riskyControl,
  toShotPoint,
  zoomRect,
  appFrom,
  bundleIdFrom,
  heldByAnother,
  isSelfApp,
  plainBundleId,
  launcherApp,
  shellApp,
  LOCK_MS,
  focusMoved,
  normalKeyCombo,
  offLimitsApp,
  waitsOnUser,
  unchangedNote,
  uiDelta,
  ringLabel,
  SETTINGS_PANES,
  settingsUrl,
  overlaps,
  ownerApp,
  typedLines,
  riskyShortcut,
  pointerMoved,
  shotSize,
  toScreenPoint,
  validKeyCombo,
  coverApps
} from './computer-use'

const laptop = { x: 0, y: 0, width: 1728, height: 1117 }
const second = { x: 1728, y: -200, width: 2560, height: 1440 }

describe('the screenshot the agent is given', () => {
  it('is the display at its own size when that is small enough', () => {
    expect(shotSize({ x: 0, y: 0, width: 1280, height: 800 })).toEqual({ width: 1280, height: 800 })
  })
  it('is scaled down to the cap, keeping its shape, and never up', () => {
    const s = shotSize(second)
    expect(s.width).toBe(1440)
    expect(s.height).toBe(810)
    expect(shotSize(laptop).width).toBe(1440)
  })
})

describe('a point on the screenshot, on the screen', () => {
  const shot = { ...shotSize(laptop), area: laptop }
  it('scales back up to the display', () => {
    expect(toScreenPoint(shot, 0, 0)).toEqual({ x: 0, y: 0 })
    expect(toScreenPoint(shot, 720, 465)).toEqual({ x: 864, y: 558 })
    expect(toScreenPoint(shot, shot.width, shot.height)).toEqual({ x: 1728, y: 1117 })
  })
  it('lands on the second display when that is the one photographed', () => {
    const far = { ...shotSize(second), area: second }
    expect(toScreenPoint(far, 0, 0)).toEqual({ x: 1728, y: -200 })
    expect(toScreenPoint(far, 720, 405)).toEqual({ x: 3008, y: 520 })
  })
  it('refuses a point that is not on the picture', () => {
    expect(toScreenPoint(shot, -1, 10)).toBeNull()
    expect(toScreenPoint(shot, 10, shot.height + 1)).toBeNull()
    expect(toScreenPoint(shot, Number.NaN, 10)).toBeNull()
  })
})

it('accepts key combinations that are modifiers and one key, and nothing else', () => {
  for (const ok of ['a', 'return', 'cmd+c', 'cmd+shift+4', 'ctrl+alt+delete', 'cmd+,', 'f5'])
    expect(validKeyCombo(ok), ok).toBe(true)
  for (const bad of ['', 'cmd+', 'cmd+a+b c', 'cmd+shift', 'a; rm -rf', 'cmd +c'])
    expect(validKeyCombo(bad), bad).toBe(false)
})

it("keeps a yes while the agent keeps working, and lets it lapse when it doesn't", () => {
  expect(consentStands(undefined, 1000)).toBe(false)
  expect(consentStands(1000, 1000 + CONSENT_IDLE_MS - 1)).toBe(true)
  expect(consentStands(1000, 1000 + CONSENT_IDLE_MS)).toBe(false)
})

describe('apps computer use stays out of', () => {
  it('names the password managers and the lock screen, and their helper apps', () => {
    expect(offLimitsApp('com.1password.1password')).toBe('1Password')
    expect(offLimitsApp('com.1password.1password-launcher')).toBe('1Password')
    expect(offLimitsApp('com.apple.Passwords')).toBe('Passwords')
    expect(offLimitsApp('com.apple.keychainaccess')).toBe('Keychain Access')
    expect(offLimitsApp('com.bitwarden.desktop')).toBe('Bitwarden')
    expect(offLimitsApp('com.apple.loginwindow')).toBe('the lock screen')
    expect(offLimitsApp('COM.APPLE.LOGINWINDOW')).toBe('the lock screen')
  })
  it('lets every other app through, and an unknown one', () => {
    for (const ok of ['com.apple.finder', 'com.figma.Desktop', 'com.apple.Safari', '', null])
      expect(offLimitsApp(ok), String(ok)).toBeNull()
    // Not fooled by a name that merely contains one.
    expect(offLimitsApp('com.example.com.1password.notes')).toBeNull()
  })
  it('reads the bundle id out of what macOS prints', () => {
    expect(
      bundleIdFrom('[ NULL ]  ASN:0x0-0x1001: (in front) \n    bundleID="com.apple.loginwindow"')
    ).toBe('com.apple.loginwindow')
    expect(bundleIdFrom('bundleID=[ NULL ]')).toBeNull()
    expect(bundleIdFrom('')).toBeNull()
  })
})

describe('whether focus moved since the last look', () => {
  it('is yes only when both are known and differ', () => {
    expect(focusMoved('com.apple.TextEdit', 'com.apple.Safari')).toBe(true)
    expect(focusMoved('com.apple.TextEdit', 'com.apple.textedit')).toBe(false)
    expect(focusMoved(undefined, 'com.apple.Safari')).toBe(false)
    expect(focusMoved('com.apple.TextEdit', null)).toBe(false)
  })
})

describe('whether the user has moved the mouse', () => {
  it('ignores a wobble and not knowing, and sees a real move', () => {
    expect(pointerMoved({ x: 100, y: 100 }, { x: 103, y: 102 })).toBe(false)
    expect(pointerMoved({ x: 100, y: 100 }, { x: 140, y: 100 })).toBe(true)
    expect(pointerMoved(undefined, { x: 1, y: 1 })).toBe(false)
    expect(pointerMoved({ x: 1, y: 1 }, null)).toBe(false)
  })
})

describe("the user's own list, and Superagent itself", () => {
  it('keeps out of an app the user added, by its exact id', () => {
    const denied = [{ id: 'com.tinyspeck.slackmacgap', name: 'Slack' }]
    expect(offLimitsApp('com.tinyspeck.slackmacgap', denied)).toBe('Slack')
    expect(offLimitsApp('com.tinyspeck.slackmacgap.helper', denied)).toBeNull()
    // The built-in list still comes first.
    expect(offLimitsApp('com.1password.1password', denied)).toBe('1Password')
  })
  it("knows Superagent's own app, packaged or run from source", () => {
    expect(isSelfApp('dev.superagent.app')).toBe(true)
    expect(isSelfApp('com.github.Electron')).toBe(true)
    expect(isSelfApp('com.apple.finder')).toBe(false)
    expect(isSelfApp(null)).toBe(false)
  })
  it('reads an app, with its name, out of what macOS prints', () => {
    expect(
      appFrom('"SuperAgent" ASN:0x0-0x5a049ff: (in front) \n    bundleID="dev.superagent.app"\n')
    ).toEqual({ id: 'dev.superagent.app', name: 'SuperAgent' })
    // No name given: the id stands in. An invisible mark in front of one is dropped.
    expect(appFrom('[ NULL ] ASN:0x0-0x1: \n bundleID="com.x.y"')).toEqual({
      id: 'com.x.y',
      name: 'com.x.y'
    })
    expect(appFrom('"\u200eWhatsApp" ASN:0x0: \n bundleID="net.whatsapp.WhatsApp"')?.name).toBe(
      'WhatsApp'
    )
    expect(appFrom('nothing')).toBeNull()
  })
})

describe('what is at stake in an app', () => {
  it('warns for the ones that can do real damage, and is quiet for the rest', () => {
    expect(appCaution('com.apple.Terminal')).toContain('command')
    expect(appCaution('com.googlecode.iterm2')).toContain('command')
    expect(appCaution('com.microsoft.VSCode')).toContain('code')
    // A scripting app is warned about too: what is put in it can run.
    expect(appCaution('com.apple.ScriptEditor2')).toContain('command')
    expect(appCaution('com.apple.finder')).toContain('files')
    expect(appCaution('com.apple.Safari')).toContain('signed in')
    expect(appCaution('com.apple.mail')).toContain('send')
    expect(appCaution('com.apple.TextEdit')).toBe('')
  })
})

describe('one conversation on the Mac at a time', () => {
  it('holds it for a minute after the last thing done, against others only', () => {
    const holder = { owner: 'a', at: 1_000 }
    expect(heldByAnother(holder, 'b', 1_000 + LOCK_MS - 1)).toBe(true)
    expect(heldByAnother(holder, 'b', 1_000 + LOCK_MS)).toBe(false)
    expect(heldByAnother(holder, 'a', 1_001)).toBe(false)
    expect(heldByAnother(null, 'b', 1_001)).toBe(false)
  })
})

describe('shortcuts that end or destroy something', () => {
  it('are known however they are spelled', () => {
    expect(normalKeyCombo('Shift+Command+Q')).toBe('cmd+shift+q')
    expect(normalKeyCombo('alt+cmd+escape')).toBe('cmd+opt+esc')
    expect(riskyShortcut('cmd+q')).toContain('quits')
    expect(riskyShortcut('Command+Shift+Q')).toContain('logs you out')
    expect(riskyShortcut('ctrl+cmd+q')).toContain('locks')
    expect(riskyShortcut('cmd+option+escape')).toContain('Force Quit')
    expect(riskyShortcut('cmd+backspace')).toContain('Trash')
    expect(riskyShortcut('shift+cmd+delete')).toContain('empties the Trash')
    expect(riskyShortcut('cmd+alt+delete')).toContain('skipping the Trash')
  })
  it('leave ordinary ones alone', () => {
    for (const ok of [
      'cmd+c',
      'cmd+v',
      'return',
      'cmd+w',
      'cmd+space',
      'delete',
      'cmd+shift+4',
      'q'
    ])
      expect(riskyShortcut(ok), ok).toBeNull()
  })
})

describe("windows that are not an app's", () => {
  it("are known by their owner's name, and the system's prompts are out of bounds", () => {
    expect(ownerApp('SecurityAgent', '')).toEqual({
      id: 'name:SecurityAgent',
      name: 'SecurityAgent'
    })
    for (const prompt of [
      'SecurityAgent',
      'coreautha',
      'universalAccessAuthWarn',
      'CoreServicesUIAgent'
    ])
      expect(offLimitsApp(ownerApp(prompt, '')!.id), prompt).toBe(
        'a macOS password or permission prompt'
      )
    // Some other tool with a window of its own is just a thing to ask about.
    expect(offLimitsApp(ownerApp('ffplay', '')!.id)).toBeNull()
  })
  it('leave the menu bar and desktop to the app in front, and prefer a bundle id when there is one', () => {
    expect(ownerApp('Window Server', '')).toBeNull()
    expect(ownerApp('', '')).toBeNull()
    expect(ownerApp('\u200eWhatsApp', 'net.whatsapp.WhatsApp')).toEqual({
      id: 'net.whatsapp.WhatsApp',
      name: 'WhatsApp'
    })
  })
})

describe('text as the pieces it is typed in', () => {
  it('is one piece without a Return, else a line at a time with its Return', () => {
    expect(typedLines('hello world')).toEqual(['hello world'])
    expect(typedLines('a\nb\n')).toEqual(['a\n', 'b\n'])
    expect(typedLines('Terminal\nls')).toEqual(['Terminal\n', 'ls'])
    expect(typedLines('\n')).toEqual(['\n'])
    expect(typedLines('')).toEqual([])
  })
})

describe('the controls on screen, for an agent to act on', () => {
  const shot = { width: 1440, height: 900, area: { x: 0, y: 0, width: 2880, height: 1800 } }
  const control = (over: Record<string, unknown>): never =>
    ({
      role: 'Button',
      label: 'Save',
      value: '',
      x: 200,
      y: 100,
      w: 80,
      h: 40,
      enabled: true,
      ...over
    }) as never
  it('says what each is called and where to click for it, on the screenshot', () => {
    expect(toShotPoint(shot, 240, 120)).toEqual({ x: 120, y: 60 })
    expect(describeControls(shot, [control({})])).toEqual(['button "Save" at 120,60'])
    // Numbered, so it can be pressed by name rather than by where it is.
    expect(describeControls(shot, [control({ i: 7 })])).toEqual(['[7] button "Save" at 120,60'])
    expect(
      describeControls(shot, [control({ role: 'TextField', label: 'Email', value: 'a@b.c' })])
    ).toEqual(['text field "Email" = "a@b.c" at 120,60'])
    expect(
      describeControls(shot, [control({ role: 'CheckBox', label: 'Remember', enabled: false })])
    ).toEqual(['check box "Remember" (disabled) at 120,60'])
  })
  it('never shows what a password field holds', () => {
    expect(
      describeControls(shot, [
        control({ role: 'SecureTextField', label: 'Password', value: '(hidden)' })
      ])
    ).toEqual(['secure text field "Password" = (hidden) at 120,60'])
  })
  it('leaves out what has no name; what is on another display has a number but no point', () => {
    expect(describeControls(shot, [control({ label: '', value: '' })])).toEqual([])
    expect(describeControls(shot, [control({ i: 2, x: 5000 })])).toEqual([
      '[2] button "Save" (not on this display: use its number)'
    ])
    expect(toShotPoint(shot, -10, 5)).toBeNull()
  })
})

describe('an app known however its id is written', () => {
  it('drops a team prefix, so a helper of a password manager is still that password manager', () => {
    expect(plainBundleId('2BUA8C4S2C.com.agilebits.onepassword7-helper')).toBe(
      'com.agilebits.onepassword7-helper'
    )
    expect(offLimitsApp('2BUA8C4S2C.com.agilebits.onepassword7-helper')).toBe('1Password')
    expect(offLimitsApp('2BUA8C4S2C.com.1password.browser-helper')).toBe('1Password')
    // An ordinary id is left alone.
    expect(plainBundleId('com.apple.TextEdit')).toBe('com.apple.textedit')
  })
  it("knows Superagent's own helper processes as Superagent", () => {
    expect(isSelfApp('dev.superagent.app.helper.Plugin')).toBe(true)
    expect(isSelfApp('dev.superagent.app')).toBe(true)
    expect(isSelfApp('dev.superagent.application-other')).toBe(false)
  })
  it('keeps out more password managers and authenticators, and knows more shells', () => {
    expect(offLimitsApp('com.okta.mobile.verify')).toBe('Okta Verify')
    expect(offLimitsApp('me.proton.pass.electron')).toBe('Proton Pass')
    expect(shellApp('com.vscodium')).toBeTruthy()
    expect(shellApp('com.exafunction.windsurf')).toBeTruthy()
  })
  it('asks before filling a saved login, or showing the clipboard', () => {
    expect(riskyControl('AXButton', 'Fill')).toContain('saved password')
    expect(riskyControl('AXButton', 'Autofill')).toContain('saved password')
    expect(riskyControl('AXMenuItem', 'Show Clipboard')).toContain('copied')
  })
})

describe('the controls of an app worked in from behind', () => {
  const control = (over: Record<string, unknown>): never =>
    ({
      role: 'Button',
      label: 'Save',
      value: '',
      x: 200,
      y: 100,
      w: 80,
      h: 40,
      enabled: true,
      ...over
    }) as never
  it('lists them by number and name with no point: nothing is clicked there', () => {
    expect(describeControlsByName([control({ i: 3 })])).toEqual(['[3] button "Save"'])
    expect(
      describeControlsByName([control({ i: 4, role: 'TextField', label: 'To', value: 'a@b.c' })])
    ).toEqual(['[4] text field "To" = "a@b.c"'])
    expect(describeControlsByName([control({ i: 5, enabled: false })])).toEqual([
      '[5] button "Save" (disabled)'
    ])
    // Off every display or not, the same: no point either way.
    expect(describeControlsByName([control({ i: 6, x: 99999 })])).toEqual(['[6] button "Save"'])
  })
  it('never shows a password, and leaves out what has no name', () => {
    expect(
      describeControlsByName([
        control({ role: 'SecureTextField', label: 'Password', value: '(hidden)' })
      ])
    ).toEqual(['secure text field "Password" = (hidden)'])
    expect(describeControlsByName([control({ label: '', value: '' })])).toEqual([])
  })
})

describe('a click on something that ends or destroys', () => {
  it('is known by what the control is called', () => {
    expect(riskyControl('AXMenuItem', 'Log Out Worathiti…')).toContain('logs you out')
    expect(riskyControl('AXMenuItem', 'Shut Down…')).toContain('shuts down')
    expect(riskyControl('AXMenuItem', 'Empty Trash…')).toContain('deletes for good')
    expect(riskyControl('AXMenuItem', 'Move to Trash')).toContain('deletes')
    expect(riskyControl('AXMenuItem', 'Quit Safari')).toContain('quits')
    expect(riskyControl('AXButton', 'Erase All Content and Settings…')).toContain(
      'deletes for good'
    )
    expect(riskyControl('AXButton', 'Send')).toContain('sends')
    expect(riskyControl('AXButton', 'Buy Now')).toContain('spends money')
  })
  it('knows a named delete, another send, and the German words', () => {
    expect(riskyControl('AXMenuItem', 'Delete Note')).toContain('deletes')
    expect(riskyControl('AXMenuItem', 'Delete Conversation…')).toContain('deletes')
    expect(riskyControl('AXButton', 'Send Again')).toContain('sends')
    expect(riskyControl('AXMenuItem', 'Löschen')).toContain('deletes')
    expect(riskyControl('AXMenuItem', 'Safari beenden')).toContain('quits')
    expect(riskyControl('AXButton', 'Senden')).toContain('sends')
  })
  it('leaves ordinary controls alone, and text that only mentions the words', () => {
    for (const [role, label] of [
      ['AXButton', 'Save'],
      ['AXMenuItem', 'New Window'],
      ['AXMenuItem', 'Restart Recording'],
      ['AXButton', 'Sender details'],
      ['AXStaticText', 'Log Out'],
      ['AXButton', '']
    ])
      expect(riskyControl(role, label), `${role} ${label}`).toBeNull()
  })
})

describe('the part of the screen to enlarge', () => {
  const shot = { width: 1440, height: 900, area: { x: 0, y: 0, width: 1440, height: 900 } }
  it('is kept inside the picture', () => {
    expect(zoomRect(shot, { x: 1400, y: 880, width: 300, height: 300 })).toEqual({
      x: 1400,
      y: 880,
      width: 40,
      height: 20
    })
    expect(zoomRect(shot, { x: 10, y: 10, width: 200, height: 100 })).toEqual({
      x: 10,
      y: 10,
      width: 200,
      height: 100
    })
  })
  it('is refused when nothing worth seeing is left', () => {
    expect(zoomRect(shot, { x: 1439, y: 10, width: 200, height: 100 })).toBeNull()
    expect(zoomRect(shot, { x: 10, y: 10, width: 5, height: 5 })).toBeNull()
  })
})

describe('whether a window is in the part of the desktop being pictured', () => {
  const laptop = { x: 0, y: 0, width: 1728, height: 1117 }
  it('is, when any of it is on that display', () => {
    expect(overlaps({ x: 100, y: 100, width: 900, height: 530 }, laptop)).toBe(true)
    expect(overlaps({ x: 1700, y: 400, width: 900, height: 530 }, laptop)).toBe(true)
  })
  it('is not, on the display beside it or wholly off it', () => {
    expect(overlaps({ x: 2220, y: 446, width: 900, height: 530 }, laptop)).toBe(false)
    expect(overlaps({ x: 1728, y: 0, width: 500, height: 500 }, laptop)).toBe(false)
    expect(overlaps({ x: -6000, y: -6000, width: 300, height: 160 }, laptop)).toBe(false)
  })
})

describe('System Settings, straight to a pane', () => {
  it('has an address for each pane on offer', () => {
    expect(settingsUrl('privacy')).toBe(
      'x-apple.systempreferences:com.apple.preference.security?Privacy'
    )
    expect(settingsUrl('displays')).toBe(
      'x-apple.systempreferences:com.apple.Displays-Settings.extension'
    )
    for (const pane of Object.keys(SETTINGS_PANES))
      expect(settingsUrl(pane as keyof typeof SETTINGS_PANES)).toMatch(
        /^x-apple\.systempreferences:com\.apple\./
      )
  })
})

describe('the word under the ring', () => {
  it('says what kind of action is coming, and nothing for keys', () => {
    expect(ringLabel({ type: 'click' })).toBe('Click')
    expect(ringLabel({ type: 'click', count: 2 })).toBe('Double-click')
    expect(ringLabel({ type: 'click', button: 'right' })).toBe('Right-click')
    expect(ringLabel({ type: 'drag' })).toBe('Drag from here')
    expect(ringLabel({ type: 'scroll' })).toBe('Scroll')
    expect(ringLabel({ type: 'type' })).toBe('')
    expect(ringLabel({ type: 'move' })).toBe('')
  })
})

describe("the dot's glance at the screen as you ask", () => {
  const on = {
    enabled: true,
    glance: true,
    screen: true,
    frontOffLimits: false,
    secretOnDisplay: false
  }
  it('goes with the question when computer use is on and nothing secret is showing', () => {
    expect(mayGlance(on)).toBe(true)
  })
  it('does not happen with computer use off, or with it turned off on its own', () => {
    expect(mayGlance({ ...on, enabled: false })).toBe(false)
    expect(mayGlance({ ...on, glance: false })).toBe(false)
  })
  it('does not happen without Screen Recording', () => {
    expect(mayGlance({ ...on, screen: false })).toBe(false)
  })
  it('never photographs a password manager or the lock screen, in front or beside', () => {
    expect(mayGlance({ ...on, frontOffLimits: true })).toBe(false)
    expect(mayGlance({ ...on, secretOnDisplay: true })).toBe(false)
  })
})

describe('apps that can run commands as the user', () => {
  it('knows the terminals, the editors with one and the scripting apps', () => {
    for (const id of [
      'com.apple.Terminal',
      'com.googlecode.iterm2',
      'dev.warp.Warp-Stable',
      'com.mitchellh.ghostty',
      'net.kovidgoyal.kitty',
      'org.alacritty',
      'com.github.wez.wezterm',
      'co.zeit.hyper',
      'com.microsoft.VSCode',
      'com.todesktop.230313mzl4w4u92',
      'dev.zed.Zed',
      'com.jetbrains.intellij',
      'com.apple.ScriptEditor2',
      'com.apple.Automator',
      'com.apple.shortcuts',
      'com.apple.ActivityMonitor',
      'com.apple.Console',
      'com.raycast.macos'
    ])
      expect(shellApp(id), id).toBeTruthy()
  })
  it('leaves ordinary apps, and Xcode, which has no shell, alone', () => {
    for (const id of [
      'com.apple.Notes',
      'com.apple.finder',
      'com.apple.dt.Xcode',
      'com.apple.Safari',
      ''
    ])
      expect(shellApp(id), id).toBeNull()
    expect(shellApp(null)).toBeNull()
  })
  it('is what computer use warns of as a terminal, so the two lists cannot drift', () => {
    for (const id of ['com.apple.Terminal', 'org.alacritty', 'com.github.wez.wezterm'])
      expect(appCaution(id)).toContain('command')
  })
  it('knows the launchers, where Return opens another app', () => {
    expect(launcherApp('com.apple.Spotlight')).toBe(true)
    expect(launcherApp('com.raycast.macos')).toBe(true)
    expect(launcherApp('com.apple.Notes')).toBe(false)
    expect(launcherApp(undefined)).toBe(false)
  })
})

describe("the apps that draw the Mac's own prompts, as the helper really reports them", () => {
  // The helper reports the outermost .app of the window's process: an ordinary
  // bundle id, not a bare process name.
  const prompts: [string, string, string][] = [
    ['UserNotificationCenter', 'com.apple.UserNotificationCenter', 'permission'],
    ['CoreServicesUIAgent', 'com.apple.coreservices.uiagent', 'security'],
    ['universalAccessAuthWarn', 'com.apple.accessibility.universalAccessAuthWarn', 'permission'],
    ['ScreenCaptureApprovals', 'com.apple.ScreenCaptureApprovals', 'permission'],
    ['SecurityAgent', 'com.apple.SecurityAgent', 'password'],
    ['authorizationhost', 'com.apple.authorizationhost', 'password'],
    ['Passwords', 'com.apple.Passwords', 'Passwords'],
    ['Keychain Access', 'com.apple.keychainaccess', 'Keychain'],
    // Read from /System/Library on a Mac, not guessed.
    ['NetAuthAgent', 'com.apple.NetAuthAgent', 'password'],
    ['Keychain Circle Notification', 'com.apple.security.Keychain-Circle-Notification', 'security'],
    ['WiFiAgent', 'com.apple.wifi.WiFiAgent', 'password'],
    ['AuthKitUI', 'com.apple.AuthKitUI.AKAuthorizationRemoteViewService', 'sign-in'],
    ['AuthorizationPromptService', 'com.apple.tcc.AuthorizationPromptService', 'permission'],
    ['CoreLocationAgent', 'com.apple.CoreLocationAgent', 'permission']
  ]
  for (const [name, bundle, word] of prompts) {
    it(`${name} (${bundle}) is off limits by its bundle id`, () => {
      expect(offLimitsApp(bundle)).toMatch(new RegExp(word, 'i'))
      const app = ownerApp(name, bundle)
      expect(offLimitsApp(app?.id)).toBeTruthy()
    })
  }
  it('and by its process name even when it has a bundle id we do not know', () => {
    const app = ownerApp('UserNotificationCenter', 'com.apple.SomeFutureName')
    expect(offLimitsApp(app?.id)).toBeTruthy()
    for (const name of [
      'NetAuthAgent',
      'WiFiAgent',
      'Keychain Circle Notification',
      'AuthorizationPromptService'
    ])
      expect(offLimitsApp(ownerApp(name, '')?.id), name).toBeTruthy()
    const front = appFrom(
      '"coreservicesuiagent" ASN:0x0-0x2002: \n    bundleID="com.apple.somethingelse"'
    )
    expect(offLimitsApp(front?.id)).toBeTruthy()
  })
  it('leaves ordinary apps alone', () => {
    expect(offLimitsApp(ownerApp('Notes', 'com.apple.Notes')?.id)).toBeNull()
    expect(offLimitsApp('com.apple.notificationcenterui')).toBeNull()
  })
})

describe('coverApps', () => {
  const shot = { width: 200, height: 100, area: { x: 0, y: 0, width: 100, height: 50 } }
  const win = (
    id: string,
    name: string,
    x: number,
    y: number,
    w: number,
    h: number
  ): LaidWindow => ({
    app: { id, name },
    owner: name,
    layer: 0,
    frame: { x, y, width: w, height: h }
  })
  const px = (): Uint8Array => new Uint8Array(200 * 100 * 4).fill(200)
  const at = (p: Uint8Array, x: number, y: number): number => p[(y * 200 + x) * 4]
  it('greys only the password manager, at the picture scale, and names it', () => {
    const p = px()
    const names = coverApps(
      p,
      shot,
      [
        win('com.apple.dt.Xcode', 'Xcode', 0, 0, 60, 50),
        win('com.apple.Passwords', 'Passwords', 60, 10, 30, 20)
      ],
      (id) => id === 'com.apple.Passwords'
    )
    expect(names).toEqual(['Passwords'])
    expect(at(p, 130, 30)).toBe(0x2b) // inside Passwords (60..90 x 10..30 points, 2x)
    expect(at(p, 50, 50)).toBe(200) // Xcode untouched
    expect(at(p, 190, 90)).toBe(200) // outside both
  })
  it('leaves a picture alone when the app is on another display', () => {
    const p = px()
    expect(
      coverApps(p, shot, [win('com.apple.Passwords', 'Passwords', 500, 0, 30, 20)], () => true)
    ).toEqual([])
    expect(p.every((v) => v === 200)).toBe(true)
  })
})

describe('refusal words and unchanged screens', () => {
  it('an unbundled system prompt waits on the user, it is not a Settings choice', () => {
    const name = offLimitsApp('name:SecurityAgent')
    expect(name).toBe('a macOS password or permission prompt')
    expect(waitsOnUser(name!)).toBe(true)
    expect(waitsOnUser('a macOS permission prompt')).toBe(true)
    expect(waitsOnUser('the lock screen')).toBe(true)
  })
  it('an app the user keeps out is not a prompt', () => {
    expect(waitsOnUser('1Password')).toBe(false)
    expect(waitsOnUser('Promptly Notes')).toBe(false)
  })
  it('says so when the screen did not change after an action', () => {
    expect(unchangedNote('a', 'a')).toMatch(/exactly the same/)
    expect(unchangedNote('a', 'b')).toBe('')
    expect(unchangedNote(null, 'b')).toBe('')
  })
})

describe('uiDelta', () => {
  const snap = (lines: string[], window = 'Untitled') => ({ app: 'TextEdit', window, lines })
  it('names new, changed and gone controls without their numbers or points', () => {
    const d = uiDelta(
      snap(['[1] text field "Name" = "a" at 10,10', '[2] button "Save" at 5,5']),
      snap(['[1] text field "Name" = "ab" at 10,10', '[2] button "Save" at 6,6'], 'Saved')
    )
    expect(d).toContain('Window: "Untitled" → "Saved"')
    expect(d).toContain('New or changed (1)')
    expect(d).toContain('= "ab"')
    expect(d).toContain('Gone (1): text field "Name" = "a"')
    expect(d).not.toContain('button "Save"')
  })
  it('says so when nothing changed, and lists the controls when there is no before', () => {
    expect(uiDelta(snap(['[1] button "A" at 1,1']), snap(['[3] button "A" at 2,2']))).toContain(
      'No control changed'
    )
    expect(uiDelta(null, snap(['[1] button "A" at 1,1']))).toContain('Controls:')
  })
})
