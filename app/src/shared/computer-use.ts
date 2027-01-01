/**
 * Computer use, the parts that are only arithmetic: how big a screenshot the
 * agent is given, and where a point it names on that picture is on the screen.
 */

export interface ScreenArea {
  /** In points, in the system's own coordinate space (top left of the main display is 0,0). */
  x: number
  y: number
  width: number
  height: number
}

export interface Shot {
  /** The picture's size in pixels: what the agent sees and names points in. */
  width: number
  height: number
  /** The display it is a picture of. */
  area: ScreenArea
}

/** Wide enough to read a menu, small enough to send every step. */
export const SHOT_MAX_WIDTH = 1440

/** The size a display is photographed at: its own, or scaled to the cap, never up. */
export function shotSize(
  area: ScreenArea,
  max = SHOT_MAX_WIDTH
): { width: number; height: number } {
  const scale = Math.min(1, max / area.width)
  return { width: Math.round(area.width * scale), height: Math.round(area.height * scale) }
}

/**
 * A point on the screenshot as a point on the screen. Null when it is outside
 * the picture: a click there would land on another display, or nowhere.
 */
export function toScreenPoint(shot: Shot, x: number, y: number): { x: number; y: number } | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  if (x < 0 || y < 0 || x > shot.width || y > shot.height) return null
  return {
    x: Math.round(shot.area.x + (x / shot.width) * shot.area.width),
    y: Math.round(shot.area.y + (y / shot.height) * shot.area.height)
  }
}

const MODIFIERS = new Set([
  'cmd',
  'command',
  'meta',
  'shift',
  'alt',
  'option',
  'opt',
  'ctrl',
  'control',
  'fn'
])

/** "cmd+shift+4": modifiers, then one key. Checked here so a bad one never reaches the helper. */
export function validKeyCombo(combo: string): boolean {
  if (combo !== combo.trim() || !combo) return false
  const parts = combo.toLowerCase().split('+')
  const key = parts.pop() ?? ''
  if (!parts.every((p) => MODIFIERS.has(p))) return false
  if (MODIFIERS.has(key)) return false
  return /^[a-z0-9]+$/.test(key) || /^[=\-[\];',./\\`]$/.test(key)
}

const MOD_NAMES: Record<string, string> = {
  cmd: 'cmd',
  command: 'cmd',
  meta: 'cmd',
  shift: 'shift',
  alt: 'opt',
  option: 'opt',
  opt: 'opt',
  ctrl: 'ctrl',
  control: 'ctrl',
  fn: 'fn'
}
const KEY_NAMES: Record<string, string> = { backspace: 'delete', escape: 'esc', enter: 'return' }

/** A shortcut in one spelling, modifiers in a fixed order: "Shift+Command+Q" → "cmd+shift+q". */
export function normalKeyCombo(combo: string): string {
  const parts = combo.trim().toLowerCase().split('+')
  const key = parts.pop() ?? ''
  const mods = [...new Set(parts.map((p) => MOD_NAMES[p] ?? p))].sort()
  return [...mods, KEY_NAMES[key] ?? key].join('+')
}

/** What a Send / Post / Submit does. A lower-tier risk: it gets a timed review pause (computer-pause.ts). */
export const SENDS_REASON = 'sends a message, post or form'
/** What quitting does. Also lower tier. */
export const QUITS_REASON = 'quits an app, and anything unsaved in it may be lost'
export const QUITS_FRONT_REASON = 'quits the app in front, and anything unsaved in it may be lost'

/** Shortcuts that end, lose or destroy something, and what each does. */
const RISKY_SHORTCUTS: Record<string, string> = {
  'cmd+q': QUITS_FRONT_REASON,
  'cmd+opt+q': 'quits the app in front and forgets its windows',
  'cmd+shift+q': 'logs you out of this Mac, closing every app',
  'cmd+opt+shift+q': 'logs you out of this Mac at once, without asking',
  'cmd+ctrl+q': 'locks this Mac',
  'cmd+esc+opt': 'opens Force Quit',
  'cmd+delete': 'moves what is selected to the Trash',
  'cmd+delete+shift': 'empties the Trash',
  'cmd+delete+opt+shift': 'empties the Trash without asking',
  'cmd+delete+opt': 'deletes what is selected at once, skipping the Trash',
  'cmd+shift+w': 'closes the whole window',
  'cmd+opt+w': 'closes every window of the app in front'
}
const RISKY = new Map(
  Object.entries(RISKY_SHORTCUTS).map(([k, v]) => [normalKeyCombo(reorderKeyLast(k)), v])
)
/** The table above is written loosely; put its one non-modifier last, as a combo is. */
function reorderKeyLast(combo: string): string {
  const parts = combo.split('+')
  const key = parts.find((p) => !MOD_NAMES[p]) ?? ''
  return [...parts.filter((p) => p !== key), key].join('+')
}

/**
 * What a shortcut would end, lose or destroy, or null for an ordinary one.
 * These are asked about every time, whatever has already been allowed.
 */
export function riskyShortcut(combo: string): string | null {
  return RISKY.get(normalKeyCombo(combo)) ?? null
}

/** How long a yes to "let it use this Mac" lasts without the agent doing anything. */
export const CONSENT_IDLE_MS = 10 * 60_000

/** Whether an earlier yes still stands: it does while the agent keeps working. */
export function consentStands(
  lastUsedAt: number | undefined,
  now: number,
  grantedAt?: number,
  actions = 0
): boolean {
  if (lastUsedAt === undefined || now - lastUsedAt >= CONSENT_IDLE_MS) return false
  if (grantedAt !== undefined && now - grantedAt >= CONSENT_MAX_MS) return false
  return actions < CONSENT_MAX_ACTIONS
}

/**
 * However busy the agent stays, one yes does not last for ever: after this
 * long, or this many actions, the user is asked again. A task that is going
 * well costs one more click; one that has run away is stopped.
 */
export const CONSENT_MAX_MS = 30 * 60_000
export const CONSENT_MAX_ACTIONS = 300

/** The shortcut that stops it, whatever app is in front. */
export const COMPUTER_STOP_HOTKEY = 'Alt+Escape'

/**
 * Apps computer use keeps its hands out of: where secrets are kept, and the
 * lock screen. Matched on the bundle id's start, so a vendor's helper apps
 * and new major versions are covered too.
 */
const OFF_LIMITS: [prefix: string, name: string][] = [
  ['com.apple.loginwindow', 'the lock screen'],
  ['com.apple.Passwords', 'Passwords'],
  ['com.apple.keychainaccess', 'Keychain Access'],
  ['com.1password.', '1Password'],
  ['com.agilebits.onepassword', '1Password'],
  ['com.bitwarden.', 'Bitwarden'],
  ['com.lastpass.', 'LastPass'],
  ['com.dashlane.', 'Dashlane'],
  ['in.sinew.Enpass', 'Enpass'],
  ['org.keepassxc.', 'KeePassXC'],
  ['me.proton.pass', 'Proton Pass'],
  ['com.keepersecurity.', 'Keeper'],
  ['com.nordsec.nordpass', 'NordPass'],
  ['com.siber.roboform', 'RoboForm'],
  ['com.markmcguill.strongbox', 'Strongbox'],
  ['com.hicknhacksoftware.macpass', 'MacPass'],
  ['com.outercorner.secrets', 'Secrets'],
  ['com.authy.', 'Authy'],
  ['com.okta.', 'Okta Verify'],
  ['com.apple.SecurityAgent', 'a macOS password prompt'],
  // The apps that draw macOS's own prompts. On macOS 27 these are ordinary
  // bundled apps to us (the helper reports the outermost .app of a window's
  // process), so they are matched by bundle id, not only by process name.
  ['com.apple.UserNotificationCenter', 'a macOS permission prompt'],
  ['com.apple.coreservices.uiagent', 'a macOS security prompt'],
  ['com.apple.accessibility.universalAccessAuthWarn', 'a macOS permission prompt'],
  ['com.apple.ScreenCaptureApprovals', 'a macOS permission prompt'],
  ['com.apple.AuthorizationHost', 'a macOS password prompt'],
  ['com.apple.LocalAuthentication', 'a macOS password prompt'],
  ['com.apple.CoreAuthUI', 'a macOS password prompt'],
  ['com.apple.SoftwareUpdate', 'a macOS update prompt'],
  ['com.apple.keychain', 'Keychain Access'],
  // Read from this Mac's /System/Library (Info.plist of each), not guessed.
  ['com.apple.NetAuthAgent', 'a macOS password prompt'],
  ['com.apple.security.Keychain-Circle-Notification', 'a macOS security prompt'],
  ['com.apple.wifi.WiFiAgent', 'a macOS password prompt'],
  ['com.apple.AuthKit', 'a macOS sign-in prompt'],
  ['com.apple.tcc.AuthorizationPromptService', 'a macOS permission prompt'],
  ['com.apple.CoreLocationAgent', 'a macOS permission prompt']
]

/** The app that shows notification banners: codes and message previews. Covered in a picture, never paused for. */
export const NOTIFICATION_HOST = 'com.apple.notificationcenterui'

/** How a window's owner is identified when it has no bundle id: by its process name. */
export const UNBUNDLED = 'name:'

/**
 * The processes that draw macOS's own password, Touch ID and permission
 * prompts. They are not apps, so they are known by name. An agent never
 * answers one of these: they are the user's to answer.
 */
const SYSTEM_PROMPTS = [
  'securityagent',
  'coreautha',
  'loginwindow',
  'universalaccessauthwarn',
  'coreservicesuiagent',
  'usernotificationcenter',
  'authorizationhost',
  'localauthenticationremoteservice',
  'netauthagent',
  'wifiagent',
  'authorizationpromptservice',
  'corelocationagent',
  'keychain circle notification'
]

/** A window's owner as an app: by bundle id, or by name when it has none. Null for the system's own chrome. */
export function ownerApp(name: string, bundle: string): AppRef | null {
  const clean = cleanAppName(name)
  // A system prompt's process name wins over its bundle: known by name as well.
  if (clean && SYSTEM_PROMPTS.includes(clean.toLowerCase()))
    return { id: `${UNBUNDLED}${clean}`, name: clean }
  if (bundle) return { id: bundle, name: clean || bundle }
  // The menu bar and the desktop belong to the window server: the app in front answers for them.
  if (!clean || clean === 'Window Server') return null
  return { id: `${UNBUNDLED}${clean}`, name: clean }
}

/** An app, as its bundle id and the name a person knows it by. */
export interface AppRef {
  id: string
  name: string
}

/**
 * The name of the off-limits app this bundle id belongs to, or null when it is
 * fine. `denied` is the user's own list, matched exactly.
 */
/**
 * A bundle id as the lists know it: lower case, without the ten-character team
 * prefix some helpers carry ("2BUA8C4S2C.com.agilebits.onepassword7-helper" is
 * 1Password's), so a prefix list cannot be stepped round with one.
 */
export function plainBundleId(bundleId: string): string {
  const id = bundleId.toLowerCase()
  return /^[a-z0-9]{10}\.[a-z0-9-]+\./.test(id) ? id.slice(11) : id
}

export function offLimitsApp(
  bundleId: string | null | undefined,
  denied: AppRef[] = []
): string | null {
  if (!bundleId) return null
  const id = plainBundleId(bundleId)
  // A window whose owner is not an app at all: known only by its process name.
  if (id.startsWith(UNBUNDLED))
    return SYSTEM_PROMPTS.includes(id.slice(UNBUNDLED.length))
      ? 'a macOS password or permission prompt'
      : null
  const builtIn = OFF_LIMITS.find(([prefix]) => id.startsWith(prefix.toLowerCase()))?.[1]
  return builtIn ?? denied.find((d) => plainBundleId(d.id) === id)?.name ?? null
}

/** The built-in list, as the names Settings shows. */
export const OFF_LIMITS_NAMES = [...new Set(OFF_LIMITS.map(([, name]) => name))].filter(
  (n) => !/lock screen|password prompt/.test(n)
)

/**
 * Whether an off-limits name is a macOS prompt or the lock screen: something
 * that waits on the user right now, not an app the user chose to keep out.
 * They get different words: "answer or close it" versus "the user put it out
 * of bounds in Settings". An unbundled system prompt is named "a macOS
 * password or permission prompt" and used to get the Settings wording, which
 * told the agent a setting was at fault when a dialog was simply open.
 */
export function waitsOnUser(name: string): boolean {
  return /\bprompt\b|lock screen/i.test(name)
}

/**
 * The same screen as before an action: the action may not have landed, or the
 * app has not reacted yet. Said once, so the agent checks instead of repeating
 * blindly (OpenClaw's "screen unchanged since previous frame", but the picture
 * is still sent so a trimmed context never loses it).
 */
export function unchangedNote(before: string | null, after: string): string {
  return before !== null && before === after
    ? ' The screen looks exactly the same as before this action: it may not have landed, or the app has not reacted yet. Wait a moment (computer_wait_for) or check with computer_read_ui before doing it again.'
    : ''
}

/** The controls of a window at one moment, as computer_read_ui lists them. */
export interface UiSnapshot {
  app: string
  window: string
  lines: string[]
}

/** A control line without its number and its point: what it is, not where it sits. */
const lineKey = (l: string): string =>
  l
    .replace(/^\[\d+\] /, '')
    .replace(/ at -?\d+,-?\d+$/, '')
    .replace(/ \(not on this display: use its number\)$/, '')

/**
 * What an action changed, in words, from the controls before and after: the
 * window, the controls that are new or hold a new value, the ones that went.
 * The text an AX action returns in place of a picture (the numbers on the new
 * lines are good for computer_press and computer_fill right away).
 */
export function uiDelta(before: UiSnapshot | null, after: UiSnapshot): string {
  const head = `Now in ${after.app || 'the window in front'}${after.window ? ` — ${after.window}` : ''}.`
  if (!before) {
    const shown = after.lines.slice(0, 15)
    return `${head} Controls:\n${shown.join('\n')}${after.lines.length > shown.length ? `\n… and ${after.lines.length - shown.length} more (computer_read_ui lists them all).` : ''}`
  }
  const had = new Set(before.lines.map(lineKey))
  const has = new Set(after.lines.map(lineKey))
  const added = after.lines.filter((l) => !had.has(lineKey(l)))
  const gone = before.lines.filter((l) => !has.has(lineKey(l)))
  const out = [head]
  if (before.window !== after.window) out.push(`Window: "${before.window}" → "${after.window}".`)
  if (before.app !== after.app && before.app) out.push(`App: ${before.app} → ${after.app}.`)
  if (added.length)
    out.push(
      `New or changed (${added.length}):\n${added.slice(0, 12).join('\n')}${added.length > 12 ? `\n… and ${added.length - 12} more.` : ''}`
    )
  if (gone.length)
    out.push(
      `Gone (${gone.length}): ${gone
        .slice(0, 6)
        .map((l) => lineKey(l).slice(0, 60))
        .join('; ')}${gone.length > 6 ? '; …' : ''}`
    )
  if (!added.length && !gone.length && before.window === after.window)
    out.push(
      'No control changed: the action may not have landed, or the app has not reacted yet. computer_wait_for a result, or computer_screenshot to look.'
    )
  return out.join('\n')
}

/** Superagent itself, packaged and when run from source. */
const SELF_APPS = ['dev.superagent.app', 'com.github.electron']

/**
 * Whether this is Superagent's own app. An agent does not work its own
 * window: the button it would be clicking could be the Allow on its own request.
 */
export function isSelfApp(bundleId: string | null | undefined): boolean {
  if (!bundleId) return false
  // Its helper processes too ("dev.superagent.app.helper.Plugin").
  const id = plainBundleId(bundleId)
  return SELF_APPS.some((s) => id === s || id.startsWith(`${s}.`))
}

/** The app in what `lsappinfo info -only bundleid -only name` prints, or null. */
export function appFrom(lsappinfo: string): AppRef | null {
  const id = bundleIdFrom(lsappinfo)
  if (!id) return null
  const name = cleanAppName(/^\s*"([^"]+)"\s+ASN/m.exec(lsappinfo)?.[1] ?? '')
  if (name && SYSTEM_PROMPTS.includes(name.toLowerCase()))
    return { id: `${UNBUNDLED}${name}`, name }
  return { id, name: name || id }
}

/** An app's name without the invisible marks some put in front of theirs. */
export function cleanAppName(name: string): string {
  return name.replace(/[\u200e\u200f\u202a-\u202e]/g, '').trim()
}

/** Terminals: whatever is typed there runs as a command. */
const TERMINALS = [
  'com.apple.terminal',
  'com.googlecode.iterm2',
  'dev.warp.',
  'com.mitchellh.ghostty',
  'net.kovidgoyal.kitty',
  'co.zeit.hyper',
  'org.alacritty',
  'com.github.wez.wezterm',
  'org.tabby',
  'com.raphaelamorim.rio',
  'dev.commandline.waveterm',
  'com.termius'
]
/** Editors with a terminal inside them (Xcode has none and is not here). */
const EDITORS_WITH_SHELL = [
  'com.microsoft.vscode',
  'com.vscodium',
  'com.exafunction.windsurf',
  'com.todesktop.',
  'com.jetbrains.',
  'dev.zed.',
  'com.sublimetext.',
  'com.panic.nova'
]
/** Apps whose job is to run scripts, or to show what runs and lets it be ended. */
const SCRIPTING = [
  'com.apple.scripteditor',
  'com.apple.automator',
  'com.apple.shortcuts',
  'com.apple.activitymonitor',
  'com.apple.console',
  'com.raycast.macos',
  'com.runningwithcrayons.alfred'
]

/**
 * Apps that can run commands as the user: a terminal, an editor with one, a
 * scripting app. Remote control refuses them unless it was allowed at the Mac
 * (Settings → Phone → "Allow shells and scripting apps"), since a shell is
 * everything: keychain, SSH keys, a LaunchAgent that outlives the session,
 * killing Superagent. Computer use warns of the same ones (`appCaution`).
 */
const SHELL_APPS: [prefixes: string[], name: string][] = [
  [TERMINALS, 'a terminal'],
  [EDITORS_WITH_SHELL, 'a code editor with a terminal'],
  [SCRIPTING, 'a scripting app']
]

/** What kind of shell-class app this is ("a terminal"), or null for any other app. */
export function shellApp(bundleId: string | null | undefined): string | null {
  if (!bundleId) return null
  const id = plainBundleId(bundleId)
  return SHELL_APPS.find(([prefixes]) => prefixes.some((p) => id.startsWith(p)))?.[1] ?? null
}

/**
 * Apps that open other apps when Return is pressed in them: after one, the app
 * in front changes a moment later, not at once.
 */
const LAUNCHERS = [
  'com.apple.spotlight',
  'com.raycast.macos',
  'com.runningwithcrayons.alfred',
  'com.apple.launchpad',
  'com.apple.dock'
]
export function launcherApp(bundleId: string | null | undefined): boolean {
  const id = (bundleId ?? '').toLowerCase()
  return LAUNCHERS.some((p) => id.startsWith(p))
}

const CAUTIONS: [prefixes: string[], warning: string][] = [
  [TERMINALS, 'It is a terminal: anything typed there runs as a command on this Mac.'],
  [SCRIPTING, 'It runs scripts: anything put in it can run as a command on this Mac.'],
  [
    [...EDITORS_WITH_SHELL, 'com.apple.dt.xcode'],
    'It is a code editor with a terminal: it can change your code and run commands.'
  ],
  [['com.apple.finder'], 'It can move, rename and delete your files there.'],
  [
    ['com.apple.systempreferences', 'com.apple.systemsettings'],
    'It can change how this Mac is set up.'
  ],
  [
    [
      'com.apple.safari',
      'com.google.chrome',
      'com.brave.browser',
      'com.microsoft.edgemac',
      'org.mozilla.firefox',
      'company.thebrowser.',
      'com.operasoftware.'
    ],
    'It acts as you on every site you are signed in to.'
  ],
  [
    ['com.apple.mail', 'com.apple.mobilesms', 'net.whatsapp.', 'com.tinyspeck.slackmacgap'],
    'It can read your messages there and send new ones as you.'
  ]
]

/** What to warn of before an agent works in this app. Empty for an ordinary one. */
export function appCaution(bundleId: string): string {
  const id = plainBundleId(bundleId)
  return CAUTIONS.find(([prefixes]) => prefixes.some((p) => id.startsWith(p)))?.[1] ?? ''
}

/** How long a conversation keeps the Mac to itself after its last look or action. */
export const LOCK_MS = 60_000

/**
 * Whether another conversation is using the Mac right now. Two agents sharing
 * one pointer and one keyboard would each undo what the other is doing.
 */
export function heldByAnother(
  holder: { owner: string; at: number } | null,
  owner: string,
  now: number
): boolean {
  return !!holder && holder.owner !== owner && now - holder.at < LOCK_MS
}

/** The bundle id in what `lsappinfo info -only bundleid` prints, or null. */
export function bundleIdFrom(lsappinfo: string): string | null {
  return /bundleID="([^"]+)"/i.exec(lsappinfo)?.[1] ?? null
}

/**
 * Whether a different app is in front now than at the last look. Not knowing
 * either one is not a move: macOS declining to say must not stop all typing.
 */
export function focusMoved(
  seen: string | null | undefined,
  now: string | null | undefined
): boolean {
  return !!seen && !!now && seen.toLowerCase() !== now.toLowerCase()
}

type Point = { x: number; y: number }

/**
 * Whether the pointer is somewhere other than where an action left it. A few
 * points of slack: a trackpad at rest and macOS's own rounding both wobble.
 */
export function pointerMoved(
  left: Point | null | undefined,
  now: Point | null | undefined
): boolean {
  if (!left || !now) return false
  return Math.hypot(now.x - left.x, now.y - left.y) > 6
}

/**
 * Text as the pieces it is typed in: each line with the Return that ends it.
 * One piece when there is no Return inside it.
 */
export function typedLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+/g) ?? []
}

/**
 * A point on the screen as a point on the screenshot: the other way from
 * toScreenPoint. Null when it is not on the display the picture is of.
 */
export function toShotPoint(shot: Shot, x: number, y: number): { x: number; y: number } | null {
  const a = shot.area
  if (x < a.x || y < a.y || x > a.x + a.width || y > a.y + a.height) return null
  return {
    x: Math.round(((x - a.x) / a.width) * shot.width),
    y: Math.round(((y - a.y) / a.height) * shot.height)
  }
}

/** A control on screen, as the accessibility tree describes it (screen points). */
export interface UiControl {
  /** Its number in the listing: what computer_press and computer_fill take. */
  i?: number
  role: string
  label: string
  value: string
  x: number
  y: number
  w: number
  h: number
  enabled: boolean
}

/**
 * The controls as lines an agent can act on: what each is, what it is called,
 * and the point on the screenshot to click for it. Ones with neither a name
 * nor a value are left out; ones off the pictured display are listed without
 * a point.
 */
export function describeControls(shot: Shot, controls: UiControl[], max = 120): string[] {
  const lines: string[] = []
  for (const c of controls) {
    const at = toShotPoint(shot, c.x + c.w / 2, c.y + c.h / 2)
    const label = c.label.replace(/\s+/g, ' ').trim()
    const value = c.value.replace(/\s+/g, ' ').trim()
    if (!label && !value) continue
    // One that is not on the pictured display has no point to click, but it can
    // still be pressed or filled by its number: that needs no point.
    lines.push(
      `${typeof c.i === 'number' ? `[${c.i}] ` : ''}${c.role.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()} ${label ? `"${label.slice(0, 80)}"` : '(no name)'}` +
        (value && value !== label
          ? ` = ${value === '(hidden)' ? '(hidden)' : `"${value.slice(0, 60)}"`}`
          : '') +
        `${c.enabled ? '' : ' (disabled)'}${at ? ` at ${at.x},${at.y}` : ' (not on this display: use its number)'}`
    )
    if (lines.length >= max) break
  }
  return lines
}

/**
 * The controls of an app worked in from behind: the same lines, without a
 * point. Nothing is clicked there; everything is done by number and name.
 */
export function describeControlsByName(controls: UiControl[], max = 120): string[] {
  const lines: string[] = []
  for (const c of controls) {
    const label = c.label.replace(/\s+/g, ' ').trim()
    const value = c.value.replace(/\s+/g, ' ').trim()
    if (!label && !value) continue
    lines.push(
      `${typeof c.i === 'number' ? `[${c.i}] ` : ''}${c.role.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()} ${label ? `"${label.slice(0, 80)}"` : '(no name)'}` +
        (value && value !== label
          ? ` = ${value === '(hidden)' ? '(hidden)' : `"${value.slice(0, 60)}"`}`
          : '') +
        (c.enabled ? '' : ' (disabled)')
    )
    if (lines.length >= max) break
  }
  return lines
}

/**
 * What clicking a control would end, lose or destroy, going by what it is
 * called: a menu item or a button named Log Out, Shut Down, Empty Trash…
 * Null for an ordinary one. Asked about every time, like riskyShortcut.
 */
export function riskyControl(role: string, label: string): string | null {
  if (!/^AX(MenuItem|Button|MenuBarItem|PopUpButton|Link)$/.test(role)) return null
  const l = label
    .toLowerCase()
    .replace(/[….]+$/, '')
    .trim()
  const found = RISKY_LABELS.find(([pattern]) => pattern.test(l))
  return found ? found[1] : null
}

const RISKY_LABELS: [RegExp, string][] = [
  [/^log out\b/, 'logs you out of this Mac, closing every app'],
  [/^(shut down|restart)$/, 'shuts down or restarts this Mac'],
  [/^(empty (trash|bin)|delete immediately|erase\b.*)/, 'deletes for good, with no way back'],
  [/^(move to (trash|bin)|delete)$/, 'deletes what is selected'],
  // A named thing deleted: "Delete Note", "Delete Conversation…", "Delete Mailbox".
  [/^delete \S/, 'deletes something'],
  // A password manager's extension, or the browser's own, filling a saved login or card.
  [
    /^(fill|autofill|auto-fill|fill password|fill login|fill credit card|use password|use passkey)\b/,
    'fills in a saved password, login or card'
  ],
  [/^(show clipboard|zwischenablage einblenden)$/, 'shows what you copied'],
  // Common German labels, as macOS shows them on a German Mac.
  [/^(löschen|in den papierkorb legen|papierkorb entleeren)$/, 'deletes something'],
  [/^beenden\b|\bbeenden$/, QUITS_REASON],
  [/^(senden|jetzt senden|absenden)$/, SENDS_REASON],
  [/^(bezahlen|kaufen)$/, 'sends something or spends money'],
  [/^force quit/, 'force quits an app, losing anything unsaved'],
  [/^(quit|quit and .*|quit all.*)$|^quit \S/, QUITS_REASON],
  [/^(sign out|sign out of .*)$/, 'signs you out of an account'],
  [
    /^(reset|erase all content and settings|restore defaults|factory reset).*$/,
    'resets settings or data'
  ],
  [/^(uninstall|remove account|delete account).*$/, 'removes an app or an account'],
  [
    /^(send|send now|send message|send email|send all|send again|send to (?!.*(money|payment)).*|post|post now|post reply|reply|reply all|submit|submit form|publish|tweet)$/,
    SENDS_REASON
  ],
  [
    /^(pay|pay now|buy|buy now|purchase|place order|confirm payment|confirm purchase|subscribe|transfer|send money|send payment)$/,
    'sends something or spends money'
  ]
]

/** The part of a picture to enlarge, kept inside the picture and not absurdly small. */
export function zoomRect(
  shot: Shot,
  r: { x: number; y: number; width: number; height: number }
): { x: number; y: number; width: number; height: number } | null {
  const x = Math.max(0, Math.min(shot.width, Math.round(r.x)))
  const y = Math.max(0, Math.min(shot.height, Math.round(r.y)))
  const width = Math.min(shot.width - x, Math.round(r.width))
  const height = Math.min(shot.height - y, Math.round(r.height))
  return width >= 20 && height >= 20 ? { x, y, width, height } : null
}

/**
 * Whether a question typed at the dot may carry one picture of the screen as
 * it was at that moment (`glanceForDot` in main/computer-use.ts).
 *
 * The question itself is the asking — there is no agent running yet to put a
 * yes to — so the only things that can stop it are standing ones: computer use
 * off, this turned off on its own, macOS not giving Screen Recording, or a
 * password manager, Keychain or the lock screen showing on the display being
 * pictured. The last two are the whole reason this is a function and not an
 * `&&`: they are what must never be photographed by a path that does not ask.
 */
export function mayGlance(now: {
  /** Computer use is on at all. */
  enabled: boolean
  /** The dot's glance is on (it can be turned off on its own). */
  glance: boolean
  /** macOS has granted Screen Recording. */
  screen: boolean
  /** The app in front is one it stays out of. */
  frontOffLimits: boolean
  /** An app it stays out of has a window on the display being pictured. */
  secretOnDisplay: boolean
}): boolean {
  if (!now.enabled || !now.glance || !now.screen) return false
  return !now.frontOffLimits && !now.secretOnDisplay
}

/** Whether two rectangles on the desktop share any area. */
export function overlaps(a: ScreenArea, b: ScreenArea): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/** The panes of System Settings an agent can open straight to, and their addresses. */
export const SETTINGS_PANES = {
  general: 'com.apple.systempreferences.GeneralSettings',
  appearance: 'com.apple.Appearance-Settings.extension',
  wifi: 'com.apple.wifi-settings-extension',
  bluetooth: 'com.apple.BluetoothSettings',
  network: 'com.apple.Network-Settings.extension',
  notifications: 'com.apple.Notifications-Settings.extension',
  sound: 'com.apple.Sound-Settings.extension',
  displays: 'com.apple.Displays-Settings.extension',
  battery: 'com.apple.Battery-Settings.extension',
  keyboard: 'com.apple.Keyboard-Settings.extension',
  trackpad: 'com.apple.Trackpad-Settings.extension',
  privacy: 'com.apple.preference.security?Privacy',
  accessibility: 'com.apple.preference.security?Privacy_Accessibility',
  'screen-recording': 'com.apple.preference.security?Privacy_ScreenCapture'
} as const

export type SettingsPane = keyof typeof SETTINGS_PANES

/** The address that opens System Settings at a pane. */
export function settingsUrl(pane: SettingsPane): string {
  return `x-apple.systempreferences:${SETTINGS_PANES[pane]}`
}

/** System Settings, as the app an agent is working in when it opens a pane. */
export const SYSTEM_SETTINGS: AppRef = {
  id: 'com.apple.systempreferences',
  name: 'System Settings'
}

/** The word under the ring that shows where an action is about to happen. Empty for none. */
export function ringLabel(action: { type: string; button?: string; count?: number }): string {
  switch (action.type) {
    case 'click':
      return action.button === 'right'
        ? 'Right-click'
        : (action.count ?? 1) === 2
          ? 'Double-click'
          : (action.count ?? 1) === 3
            ? 'Triple-click'
            : 'Click'
    case 'drag':
      return 'Drag from here'
    case 'scroll':
      return 'Scroll'
    default:
      return ''
  }
}

/** A window on screen, as the helper lists them front to back. */
export interface LaidWindow {
  /** The app it belongs to; null when nothing names it (the system's own). */
  app: { id: string; name: string } | null
  owner: string
  layer: number
  frame: ScreenArea
}

/** What a window is to a picture: shown, covered over, or not there at all. */
export type WindowPart = 'show' | 'hide' | 'skip'

/**
 * How a window is treated in a picture that shows only the apps the user
 * allowed. The Dock's window spans the display and is mostly nothing, as are
 * the screen-wide overlays some utilities keep: they neither show nor cover.
 * The menu bar is the system's and stays. Everything else belongs to an app,
 * and is covered unless that app was allowed.
 */
export function windowPart(
  w: LaidWindow,
  display: ScreenArea,
  allowed: (id: string) => boolean
): WindowPart {
  if (w.app?.id.toLowerCase() === 'com.apple.dock') return 'skip'
  if (!w.app) return w.owner === 'Window Server' ? 'show' : 'hide'
  if (allowed(w.app.id)) return 'show'
  const ordinary = w.layer === 0 || w.layer === 3 || w.layer === 8
  const spans =
    w.frame.x <= display.x &&
    w.frame.y <= display.y &&
    w.frame.x + w.frame.width >= display.x + display.width &&
    w.frame.y + w.frame.height >= display.y + display.height
  return !ordinary && spans ? 'skip' : 'hide'
}

/**
 * Covers, in a picture of a display, everything that is not a window of an
 * allowed app: other apps' windows, notifications, the desktop behind them.
 * `pixels` is four bytes a pixel and is changed in place. Returns the apps
 * that had something covered, front first.
 */
export function coverOthers(
  pixels: Uint8Array,
  shot: Shot,
  windows: LaidWindow[],
  allowed: (id: string) => boolean,
  grey = 0x2b
): string[] {
  const { width, height, area } = shot
  const k = width / area.width
  // 1 where the topmost thing is an allowed app's window. Back to front, so
  // each window overrules what it sits on.
  const keep = new Uint8Array(width * height)
  const hidden = new Map<string, true>()
  for (let i = windows.length - 1; i >= 0; i--) {
    const w = windows[i]
    const part = windowPart(w, area, allowed)
    if (part === 'skip') continue
    const x0 = Math.max(0, Math.floor((w.frame.x - area.x) * k))
    const y0 = Math.max(0, Math.floor((w.frame.y - area.y) * k))
    const x1 = Math.min(width, Math.ceil((w.frame.x + w.frame.width - area.x) * k))
    const y1 = Math.min(height, Math.ceil((w.frame.y + w.frame.height - area.y) * k))
    if (x1 <= x0 || y1 <= y0) continue
    const v = part === 'show' ? 1 : 0
    for (let y = y0; y < y1; y++) keep.fill(v, y * width + x0, y * width + x1)
  }
  // Named front first, and only those with something of theirs left covered.
  for (const w of windows) {
    if (!w.app || windowPart(w, area, allowed) !== 'hide' || hidden.has(w.app.name)) continue
    if (overlaps(w.frame, area)) hidden.set(w.app.name, true)
  }
  for (let i = 0; i < keep.length; i++) {
    if (keep[i]) continue
    const p = i * 4
    pixels[p] = pixels[p + 1] = pixels[p + 2] = grey
    pixels[p + 3] = 255
  }
  return [...hidden.keys()]
}

/**
 * What a step is, said before it is taken: for the question the step-by-step
 * mode asks ahead of each one. Null for a step that changes nothing and is not
 * worth a question (moving the pointer, scrolling). `label`: what the control
 * under a click is called, when accessibility knows.
 */
export function stepText(
  action:
    | { type: 'move' | 'scroll' }
    | { type: 'click'; x: number; y: number; button?: string; count?: number }
    | { type: 'drag'; x: number; y: number; toX: number; toY: number }
    | { type: 'type'; text: string }
    | { type: 'key'; keys: string },
  label = ''
): string | null {
  switch (action.type) {
    case 'move':
    case 'scroll':
      return null
    case 'click': {
      const how =
        action.button === 'right'
          ? 'Right-click'
          : (action.count ?? 1) >= 3
            ? 'Triple-click'
            : action.count === 2
              ? 'Double-click'
              : 'Click'
      const name = label.replace(/\s+/g, ' ').trim().slice(0, 60)
      return name
        ? `${how} "${name}"`
        : `${how} at ${Math.round(action.x)}, ${Math.round(action.y)}`
    }
    case 'drag':
      return `Drag from ${Math.round(action.x)}, ${Math.round(action.y)} to ${Math.round(action.toX)}, ${Math.round(action.toY)}`
    case 'type':
      return `Type ${shownText(action.text)}`
    case 'key':
      return `Press ${action.keys}`
  }
}

/**
 * Text about to be typed or put somewhere, as the question shows it: all of
 * it up to a generous length, with each line break visible. A question that
 * showed only the first line let "echo hi" be approved with "rm -rf" under it.
 */
export function shownText(text: string, max = 600): string {
  const lines = text.split('\n').length
  const shown = text.slice(0, max).replace(/\r?\n/g, ' ⏎ ')
  const cut = text.length > max ? `… and ${text.length - max} more characters` : ''
  return `"${shown}"${cut}${lines > 1 ? ` (${lines} lines)` : ''}`
}

/** The levels of a menu path written "File > Export > PDF…", empty ones dropped. */
export function menuLevels(path: string): string[] {
  return path
    .split('>')
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * Why an agent may not be given the Mac because of how its own shell runs, or
 * null. Computer use leans on Superagent seeing each shell command first (the
 * guard that refuses a second way to the mouse, the keyboard and the screen).
 * Codex in its full-access mode asks about nothing, so nothing is seen.
 */
export function shellGapReason(
  provider: string,
  permissionMode: string | undefined
): string | null {
  const full = !permissionMode || permissionMode === 'bypassPermissions'
  return provider === 'codex' && full
    ? 'Computer use is not available to Codex in Full mode: there Codex runs its commands without Superagent seeing them, which the safeguards for using the Mac depend on. Tell the user to switch this conversation to Ask mode (the Mode picker under the message box) and ask again.'
    : null
}

/** Whether a key combination pastes: ⌘V with or without other modifiers. */
export function isPaste(keys: string): boolean {
  const parts = normalKeyCombo(keys).split('+')
  return parts[parts.length - 1] === 'v' && parts.includes('cmd')
}

/**
 * Grey out the windows of the given apps, and only those: a password manager open beside
 * the app the agent works in. Refusing every picture while one was anywhere on the display
 * stopped computer use 17 times in a few weeks; covering its windows keeps its secrets out
 * of the picture just as well. Returns the names of the apps covered.
 */
export function coverApps(
  pixels: Uint8Array,
  shot: Shot,
  windows: LaidWindow[],
  covered: (id: string) => boolean,
  grey = 0x2b
): string[] {
  const { width, height, area } = shot
  const k = width / area.width
  const names = new Set<string>()
  for (const w of windows) {
    if (!w.app || !covered(w.app.id) || !overlaps(w.frame, area)) continue
    const x0 = Math.max(0, Math.floor((w.frame.x - area.x) * k))
    const y0 = Math.max(0, Math.floor((w.frame.y - area.y) * k))
    const x1 = Math.min(width, Math.ceil((w.frame.x + w.frame.width - area.x) * k))
    const y1 = Math.min(height, Math.ceil((w.frame.y + w.frame.height - area.y) * k))
    if (x1 <= x0 || y1 <= y0) continue
    names.add(w.app.name)
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const p = (y * width + x) * 4
        pixels[p] = pixels[p + 1] = pixels[p + 2] = grey
        pixels[p + 3] = 255
      }
  }
  return [...names]
}

/**
 * The ordinary windows of other apps in front of ours, front to back in `windows`; null when ours is not on
 * the screen at all. Ours but not where it should be (it was being moved): nothing is taken to be in front.
 */
export function windowsInFront(windows: LaidWindow[], ours: ScreenArea): ScreenArea[] | null {
  const mine = (w: LaidWindow): boolean => !!w.app && isSelfApp(w.app.id)
  const near = (a: number, b: number): boolean => Math.abs(a - b) <= 2
  const at = windows.findIndex(
    (w) =>
      mine(w) &&
      near(w.frame.x, ours.x) &&
      near(w.frame.y, ours.y) &&
      near(w.frame.width, ours.width) &&
      near(w.frame.height, ours.height)
  )
  if (at < 0) return windows.some((w) => mine(w) && w.layer === 0) ? [] : null
  return windows
    .slice(0, at)
    .filter((w) => w.app && !mine(w) && w.layer === 0)
    .map((w) => w.frame)
}

/** Grey out parts of a picture, except where another window lies over them. */
export function coverAreas(
  pixels: Uint8Array,
  shot: Shot,
  areas: ScreenArea[],
  inFront: ScreenArea[],
  grey = 0x2b
): void {
  const { width, height, area } = shot
  const k = width / area.width
  for (const a of areas) {
    const x0 = Math.max(0, Math.floor((a.x - area.x) * k))
    const y0 = Math.max(0, Math.floor((a.y - area.y) * k))
    const x1 = Math.min(width, Math.ceil((a.x + a.width - area.x) * k))
    const y1 = Math.min(height, Math.ceil((a.y + a.height - area.y) * k))
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) {
        const [sx, sy] = [area.x + (x + 0.5) / k, area.y + (y + 0.5) / k]
        if (inFront.some((f) => sx >= f.x && sx < f.x + f.width && sy >= f.y && sy < f.y + f.height)) continue
        const p = (y * width + x) * 4
        pixels[p] = pixels[p + 1] = pixels[p + 2] = grey
        pixels[p + 3] = 255
      }
  }
}
