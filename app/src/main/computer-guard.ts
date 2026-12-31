/**
 * The agent's own shell must not be a second way to the mouse, the keyboard or
 * the screen. Computer use goes through the computer_* tools, where the user is
 * asked, some apps are out of bounds and ⌥Esc stops it; a shell command that
 * posts events or photographs the screen would have none of that.
 *
 * This reads a command the way sim-guard.ts does: a list of the known ways,
 * not a proof. It stops the ordinary routes and says why, so an agent that
 * meant well is pointed at the tools.
 */

const HEARS = 'listens to what this Mac plays'
/** Core Audio's process tap, by the names it goes by in Swift, Objective-C and C. */
const HEAR_API = /\b(AudioHardwareCreateProcessTap|CATapDescription|kAudioAggregateDeviceTapListKey)\b/

const WAYS: [pattern: RegExp, what: string][] = [
  // Superagent's own helper, by name or path.
  [/(^|[\s;&|(`'"/])cuse(["'`\s;&|)]|$)/, 'runs the computer-use helper directly'],
  // AppleScript / JXA driving the keyboard or mouse through System Events.
  [
    /osascript[\s\S]*(system events|systemevents)[\s\S]*(keystroke|key code|key down|click|perform action)/i,
    'drives the keyboard or mouse through System Events'
  ],
  [/osascript[\s\S]*(keystroke|key code)\b/i, 'types through AppleScript'],
  [
    /\b(cliclick|xdotool|ydotool|skhd\s+-k|hidutil\s+property\s+--set)\b/i,
    'posts mouse or keyboard events'
  ],
  [
    /\b(CGEventPost|CGEventCreateMouseEvent|CGEventCreateKeyboardEvent|CGWarpMouseCursorPosition|AXUIElementPerformAction|IOHIDPostEvent)\b/,
    'posts mouse or keyboard events'
  ],
  [
    /\b(pyautogui|pynput|robotjs|nut-js|nutjs|enigo|autopy|keyboard\.press|mouse\.click)\b/i,
    'posts mouse or keyboard events'
  ],
  // The screen, outside the consent and the apps that are out of bounds.
  [/(^|[\s;&|(`'"/])screencapture(["'`\s;&|)]|$)/, "photographs the user's screen"],
  // Computer use's own live stream of the display (it refuses to run unless
  // Superagent started it; this says why instead of letting it try).
  [/(^|[\s;&|(`'"/])screenstream(["'`\s;&|)]|$)/, "streams the user's screen"],
  [
    /\b(CGDisplayCreateImage|CGWindowListCreateImage|SCScreenshotManager|ImageGrab\.grab|mss\(\))/,
    "photographs the user's screen"
  ],
  // What the Mac plays (the others in a call). Meetings' helper refuses everyone but Superagent itself;
  // this says why. A name in a command is all this sees: a program built elsewhere is not stopped here.
  [/(^|[\s;&|(`'"/])callsound(["'`\s;&|)]|$)/, HEARS],
  [HEAR_API, HEARS],
  // The clipboard, which the tools ask about each time it is read.
  [/(^|[\s;&|(`'"/])pbpaste(["'`\s;&|)]|$)/, "reads the user's clipboard"],
  // Granting itself the permissions, or resetting them.
  [/\btccutil\b/, "changes this Mac's privacy permissions"],
  [/TCC\.db/, "changes this Mac's privacy permissions"]
]

/** Why this command is refused, or null when it has nothing to do with it. */
export function computerShellVerdict(command: string): string | null {
  const hit = WAYS.find(([pattern]) => pattern.test(command))
  if (!hit) return null
  if (hit[1] === HEARS)
    return (
      `Blocked by Superagent: this command ${HEARS}. Only the person starts that, with Record in Meetings, and it ` +
      'is always shown. Do not look for another way: say what you wanted to do and let the user decide.'
    )
  return (
    `Blocked by Superagent: this command ${hit[1]}. The mouse, the keyboard and the screen are only ` +
    'reached through the computer_* tools, where the user is asked first and can stop it; if those ' +
    'tools are not there, computer use is turned off and the user has not agreed to it. Do not look ' +
    'for another way: say what you wanted to do and let the user decide.'
  )
}

/** Called before a shell tool runs; null lets it through. */
export function computerBeforeShell(toolName: string, input: unknown): string | null {
  // Claude's shell, and Antigravity's.
  if (!/^(Bash|run_command|run_terminal_command|shell)$/i.test(toolName)) return null
  const command = (input as { command?: unknown } | null)?.command
  return typeof command === 'string' && command ? computerShellVerdict(command) : null
}

/**
 * What a file would be able to do, when it is being written by the agent: a
 * script that posts events or photographs the screen is the same thing as the
 * command, one step removed. Not refused outright (someone may really be
 * building such a tool, this app included): the user is asked.
 */
const IN_A_FILE: [pattern: RegExp, what: string][] = [
  [
    /\b(CGEventPost|CGEventCreateMouseEvent|CGEventCreateKeyboardEvent|CGWarpMouseCursorPosition|AXUIElementPerformAction|IOHIDPostEvent)\b/,
    'post mouse or keyboard events'
  ],
  [
    /\b(pyautogui|pynput|robotjs|nut-js|nutjs|enigo|autopy|cliclick)\b/i,
    'post mouse or keyboard events'
  ],
  [
    /(system events|systemevents)[\s\S]{0,400}(keystroke|key code|key down|click|perform action)/i,
    'drive the keyboard or mouse through System Events'
  ],
  [
    /\b(CGDisplayCreateImage|CGWindowListCreateImage|SCScreenshotManager|SCStream|ImageGrab\.grab)\b|(^|[\s;&|(`'"/])screencapture\s/,
    "photograph the user's screen"
  ],
  [HEAR_API, 'listen to what this Mac plays'],
  [/\btccutil\b|TCC\.db/, "change this Mac's privacy permissions"]
]

/** The text a file tool is about to put on disk, whichever tool it is. */
function writtenText(toolName: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>
  const str = (v: unknown): string => (typeof v === 'string' ? v : '')
  if (toolName === 'Write') return str(i.content)
  if (toolName === 'Edit') return str(i.new_string)
  if (toolName === 'NotebookEdit') return str(i.new_source)
  if (toolName === 'MultiEdit' && Array.isArray(i.edits))
    return i.edits.map((e) => str((e as Record<string, unknown>)?.new_string)).join('\n')
  return ''
}

/**
 * What to ask the user before a file is written, or null when the file has
 * nothing to do with the mouse, keyboard or screen.
 */
export function computerBeforeWrite(toolName: string, input: unknown): string | null {
  const text = writtenText(toolName, input)
  if (!text) return null
  const hit = IN_A_FILE.find(([pattern]) => pattern.test(text))
  if (!hit) return null
  const path = String((input as Record<string, unknown>)?.file_path ?? 'a file')
  return `Write code that can ${hit[1]}, into ${path}.\nRun, it would do that without asking you first. Allow only if building such a tool is what you asked for.`
}
