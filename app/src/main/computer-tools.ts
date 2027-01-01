import { anySealed } from './sign-in-seal'
import { asComputerTool } from './login-hold'
import { execFile } from 'child_process'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { createHash } from 'crypto'
import {
  appApproved,
  appNamed,
  approveApp,
  appsShowing,
  offLimitsFor,
  readClipboard,
  writeClipboard,
  appsToAsk,
  fillControl,
  pickMenu,
  pressControl,
  readUi,
  riskAt,
  clipboardIsOwn,
  controlAt,
  stepByStep,
  takeZoom,
  waitForControl,
  act,
  computerUseEnabled,
  grantConsent,
  hasConsent,
  notReady,
  settle,
  settleAfterAction,
  takeScreenshot,
  touchConsent,
  type ComputerAction,
  enableComputerUse,
  permissionsMissing,
  requestPermission,
  awaitReady,
  relaunchApp,
  behindApp,
  readUiBehind,
  pressBehind,
  fillBehind,
  menuBehind,
  windowPicture,
  waitForControlBehind,
  frontApp,
  showOverlay,
  giveBack,
  notBehindById,
  type BehindApp
} from './computer-use'
import { hooksIntact, requestApproval } from './hooks'
import { canShowPause, pauseAlwaysAsk, loadPauseSettings, reviewPause } from './computer-pause'
import { noteComputer, noteTiming } from './computer-log'
import { addPhase, keyPauseKind, pauseAfter, timedStep, waitForFront, type PauseKind } from './computer-timing'
import { within } from './promise-timeout'
import {
  appCaution,
  COMPUTER_STOP_HOTKEY,
  riskyControl,
  SETTINGS_PANES,
  settingsUrl,
  SYSTEM_SETTINGS,
  type SettingsPane,
  riskyShortcut,
  isPaste,
  menuLevels,
  stepText,
  shownText,
  validKeyCombo,
  unchangedNote,
  uiDelta,
  type UiSnapshot
} from '../shared/computer-use'
import {
  normalKeyCombo,
  QUITS_FRONT_REASON,
  QUITS_REASON,
  SENDS_REASON
} from '../shared/computer-use'
import {
  looksSensitive,
  returnSends,
  reviewMode,
  sendShortcutReason
} from '../shared/computer-pause'

/**
 * A Paste menu item, in the languages macOS most often shows it in: Edit >
 * Paste is ⌘V by another road, and asked about the same way.
 */
const PASTE_LABEL =
  /^(paste|einsetzen|einfügen|coller|pegar|incolla|plakken|klistra in|wklej|вставить|貼り付け|粘贴|붙여넣기)(?!\p{L})/iu

/** The text a window shows, after its controls: read only, not numbered. */
function shownTexts(texts: string[] | undefined): string {
  return texts?.length
    ? `\nText in the window (to read, not to act on):\n${texts.map((t) => `"${t}"`).join('\n')}`
    : ''
}

export interface ComputerContext {
  workspaceId: string
  /** The chat's id, or the pane's when there is none: who the yes belongs to. */
  sessionId: string
}

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
type Result = { content: Content[]; isError?: boolean }

const failed = (text: string): Result => ({ isError: true, content: [{ type: 'text', text }] })
const said_ = (text: string): Result => ({ content: [{ type: 'text', text }] })

/**
 * How one step runs inside a batch (computer_do) or on its own. quiet: no
 * picture afterwards, the batch looks once at the end. risky: called when the
 * step turned out to be one that is asked about every time, so the batch can
 * stop after it. picture: an AX action returns the screen as well as the text.
 */
interface StepOpts {
  quiet?: boolean
  /** What kind of action it is, for how long it is given to show (pauseAfter). */
  kind?: PauseKind
  risky?: () => void
  picture?: boolean
}

export const CONSENT_PREVIEW =
  'Use this Mac: see the screen, move the pointer, click and type in your apps, for this task.\n' +
  `It asks again after ten minutes idle. ${COMPUTER_STOP_HOTKEY.replace('Alt', '⌥').replace('+Escape', 'Esc')} stops it at any time.`

/**
 * The agent's tools for using the Mac itself. Registered only while computer
 * use is turned on, and each one checks again when called: the permissions,
 * and that this conversation has been allowed to.
 */
/**
 * Every tool this registers. The Computer chat has tools of its own that begin
 * computer_ (they arrange Superagent's windows, in mcp.ts); a name used twice
 * stops the whole tool server from starting, so these are checked against them.
 */
export const COMPUTER_TOOL_NAMES = [
  'computer_screenshot',
  'computer_click',
  'computer_move',
  'computer_drag',
  'computer_scroll',
  'computer_type',
  'computer_key',
  'computer_open_mac_app',
  'computer_read_ui',
  'computer_zoom',
  'computer_wait',
  'computer_windows',
  'computer_press',
  'computer_fill',
  'computer_menu',
  'computer_wait_for',
  'computer_open_settings',
  'computer_clipboard_read',
  'computer_clipboard_write',
  'computer_window_screenshot',
  'computer_do',
  'computer_show'
] as const

/**
 * Why a conversation's agent may not use the Mac because of how its own shell
 * runs, or null. Asked of agent.ts, which knows the sessions; set at startup
 * so this module does not import it.
 */
let shellGap: (chatId: string) => string | null = () => null
export function setShellGapProbe(fn: typeof shellGap): void {
  shellGap = fn
}

export const ENABLE_PREVIEW =
  'Computer use is off. Turn it on, and use this Mac for this: see the screen, move the pointer, click and type in your apps.\n' +
  `It asks again for each app, and after ten minutes idle; Settings → Computer use turns it off. ${COMPUTER_STOP_HOTKEY.replace('Alt', '⌥').replace('+Escape', 'Esc')} stops it at any time.`

/** The ask for the Mac's own permissions, and the wait while they are given. */
export function grantPreview(missing: ('screen' | 'accessibility')[]): string {
  const names = missing.map((m) =>
    m === 'screen' ? 'Screen Recording (to see the screen)' : 'Accessibility (to click and type)'
  )
  return (
    `Superagent needs macOS permission: ${names.join(' and ')}.\n` +
    'Open System Settings to allow it? Superagent waits while you do, then carries on.'
  )
}
export const RESTART_PREVIEW =
  'Allowed. macOS applies Screen Recording once Superagent is opened again. Restart Superagent now?\n' +
  'This conversation is here when it is back; ask again then.'
/** How long the user is given to find the switch. */
const GRANT_WAIT_MS = 180_000

/**
 * While Superagent is signing in anywhere (logins.ts), no computer tool runs: a
 * screenshot or the accessibility tree of the person's browser, or its
 * developer tools, could show what is being filled. Wraps every tool, so none
 * added later is left out.
 */
function holdWhileSigningIn(server: McpServer): McpServer {
  const register = server.registerTool.bind(server) as (...a: unknown[]) => unknown
  return new Proxy(server, {
    get(target, key, recv) {
      if (key !== 'registerTool') return Reflect.get(target, key, recv)
      return (...args: unknown[]) => {
        const handler = args[args.length - 1] as (...h: unknown[]) => Promise<unknown>
        // The person's own saved-login offer is off the screen while it runs, and a page they
        // just filled is not looked at or worked on (login-hold.ts).
        const refused = (text: string): unknown => ({ content: [{ type: 'text', text }] })
        return register(...args.slice(0, -1), (...h: unknown[]) =>
          asComputerTool(
            async () =>
              anySealed()
                ? refused(
                    'Superagent is signing in to a site right now; the screen and keyboard are held until it is done. Try again in a few seconds.'
                  )
                : handler(...h),
            refused
          )
        )
      }
    }
  })
}

export function registerComputerTools(outer: McpServer, ctx: ComputerContext): void {
  const server = holdWhileSigningIn(outer)
  // Registered whether or not computer use is on: off, the first call asks the
  // user to turn it on (the gate below), which is the one way anyone finds
  // the switch when they ask the dot what it sees.
  const owner = ctx.sessionId

  /** Ready, and allowed by the user for this conversation; else what to say. */
  const gate = async (): Promise<string | null> => {
    if (!computerUseEnabled()) {
      const on = await requestApproval(
        ctx.workspaceId,
        ctx.sessionId,
        'mcp__cove-browser__computer_use',
        ENABLE_PREVIEW,
        'permission'
      )
      if (!on)
        return 'The user did not turn computer use on. Do not ask again this conversation; say what you would have done, or do it another way.'
      enableComputerUse()
      grantConsent(owner)
    }
    let missing = notReady()
    // The Mac's own permissions not given yet: the user is walked through them
    // from here, wherever here is (the dot, the phone), instead of being sent
    // to find Settings; the call waits for the switch and then goes ahead.
    const toGrant = missing ? permissionsMissing() : []
    if (missing && toGrant.length > 0) {
      const guide = await requestApproval(
        ctx.workspaceId,
        ctx.sessionId,
        'mcp__cove-browser__computer_use',
        grantPreview(toGrant),
        'permission'
      )
      if (!guide) return missing
      for (const which of toGrant) await requestPermission(which)
      const got = await awaitReady(GRANT_WAIT_MS)
      if (got === 'restart') {
        const again = await requestApproval(
          ctx.workspaceId,
          ctx.sessionId,
          'mcp__cove-browser__computer_use',
          RESTART_PREVIEW,
          'permission'
        )
        if (again) relaunchApp()
        return 'The permission is allowed, and macOS applies it once Superagent is opened again. Tell the user to restart Superagent (Settings → About, or quit and open it) and ask you again after.'
      }
      if (got === 'timeout')
        return `The permissions were not given in time. ${notReady() ?? ''} Ask the user whether to try again.`
      missing = notReady()
    }
    if (missing) return missing
    // The guards on the agent's own shell live in the hooks. Gone, and they
    // cannot be put back: no hands on the Mac until they are.
    if (!hooksIntact())
      return "Superagent's safety hooks are missing from this Mac's Claude settings and could not be put back, so computer use is paused. Tell the user; restarting Superagent restores them."
    // An agent whose shell Superagent cannot see into is not given the Mac as
    // well: its shell would be a second, unwatched way to the same screen.
    const gap = shellGap(owner)
    if (gap) return gap
    if (hasConsent(owner)) return null
    const yes = await requestApproval(
      ctx.workspaceId,
      ctx.sessionId,
      'mcp__cove-browser__computer_use',
      CONSENT_PREVIEW,
      'permission'
    )
    if (!yes)
      return 'The user did not allow using the Mac for this. Do not try again; ask what they would like instead, or do it another way.'
    grantConsent(owner)
    return null
  }

  /** The screen as it is now, with what the agent needs to know to point at it. */
  let lastFrame: string | null = null
  const look = async (note: string, display?: number): Promise<Result> => {
    const s = await within(
      takeScreenshot(owner, display),
      15_000,
      'Taking the screenshot timed out. Try computer_read_ui to inspect the controls without a picture, or try the screenshot again.'
    )
    const others = s.displays.filter((d) => !d.current)
    // After an action only: a plain screenshot has nothing to compare against.
    const frame = createHash('sha1').update(s.jpeg).digest('hex')
    const same = note ? unchangedNote(lastFrame, frame) : ''
    lastFrame = frame
    return {
      content: [
        {
          type: 'text',
          text:
            `${note}${same}${note ? ' ' : ''}Screen: ${s.shot.width}×${s.shot.height} pixels, top left 0,0. ` +
            'Coordinates you pass are in these pixels.' +
            (s.hidden.length
              ? ` The user shows you only the apps they allowed: the grey parts are covered, not empty. Covered here: ${s.hidden.slice(0, 12).join(', ')}. To work in one of them, open it with computer_open_mac_app or act in it, and the user is asked.`
              : '') +
            (s.covered ?? '') +
            (others.length
              ? ` Other displays: ${others.map((d) => `#${d.index} (${d.width}×${d.height})`).join(', ')}; pass display to computer_screenshot to look at one.`
              : '')
        },
        { type: 'image', data: s.jpeg.toString('base64'), mimeType: 'image/jpeg' }
      ]
    }
  }

  /** For the record of what was done with the Mac (computer-log.ts). */
  const note = (what: string, kind: 'did' | 'looked' | 'refused' = 'did'): void =>
    noteComputer({ owner, what: what.replace(/\.$/, ''), kind })
  /** Something that was not done, and why, both told to the agent and kept. */
  const refused = (e: unknown): Result => {
    const why = (e as Error).message
    note(`Not done: ${why.split(/(?<=[.:]) /)[0].slice(0, 140)}`, 'refused')
    return failed(why)
  }

  /** The step-by-step question: this is what comes next, may it? */
  const askStep = (step: string): Promise<boolean> =>
    requestApproval(
      ctx.workspaceId,
      ctx.sessionId,
      'mcp__cove-browser__computer_use',
      `Next step: ${step}.`,
      'permission'
    )
  /**
   * A risk, put to the user: a countdown with Cancel / Do now for the lower
   * tier (a send, a quit; shared/computer-pause.ts), the blocking question for
   * everything else, and always the question when the user chose "always ask",
   * when no countdown can be shown, or when it reads like a login or a card.
   */
  const confirmRisk = async (text: string): Promise<'yes' | 'no' | 'cancelled' | 'stopped'> => {
    const reason = text.includes(SENDS_REASON)
      ? SENDS_REASON
      : text.includes(QUITS_REASON)
        ? QUITS_REASON
        : text.includes(QUITS_FRONT_REASON)
          ? QUITS_FRONT_REASON
          : text
    const canShow = canShowPause()
    if (canShow) await loadPauseSettings()
    const mode = reviewMode({
      reason,
      alwaysAsk: pauseAlwaysAsk(),
      canShow,
      sensitive: looksSensitive(text)
    })
    if (mode === 'pause') {
      const r = await reviewPause(text)
      note(`Review pause: ${text.slice(0, 100)} (${r === 'go' ? 'went ahead' : r})`)
      return r === 'go' ? 'yes' : r === 'stopped' ? 'stopped' : 'cancelled'
    }
    const yes = await requestApproval(
      ctx.workspaceId,
      ctx.sessionId,
      'mcp__cove-browser__computer_use',
      text,
      'permission'
    )
    return yes ? 'yes' : 'no'
  }
  const CANCELLED =
    'The user cancelled it in the review pause, so nothing was done. Do not do it another way; ask what they would like instead.'

  const STEP_REFUSED =
    'The user did not allow that step. Do not do it another way; stop and ask what they would like instead.'

  /**
   * Pasting what the user copied puts it where the agent then sees it: the
   * same question as reading the clipboard, unless this conversation put it
   * there itself.
   */
  const mayPaste = async (): Promise<string | null> => {
    if (await clipboardIsOwn(owner)) return null
    const yes = await requestApproval(
      ctx.workspaceId,
      ctx.sessionId,
      'mcp__cove-browser__computer_use',
      'Paste what is on your clipboard.\nWhatever you last copied will be put in the app, where the agent can see it.',
      'permission'
    )
    return yes
      ? null
      : 'The user did not allow pasting their clipboard. Do not try another way; to paste text of your own, put it there first with computer_clipboard_write.'
  }

  /**
   * For a tool that asks and then does something itself: ⌥Esc while the
   * question was up means no, whatever was answered afterwards.
   */
  const STOPPED_MEANWHILE =
    'The user stopped computer use while that was being asked, so nothing was done. Ask again through the tool only if they want to go on.'

  /** Run a tool body and keep what it cost, phase by phase (computer-timing.ts). */
  const logged = async (tool: string, run: () => Promise<Result>): Promise<Result> => {
    const { result, timing } = await timedStep(run)
    noteTiming({
      tool,
      ms: timing.ms as Record<string, number>,
      total: timing.total,
      settled: timing.settled
    })
    return result
  }

  /** Do it, let the screen catch up, and show what it looks like now. */
  const doThen = (action: ComputerAction, said: string, opts: StepOpts = {}): Promise<Result> =>
    logged(action.type, () => doThenRun(action, said, opts))
  const doThenRun = async (
    action: ComputerAction,
    said: string,
    opts: StepOpts
  ): Promise<Result> => {
    const no = await gate()
    if (no) return failed(no)
    try {
      if (action.type === 'key' && isPaste(action.keys)) {
        opts.risky?.()
        const stop = await mayPaste()
        if (stop) return failed(stop)
      }
      // A shortcut that quits, logs out or deletes is asked about every time,
      // and so is a click on a menu item or button named for the same things.
      // ⌘↩ sends in a mail or chat app: the same countdown as a Send button.
      // Whether it could be a send at all, from the key or text alone (meta, command and
      // cmd are the same key: "meta+return"). Only then is the app in front asked.
      const couldSend =
        action.type === 'key'
          ? /(^|\+)(return|d)$/.test(normalKeyCombo(action.keys))
          : action.type === 'type' && /[\r\n]/.test(action.text)
      // Fails closed: when the app in front cannot be read, a key that could send is
      // treated as a send (the countdown), never waved through.
      const sends: string | null = !couldSend
        ? null
        : await (async (): Promise<string | null> => {
            try {
              const id = (await frontApp())?.id
              if (action.type === 'key') return sendShortcutReason(action.keys, id)
              return returnSends(id) ? SENDS_REASON : null
            } catch {
              return SENDS_REASON
            }
          })()
      const shortcut =
        action.type === 'key'
          ? (sends ?? riskyShortcut(action.keys))
          : action.type === 'type'
            ? sends
            : null
      const risk = shortcut
        ? action.type === 'type'
          ? `Type text with a line break: it ${shortcut}.`
          : `Press ${action.type === 'key' ? action.keys : ''}: it ${shortcut}.`
        : await riskAt(owner, action)
      if (risk) {
        opts.risky?.()
        const answer = await confirmRisk(risk)
        if (answer === 'stopped') return failed(STOPPED_MEANWHILE)
        if (answer === 'cancelled') return failed(CANCELLED)
        if (answer === 'no')
          return failed(
            shortcut
              ? 'The user did not allow that shortcut. Do not press it another way; ask what they would like instead.'
              : 'The user did not allow that click. Do not reach it another way; ask what they would like instead.'
          )
      }
      // Each app, the first time this conversation would touch it.
      for (const app of await appsToAsk(owner, action)) {
        const caution = appCaution(app.id)
        const yes = await requestApproval(
          ctx.workspaceId,
          ctx.sessionId,
          'mcp__cove-browser__computer_use',
          `Work in ${app.name}: click and type in its windows, for this task.${caution ? `\n${caution}` : ''}`,
          'permission'
        )
        if (!yes)
          return failed(
            `The user did not allow working in ${app.name}. Do not try again there; ask what they would like instead, or do it another way.`
          )
        approveApp(owner, app.id)
      }
      // Step by step: each one is put to the user first, in words, unless it
      // was just asked about for being risky.
      if (!risk && stepByStep()) {
        const under = async (): Promise<string> =>
          action.type === 'click'
            ? ((await controlAt(owner, action).catch(() => null))?.label ?? '')
            : ''
        const label = await under()
        const step = stepText(action, label)
        if (step && !(await askStep(step))) return failed(STEP_REFUSED)
        // The yes was to what was named. Something else under the point by
        // the time it was given is not what was agreed to.
        if (step && (await under()) !== label)
          return failed(
            'What is under that point changed while the user was being asked, so nothing was clicked. Look again.'
          )
      }
      await act(owner, action)
      note(said)
      await settleAfterAction(
        owner,
        action.type === 'key'
          ? keyPauseKind(action.keys)
          : action.type === 'type' || action.type === 'scroll'
            ? action.type
            : 'click',
        !!opts.quiet
      )
      return opts.quiet ? said_(said) : await look(said)
    } catch (e) {
      return refused(e)
    }
  }

  /** May this conversation work in this app? Refused, asked the first time, or already yes. */
  const mayWorkIn = async (app: { id: string; name: string }): Promise<string | null> => {
    const out = offLimitsFor(app)
    if (out) return out
    if (appApproved(owner, app.id)) return null
    const caution = appCaution(app.id)
    const yes = await requestApproval(
      ctx.workspaceId,
      ctx.sessionId,
      'mcp__cove-browser__computer_use',
      `Work in ${app.name}: click and type in its windows, for this task.${caution ? `\n${caution}` : ''}`,
      'permission'
    )
    if (!yes)
      return `The user did not allow working in ${app.name}. Do not try again there; ask what they would like instead, or do it another way.`
    approveApp(owner, app.id)
    return null
  }

  // --- working in an app from behind ---------------------------------------

  const APP_ARG = z
    .string()
    .min(1)
    .max(100)
    .optional()
    .describe(
      'Work in this app from behind, by its name ("Mail", "Notes"): its window is read and acted in without bringing it to the front, moving the pointer or typing, so the user can keep using the Mac. Pass it unless the user asked for work on their screen: left out, you work in the window in front, which is theirs.'
    )

  /** The app named, open and allowed for this conversation (asked the first time), or why not. */
  const behind = async (name: string): Promise<BehindApp | string> => {
    const no = await gate()
    if (no) return no
    let target: BehindApp
    try {
      target = await behindApp(name)
    } catch (e) {
      return (e as Error).message
    }
    return (await mayWorkIn(target.app)) ?? target
  }

  /** After something was done from behind: that window alone, never the rest of the screen. */
  const lookBehind = async (target: BehindApp, said: string): Promise<Result> => {
    try {
      const p = await windowPicture(owner, target)
      return {
        content: [
          {
            type: 'text',
            text:
              `${said}${said ? ' ' : ''}${target.app.name}${p.title ? ` — ${p.title}` : ''}, its window alone (${p.width}×${p.height}), worked in from behind: ` +
              'nothing in it is clicked by a point. Use computer_read_ui with app for its controls.' +
              p.covered
          },
          { type: 'image', data: p.jpeg.toString('base64'), mimeType: 'image/jpeg' }
        ]
      }
    } catch (e) {
      // The action stands; only the picture could not be had.
      return { content: [{ type: 'text', text: `${said} (${(e as Error).message})` }] }
    }
  }

  /** Press, fill or pick a menu in an app from behind: the same questions as in front. */
  const byNameBehind = async (
    appName: string,
    risky: string | null,
    what: string,
    doIt: (target: BehindApp) => Promise<string>,
    said: string,
    picture = false
  ): Promise<Result> => {
    const target = await behind(appName)
    if (typeof target === 'string') return failed(target)
    try {
      if (risky) {
        const answer = await confirmRisk(`${what} in ${target.app.name}: it ${risky}.`)
        if (answer === 'stopped') return failed(STOPPED_MEANWHILE)
        if (answer === 'cancelled') return failed(CANCELLED)
        if (answer === 'no')
          return failed(
            'The user did not allow that. Do not reach it another way; ask what they would like instead.'
          )
      }
      if (!risky && what && stepByStep() && !(await askStep(`${what} in ${target.app.name}`)))
        return failed(STEP_REFUSED)
      if (!hasConsent(owner)) return failed(STOPPED_MEANWHILE)
      const snap = (): Promise<UiSnapshot | null> =>
        readUiBehind(owner, target).then(
          (u) => ({ app: u.app, window: u.window, lines: u.lines }),
          () => null
        )
      const before = picture ? null : await snap()
      const extra = await doIt(target)
      note(`${said.replace(/\.$/, '')} in ${target.app.name}`)
      await settle()
      if (!picture) {
        const after = await snap()
        return said_(`${said}${extra}${after ? ` ${uiDelta(before, after)}` : ''}`)
      }
      return await lookBehind(target, `${said}${extra}`)
    } catch (e) {
      return refused(e)
    }
  }

  server.registerTool(
    'computer_window_screenshot',
    {
      description:
        "A picture of one app's window alone, by the app's name, even when it is behind other windows. Nothing is brought to the front and the rest of the screen is not in it: the way to see an app you are working in from behind while the user uses the Mac.",
      inputSchema: { app: z.string().min(1).max(100) }
    },
    async ({ app }) => {
      const target = await behind(app)
      if (typeof target === 'string') return failed(target)
      note(`Looked at ${target.app.name}'s window`, 'looked')
      const r = await lookBehind(target, '')
      return r.content.length > 1 ? r : failed(String((r.content[0] as { text?: string }).text))
    }
  )

  const point = {
    x: z.number().describe('Pixels from the left of the screenshot.'),
    y: z.number().describe('Pixels from the top of the screenshot.')
  }

  server.registerTool(
    'computer_screenshot',
    {
      description:
        "See this Mac's screen: returns it as an image, and its size in pixels. This is how you look before you act and check after. Points you pass to the other computer_* tools are pixels on the LATEST screenshot. Shows the display the pointer is on unless another is asked for.",
      inputSchema: {
        display: z.number().int().min(0).optional().describe('Which display, by its number.')
      }
    },
    async ({ display }) => {
      const no = await gate()
      if (no) return failed(no)
      try {
        const seen = await look('', display)
        note('Looked at the screen', 'looked')
        return seen
      } catch (e) {
        return refused(e)
      }
    }
  )

  server.registerTool(
    'computer_click',
    {
      description:
        'Click at a point on the latest screenshot. button is left (default), right or middle; count 2 for a double click, 3 for a triple. Returns the screen afterwards.',
      inputSchema: {
        ...point,
        button: z.enum(['left', 'right', 'middle']).optional(),
        count: z.number().int().min(1).max(3).optional()
      }
    },
    ({ x, y, button, count }) =>
      doThen({ type: 'click', x, y, button, count }, `Clicked at ${x}, ${y}.`)
  )

  server.registerTool(
    'computer_read_ui',
    {
      description:
        "The controls of the window in front, by name: every button, field, checkbox, menu and link with what it is called, what it holds, and the point on the latest screenshot to click for it. Surer than reading small text off the picture; use it when a screenshot does not make clear what something is or where exactly it is. Works without a screenshot, and is often enough by itself to know where to click. A password field is listed but never read. With app, the controls of that app's window from behind, numbered for computer_press, computer_fill and computer_menu with the same app.",
      inputSchema: { app: APP_ARG }
    },
    async ({ app }) => {
      if (app) {
        const target = await behind(app)
        if (typeof target === 'string') return failed(target)
        try {
          const ui = await readUiBehind(owner, target)
          note(`Read the controls of ${ui.app} from behind`, 'looked')
          return {
            content: [
              {
                type: 'text',
                text: ui.lines.length
                  ? `${ui.app}${ui.window ? ` — ${ui.window}` : ''}, from behind (pass app: "${app}" to act on these by number):\n${ui.lines.join('\n')}${shownTexts(ui.texts)}`
                  : `${ui.app} does not describe its controls, so it cannot be worked in from behind. Look at it with computer_window_screenshot; bring it to the front with computer_open_mac_app only if the user asked for this on their screen.`
              }
            ]
          }
        } catch (e) {
          return failed((e as Error).message)
        }
      }
      const no = await gate()
      if (no) return failed(no)
      try {
        const ui = await readUi(owner)
        note(`Read the controls of ${ui.app || 'the window in front'}`, 'looked')
        return {
          content: [
            {
              type: 'text',
              text: ui.lines.length
                ? `${ui.app}${ui.window ? ` — ${ui.window}` : ''}\n${ui.lines.join('\n')}${shownTexts(ui.texts)}`
                : `${ui.app || 'This app'} does not describe its controls. Go by the screenshot instead.`
            }
          ]
        }
      } catch (e) {
        return failed((e as Error).message)
      }
    }
  )

  /** The controls of the window in front now, or null when they cannot be read. */
  const snapshot = (): Promise<UiSnapshot | null> =>
    readUi(owner).then(
      (u) => ({ app: u.app, window: u.window, lines: u.lines }),
      () => null
    )

  /** Act on a control by name: the same questions as for a click, then the screen. */
  const byName = (
    risky: string | null,
    what: string,
    doIt: () => Promise<void>,
    said: string,
    opts: StepOpts = {}
  ): Promise<Result> => logged('by-name', () => byNameRun(risky, what, doIt, said, opts))
  const byNameRun = async (
    risky: string | null,
    what: string,
    doIt: () => Promise<void>,
    said: string,
    opts: StepOpts
  ): Promise<Result> => {
    const no = await gate()
    if (no) return failed(no)
    try {
      // The app in front is the one being worked in: asked about the first time.
      for (const app of await appsToAsk(owner, { type: 'key', keys: 'return' })) {
        const caution = appCaution(app.id)
        const yes = await requestApproval(
          ctx.workspaceId,
          ctx.sessionId,
          'mcp__cove-browser__computer_use',
          `Work in ${app.name}: click and type in its windows, for this task.${caution ? `\n${caution}` : ''}`,
          'permission'
        )
        if (!yes)
          return failed(
            `The user did not allow working in ${app.name}. Do not try again there; ask what they would like instead, or do it another way.`
          )
        approveApp(owner, app.id)
      }
      if (risky) {
        opts.risky?.()
        const answer = await confirmRisk(`${what}: it ${risky}.`)
        if (answer === 'stopped') return failed(STOPPED_MEANWHILE)
        if (answer === 'cancelled') return failed(CANCELLED)
        if (answer === 'no')
          return failed(
            'The user did not allow that. Do not reach it another way; ask what they would like instead.'
          )
      }
      if (!risky && what && stepByStep() && !(await askStep(what))) return failed(STEP_REFUSED)
      // The controls before, to say afterwards what the action changed.
      const before = opts.picture ? null : await snapshot()
      await doIt()
      note(said)
      await settle(pauseAfter(opts.kind ?? 'press', !!opts.quiet))
      if (opts.quiet) return said_(said)
      // The controls that changed, in words: no picture unless one was asked for.
      if (!opts.picture) {
        const after = await snapshot()
        return said_(after ? `${said} ${uiDelta(before, after)}` : said)
      }
      // The screen afterwards when it can be seen; the action stands either way.
      return await look(said).catch(() => ({ content: [{ type: 'text', text: said }] }) as Result)
    } catch (e) {
      return failed((e as Error).message)
    }
  }

  const PICTURE_ARG = z
    .boolean()
    .optional()
    .describe(
      'Also return a picture of the screen (of the window, with app). Leave it out: the result already says what changed.'
    )

  const control = {
    index: z.number().int().min(0).describe('The number in brackets from computer_read_ui.'),
    name: z.string().max(300).describe('What computer_read_ui called it, exactly.')
  }

  const pressItem = (
    index: number,
    name: string,
    app: string | undefined,
    opts: StepOpts = {}
  ): Promise<Result> => {
    const press = (): Promise<Result> =>
      app
        ? byNameBehind(
            app,
            riskyControl('AXButton', name),
            `Press "${name}"`,
            (t) => pressBehind(owner, t, index, name),
            `Pressed "${name}".`,
            opts.picture
          )
        : byName(
            riskyControl('AXButton', name),
            `Press "${name}"`,
            () => pressControl(owner, index, name),
            `Pressed "${name}".`,
            { ...opts, kind: 'press' }
          )
    // The Paste menu item pressed by its number is Edit > Paste: the same question.
    if (!PASTE_LABEL.test(name.trim())) return press()
    return gate().then(async (no) => {
      opts.risky?.()
      const stop = no ?? (await mayPaste())
      return stop ? failed(stop) : press()
    })
  }

  server.registerTool(
    'computer_press',
    {
      description:
        'Press a button, checkbox, link or menu by its number and name from computer_read_ui, without moving the pointer. Surer than clicking at a point: prefer it whenever the control is in that list. Returns what changed (the window, the controls that are new or hold a new value) as text, not a picture, unless picture: true. With app, in that app from behind (numbers from computer_read_ui with the same app).',
      inputSchema: { ...control, app: APP_ARG, picture: PICTURE_ARG }
    },
    ({ index, name, app, picture }) => pressItem(index, name, app, { picture })
  )

  const fillItem = (
    index: number,
    name: string,
    text: string,
    app: string | undefined,
    opts: StepOpts = {}
  ): Promise<Result> =>
    app
      ? byNameBehind(
          app,
          null,
          `Put this in "${name}": ${shownText(text)}`,
          (t) => fillBehind(owner, t, index, name, text),
          `Filled "${name}".`,
          opts.picture
        )
      : byName(
          null,
          `Put this in "${name}": ${shownText(text)}`,
          () => fillControl(owner, index, name, text),
          `Filled "${name}".`,
          { ...opts, kind: 'fill' }
        )

  server.registerTool(
    'computer_fill',
    {
      description:
        'Put text in a text field by its number and name from computer_read_ui, replacing what is there, without clicking in it or typing key by key. Never works on a password field. Returns the field and what changed as text, not a picture, unless picture: true. With app, in that app from behind.',
      inputSchema: { ...control, text: z.string().max(4000), app: APP_ARG, picture: PICTURE_ARG }
    },
    ({ index, name, text, app, picture }) => fillItem(index, name, text, app, { picture })
  )

  const pickItem = (
    path: string,
    app: string | undefined,
    opts: StepOpts = {}
  ): Promise<Result> => {
    // The levels as the helper will take them: it drops an empty one, so a
    // path ending in ">" used to be judged by its nothing and pick its
    // "Quit" unasked. What is judged and what is picked are the same list.
    const levels = menuLevels(path)
    if (levels.length < 2)
      return Promise.resolve(
        failed('Give the menu and the item, with ">" between them: "File > Save".')
      )
    const clean = levels.join(' > ')
    const item = levels[levels.length - 1]
    const pick = (): Promise<Result> =>
      app
        ? byNameBehind(
            app,
            riskyControl('AXMenuItem', item),
            `Pick ${clean}`,
            (t) => menuBehind(owner, t, clean),
            `Picked ${clean}.`,
            opts.picture
          )
        : byName(
            riskyControl('AXMenuItem', item),
            `Pick ${clean}`,
            () => pickMenu(owner, clean),
            `Picked ${clean}.`,
            { ...opts, kind: 'menu' }
          )
    // Edit > Paste is ⌘V by another road.
    if (!PASTE_LABEL.test(item)) return pick()
    return gate().then(async (no) => {
      opts.risky?.()
      const stop = no ?? (await mayPaste())
      return stop ? failed(stop) : pick()
    })
  }

  server.registerTool(
    'computer_menu',
    {
      description:
        'Pick a menu item of the app in front by its path, written with ">" between the levels and the item spelled as the menu shows it: "File > Export > PDF…", "Edit > Select All". No clicking through menus. Returns what changed as text, not a picture, unless picture: true. With app, a menu item of that app from behind, without bringing it forward.',
      inputSchema: { path: z.string().min(1).max(300), app: APP_ARG, picture: PICTURE_ARG }
    },
    ({ path, app, picture }) => pickItem(path, app, { picture })
  )

  // --- a batch of steps in one call ----------------------------------------

  const BATCH_MAX = 8
  const stepSchema = z.discriminatedUnion('do', [
    z.object({
      do: z.literal('click'),
      ...point,
      button: z.enum(['left', 'right', 'middle']).optional(),
      count: z.number().int().min(1).max(3).optional()
    }),
    z.object({
      do: z.literal('scroll'),
      ...point,
      dy: z.number().int().min(-50).max(50).default(-5),
      dx: z.number().int().min(-50).max(50).default(0)
    }),
    z.object({ do: z.literal('type'), text: z.string().min(1).max(4000) }),
    z.object({ do: z.literal('key'), keys: z.string().min(1).max(40) }),
    z.object({ do: z.literal('press'), ...control }),
    z.object({ do: z.literal('fill'), ...control, text: z.string().max(4000) }),
    z.object({ do: z.literal('menu'), path: z.string().min(1).max(300) }),
    z.object({ do: z.literal('open_app'), name: z.string().min(1).max(100) }),
    z.object({ do: z.literal('wait'), seconds: z.number().min(0.5).max(5) })
  ])
  type BatchStep = z.infer<typeof stepSchema>

  /** One step of a batch, through the same questions as the tool of that name, with no picture. */
  const runStep = (step: BatchStep, opts: StepOpts): Promise<Result> => {
    switch (step.do) {
      case 'click':
        return doThen(
          { type: 'click', x: step.x, y: step.y, button: step.button, count: step.count },
          `Clicked at ${step.x}, ${step.y}.`,
          opts
        )
      case 'scroll':
        return doThen(
          { type: 'scroll', x: step.x, y: step.y, dx: step.dx, dy: step.dy },
          `Scrolled at ${step.x}, ${step.y}.`,
          opts
        )
      case 'type':
        return doThen(
          { type: 'type', text: step.text },
          `Typed ${step.text.length} characters.`,
          opts
        )
      case 'key': {
        const keys = step.keys.trim()
        return validKeyCombo(keys)
          ? doThen({ type: 'key', keys }, `Pressed ${keys}.`, opts)
          : Promise.resolve(failed(`"${step.keys}" is not a key or shortcut.`))
      }
      case 'press':
        return pressItem(step.index, step.name, undefined, opts)
      case 'fill':
        return fillItem(step.index, step.name, step.text, undefined, opts)
      case 'menu':
        return pickItem(step.path, undefined, opts)
      case 'open_app':
        return openApp(step.name, false, true)
      case 'wait':
        return gate().then(async (no) => {
          if (no) return failed(no)
          touchConsent(owner)
          await settle(Math.round(step.seconds * 1000))
          return said_(`Waited ${step.seconds} s.`)
        })
    }
  }

  server.registerTool(
    'computer_do',
    {
      description:
        `Do up to ${BATCH_MAX} steps in a row in ONE call, then look once: far quicker than one call per step. Steps: click, scroll (by a point), type, key, press and fill (by number and name from computer_read_ui), menu (by path), open_app, wait. It works in the app in front, on the user's screen: only for what they asked you to do there; otherwise work from behind (app). ` +
        'Every step is checked and asked about exactly as the tool of its name would: a new app asks first, and nothing after it runs until answered. ' +
        'The batch STOPS at the first step that is refused, fails, is one that is asked about every time (delete, quit, log out, paste), or finds the screen changed under it, and says which step it stopped at; do the rest yourself after looking. ' +
        'A click or scroll by point is only allowed as the first step (what comes before could move things); after that use press, fill, menu or keys. ' +
        'then: "ui" (default) returns what changed in the window as text, "screenshot" returns the screen, "none" returns only what was done. ' +
        'Example: open_app TextEdit, key cmd+n, type the sentence, key cmd+s, type the name, key return.',
      inputSchema: {
        steps: z.array(stepSchema).min(1).max(BATCH_MAX),
        then: z.enum(['ui', 'screenshot', 'none']).optional()
      }
    },
    async ({ steps, then }) => {
      const no = await gate()
      if (no) return failed(no)
      const before = then === 'screenshot' || then === 'none' ? null : await snapshot()
      const done: string[] = []
      let lastKind: PauseKind | undefined
      const rest = (from: number): string =>
        from < steps.length ? ` Steps ${from + 1}–${steps.length} were not done.` : ''
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]
        const n = `step ${i + 1} of ${steps.length} (${step.do})`
        if ((step.do === 'click' || step.do === 'scroll') && i > 0) {
          note(`Not done: batch stopped at ${n}`, 'refused')
          return failed(
            `Stopped at ${n}, before doing it: a point on the screen may no longer be where it was after the steps before it. ` +
              `Done so far: ${done.join(' ') || 'nothing'}${rest(i)} Look (computer_screenshot), then click.`
          )
        }
        if (!hasConsent(owner)) return failed(`Stopped at ${n}: ${STOPPED_MEANWHILE}`)
        let asked = false
        const r = await runStep(step, { quiet: true, risky: () => (asked = true) })
        const said = r.content.map((c) => (c.type === 'text' ? c.text : '')).join(' ')
        if (r.isError)
          return failed(
            `Stopped at ${n}: ${said} Done so far: ${done.join(' ') || 'nothing'}${rest(i)}`
          )
        done.push(said)
        lastKind =
          step.do === 'key'
            ? keyPauseKind(step.keys.trim())
            : step.do === 'open_app' || step.do === 'wait'
              ? undefined
              : step.do
        // A step that had to be asked about was something the batch should not
        // run on past: look before the rest.
        if (asked && i < steps.length - 1) {
          note(`Batch paused after ${n}`)
          return said_(
            `Stopped after ${n}, which was asked about and allowed: ${done.join(' ')}${rest(i + 1)} Look, then go on.`
          )
        }
      }
      const summary = `Done, ${steps.length} step${steps.length === 1 ? '' : 's'}: ${done.join(' ')}`
      note(`Did ${steps.length} step${steps.length === 1 ? '' : 's'} in one go`)
      if (then === 'none') return said_(summary)
      // The steps inside the batch waited only as long as the next one needed; what the
      // last one did gets its full time to show before the batch looks.
      if (lastKind) await settle(Math.max(0, pauseAfter(lastKind, false) - pauseAfter(lastKind, true)))
      try {
        if (then === 'screenshot') return await look(summary)
        const after = await snapshot()
        return said_(after ? `${summary}\n${uiDelta(before, after)}` : summary)
      } catch (e) {
        return said_(`${summary} (${(e as Error).message})`)
      }
    }
  )

  server.registerTool(
    'computer_show',
    {
      description:
        'Draw on the screen FOR THE PERSON: a circle, box, arrow or note, tagged "Superagent", for a few seconds. Use it to show where you are looking, what you mean ("this one") or what to do next, and in teach mode: when the person asks "show me how" or "where is it", circle or arrow the control instead of clicking it, and say the step in text. It takes no clicks and no focus, is not in your screenshots, and goes away on its own, on Stop and when the session ends. It presses nothing. Give a point (x, y on the latest screenshot; w, h for a box or radius w for a circle; toX, toY for an arrow) or control: part of a control\'s name in the window in front (a circle, box, arrow or note is placed on it from its real position).',
      inputSchema: {
        kind: z.enum(['circle', 'box', 'arrow', 'text']),
        x: z.number().optional().describe('Pixels from the left of the screenshot.'),
        y: z.number().optional().describe('Pixels from the top of the screenshot.'),
        w: z.number().optional().describe('Box width, or a circle\'s radius, in screenshot pixels.'),
        h: z.number().optional().describe('Box height, in screenshot pixels.'),
        toX: z.number().optional().describe('Arrow head, from the left of the screenshot.'),
        toY: z.number().optional().describe('Arrow head, from the top of the screenshot.'),
        control: z.string().max(200).optional().describe('Name (or part of it) of a control in the window in front.'),
        text: z.string().max(200).optional().describe('A few words shown with it (a short reply, "Click Save").'),
        ms: z.number().min(500).max(15000).optional().describe('How long it stays; 4000 by default.')
      }
    },
    async ({ kind, x, y, w, h, toX, toY, control, text, ms }) => {
      const no = await gate()
      if (no) return failed(no)
      try {
        const said = await showOverlay(owner, {
          kind,
          x,
          y,
          w,
          h,
          x2: undefined,
          y2: undefined,
          toX,
          toY,
          control,
          text: text ?? '',
          ms: ms ?? 4000
        })
        note(`Showed a ${kind} on screen`)
        return said_(`Showed a ${said}. Nothing was clicked.`)
      } catch (e) {
        return failed((e as Error).message)
      }
    }
  )

  server.registerTool(
    'computer_zoom',
    {
      description:
        'A closer look at part of the screen: the region, in pixels of the latest screenshot, enlarged at full sharpness. For text too small to read. Points for the other tools are still those of the full screenshot, not of this picture.',
      inputSchema: {
        ...point,
        width: z.number().min(20).describe('Width of the region, in screenshot pixels.'),
        height: z.number().min(20).describe('Height of the region, in screenshot pixels.')
      }
    },
    async ({ x, y, width, height }) => {
      const no = await gate()
      if (no) return failed(no)
      try {
        const z = await takeZoom(owner, { x, y, width, height })
        return {
          content: [
            {
              type: 'text',
              text: `The region at ${Math.round(x)},${Math.round(y)}, ${Math.round(width)}×${Math.round(height)}, enlarged. Coordinates you pass are still those of the full screenshot.${z.covered}`
            },
            { type: 'image', data: z.jpeg.toString('base64'), mimeType: 'image/jpeg' }
          ]
        }
      } catch (e) {
        return failed((e as Error).message)
      }
    }
  )

  server.registerTool(
    'computer_wait',
    {
      description:
        'Wait for something on screen to finish (a page loading, an app opening, a progress bar), then return the screen. Up to 10 seconds a call.',
      inputSchema: { seconds: z.number().min(0.5).max(10) }
    },
    async ({ seconds }) => {
      const no = await gate()
      if (no) return failed(no)
      touchConsent(owner)
      await settle(Math.round(seconds * 1000))
      try {
        return await look(`Waited ${seconds} s.`)
      } catch (e) {
        return failed((e as Error).message)
      }
    }
  )

  server.registerTool(
    'computer_wait_for',
    {
      description:
        'Wait until a control with this text in its name appears in the window in front (a "Done" button, a result), or with gone: true until it disappears (a progress bar, "Loading…"). Better than waiting a fixed time. Up to 30 seconds a call; returns whether it happened and the controls as they are then. With app, waits in that app from behind.',
      inputSchema: {
        text: z.string().min(1).max(200),
        gone: z.boolean().optional(),
        seconds: z.number().min(1).max(30).optional(),
        app: APP_ARG
      }
    },
    async ({ text, gone, seconds, app }) => {
      let target: BehindApp | null = null
      if (app) {
        const t = await behind(app)
        if (typeof t === 'string') return failed(t)
        target = t
      } else {
        const no = await gate()
        if (no) return failed(no)
      }
      try {
        const r = target
          ? await waitForControlBehind(owner, target, text, !!gone, seconds ?? 10)
          : await waitForControl(owner, text, !!gone, seconds ?? 10)
        const what = gone ? `"${text}" was gone` : `"${text}" was there`
        return {
          content: [
            {
              type: 'text',
              text:
                (r.happened
                  ? `After ${r.waited} s, ${what}.`
                  : `Still ${gone ? 'there' : 'not there'} after ${r.waited} s: "${text}".`) +
                (r.ui.lines.length ? `\n${r.ui.lines.join('\n')}` : '') +
                shownTexts(r.ui.texts)
            }
          ]
        }
      } catch (e) {
        return failed((e as Error).message)
      }
    }
  )

  server.registerTool(
    'computer_windows',
    {
      description:
        'Which apps have a window on screen, and which is in front. Cheaper than a screenshot when that is all you need to know.',
      inputSchema: {}
    },
    async () => {
      const no = await gate()
      if (no) return failed(no)
      try {
        const w = await appsShowing(owner)
        return {
          content: [
            {
              type: 'text',
              text: `In front: ${w.front || 'unknown'}.\nOn screen: ${w.apps.join(', ') || 'nothing'}.`
            }
          ]
        }
      } catch (e) {
        return failed((e as Error).message)
      }
    }
  )

  server.registerTool(
    'computer_move',
    {
      description:
        'Move the pointer to a point without clicking: to hover over something (a menu, a tooltip). Returns the screen afterwards.',
      inputSchema: point
    },
    ({ x, y }) => doThen({ type: 'move', x, y }, `Pointer at ${x}, ${y}.`)
  )

  server.registerTool(
    'computer_drag',
    {
      description:
        'Press at one point, drag to another and let go: moving a file, a slider, a window, a selection. Returns the screen afterwards.',
      inputSchema: {
        ...point,
        toX: z.number().describe('Where to let go: pixels from the left.'),
        toY: z.number().describe('Where to let go: pixels from the top.')
      }
    },
    ({ x, y, toX, toY }) =>
      doThen({ type: 'drag', x, y, toX, toY }, `Dragged from ${x}, ${y} to ${toX}, ${toY}.`)
  )

  server.registerTool(
    'computer_scroll',
    {
      description:
        'Scroll with the pointer over a point. dy is lines: negative scrolls down the page, positive up; dx likewise sideways. Returns the screen afterwards.',
      inputSchema: {
        ...point,
        dy: z.number().int().min(-50).max(50).default(-5),
        dx: z.number().int().min(-50).max(50).default(0)
      }
    },
    ({ x, y, dx, dy }) => doThen({ type: 'scroll', x, y, dx, dy }, `Scrolled at ${x}, ${y}.`)
  )

  server.registerTool(
    'computer_type',
    {
      description:
        'Type text at the cursor, as if on the keyboard: click the field first. A newline in the text presses Return. Never type a password, a card number or a one-time code: ask the user to enter those themselves. Returns the screen afterwards.',
      inputSchema: { text: z.string().min(1).max(4000) }
    },
    ({ text }) => doThen({ type: 'type', text }, `Typed ${text.length} characters.`)
  )

  server.registerTool(
    'computer_key',
    {
      description:
        'Press a key or a shortcut: "return", "escape", "tab", "cmd+c", "cmd+shift+4", "cmd+space", arrows as "up"/"down"/"left"/"right". Modifiers (cmd, shift, alt, ctrl, fn) joined to one key with +. Returns the screen afterwards.',
      inputSchema: { keys: z.string().min(1).max(40) }
    },
    ({ keys }) =>
      validKeyCombo(keys.trim())
        ? doThen({ type: 'key', keys: keys.trim() }, `Pressed ${keys.trim()}.`)
        : Promise.resolve(
            failed(
              `"${keys}" is not a key or shortcut: use modifiers (cmd, shift, alt, ctrl, fn) joined with + to ONE key, like "cmd+c" or "return".`
            )
          )
  )

  /** Open an app (front or behind): the tool, and a step of computer_do (quiet: no picture). */
  const openApp = async (
    name: string,
    background: boolean | undefined,
    quiet = false
  ): Promise<Result> => {
    const no = await gate()
    if (no) return failed(no)
    // Which app that is, before it is opened: one that is out of bounds is
    // not brought to the front at all, and any other is asked about first.
    const which = await appNamed(name)
    // Not known by that name: not opened on the chance that it is something.
    // A path, or a name macOS resolves another way, would otherwise open an
    // app nobody was asked about.
    if (!which)
      return failed(
        `There is no app called "${name}" on this Mac that can be identified. Use its name as it appears in the Applications folder.`
      )
    // Never to be worked in from behind (a terminal, System Settings,
    // Superagent): refused before it is asked about or opened, not after.
    const never = background ? notBehindById(which.id) : null
    if (never) return failed(never)
    const asked = !appApproved(owner, which.id)
    const stop = await mayWorkIn(which)
    if (stop) return failed(stop)
    // Step by step: bringing an app forward is a step too, unless the
    // question about working in it was only just answered.
    if (!asked && stepByStep() && !(await askStep(`Open ${which.name}`)))
      return failed(STEP_REFUSED)
    if (!hasConsent(owner)) return failed(STOPPED_MEANWHILE)
    if (background) {
      // The app the user is in, to give back if this one takes the front.
      const before = await frontApp()
      // By its bundle id, the app that was checked and asked about; -g keeps
      // it behind, whatever the user is in stays in front.
      const err = await new Promise<string>((resolve) =>
        execFile('/usr/bin/open', ['-g', '-b', which.id], { timeout: 15_000 }, (e, _o, stderr) =>
          resolve(e ? String(stderr || e.message).trim() : '')
        )
      )
      if (err) return failed(`Could not open "${name}": ${err.slice(0, 200)}`)
      note(`Opened ${which.name} behind`)
      touchConsent(owner)
      // A cold start takes a moment to have a process and a window. Only
      // "not open yet" is waited out; any other answer is the answer.
      let target: BehindApp | null = null
      for (let i = 0; i < 20 && !target; i++) {
        await settle(300)
        try {
          target = await behindApp(which)
        } catch (e) {
          const why = (e as Error).message
          if (!/is not open/.test(why)) return failed(why)
        }
      }
      if (!target)
        return failed(`${which.name} did not start. Try again; open it in front only if the user asked for it on their screen.`)
      // Some apps bring themselves forward as they start: the user gets theirs back.
      const back = await giveBack(before, target.app)
      return await lookBehind(target, `Opened ${target.app.name} behind the user's windows.${back}`)
    }
    // By its bundle id: the app that was checked and asked about, not
    // whatever another lookup of the name might find.
    const opened = await new Promise<string>((resolve) =>
      execFile('/usr/bin/open', ['-b', which.id], { timeout: 15_000 }, (err, _o, stderr) =>
        resolve(err ? String(stderr || err.message).trim() : '')
      )
    )
    if (opened) return failed(`Could not open "${name}": ${opened.slice(0, 200)}`)
    note(`Opened ${name}`)
    touchConsent(owner)
    // Until it is in front (and has drawn), not a guessed 900 ms.
    const shown = await waitForFront(
      async () => (await frontApp())?.id === which.id,
      (ms) => settle(ms)
    )
    addPhase('settle', shown.ms)
    try {
      return quiet ? said_(`Opened ${name}.`) : await look(`Opened ${name}.`)
    } catch (e) {
      return failed((e as Error).message)
    }
  }

  server.registerTool(
    'computer_open_mac_app',
    {
      description:
        'Open an app on this Mac by name ("Finder", "System Settings", "Figma"). Pass background: true, the normal way: it opens behind the user\'s windows without taking the screen, to work in from behind (the app argument of computer_read_ui, computer_press, computer_fill, computer_menu), and returns its window alone. Without it the app comes to the front, over what the user is doing: only when they asked for it on their screen. Returns the screen afterwards.',
      inputSchema: {
        name: z.string().min(1).max(100),
        background: z
          .boolean()
          .optional()
          .describe('Open it behind, leaving the user in the app they are using. Pass true unless they asked to have it in front.')
      }
    },
    ({ name, background }) => openApp(name, background)
  )

  server.registerTool(
    'computer_open_settings',
    {
      description:
        'Open System Settings straight at a pane, instead of clicking through it: general, appearance, wifi, bluetooth, network, notifications, sound, displays, battery, keyboard, trackpad, privacy, accessibility, screen-recording. Returns the screen afterwards.',
      inputSchema: {
        pane: z.enum(Object.keys(SETTINGS_PANES) as [SettingsPane, ...SettingsPane[]])
      }
    },
    async ({ pane }) => {
      const known = appApproved(owner, SYSTEM_SETTINGS.id)
      const no = (await gate()) ?? (await mayWorkIn(SYSTEM_SETTINGS))
      if (no) return failed(no)
      if (known && stepByStep() && !(await askStep(`Open System Settings at ${pane}`)))
        return failed(STEP_REFUSED)
      if (!hasConsent(owner)) return failed(STOPPED_MEANWHILE)
      const opened = await new Promise<string>((resolve) =>
        execFile('/usr/bin/open', [settingsUrl(pane)], { timeout: 15_000 }, (err, _o, stderr) =>
          resolve(err ? String(stderr || err.message).trim() : '')
        )
      )
      if (opened) return failed(`Could not open that pane: ${opened.slice(0, 200)}`)
      note(`Opened System Settings at ${pane}`)
      touchConsent(owner)
      await settle(1200)
      return await look(`Opened System Settings at ${pane}.`).catch(
        () =>
          ({ content: [{ type: 'text', text: `Opened System Settings at ${pane}.` }] }) as Result
      )
    }
  )

  server.registerTool(
    'computer_clipboard_read',
    {
      description:
        "Read the text on the user's clipboard. It is theirs and may hold anything, a password included, so they are asked every time: only call this when the task really needs what they copied.",
      inputSchema: {}
    },
    async () => {
      const no = await gate()
      if (no) return failed(no)
      const yes = await requestApproval(
        ctx.workspaceId,
        ctx.sessionId,
        'mcp__cove-browser__computer_use',
        'Read what is on your clipboard.\nWhatever you last copied will be shown to the agent.',
        'permission'
      )
      if (!yes)
        return failed('The user did not allow reading the clipboard. Do not try another way.')
      if (!hasConsent(owner)) return failed(STOPPED_MEANWHILE)
      const text = await readClipboard()
      note('Read the clipboard', 'looked')
      touchConsent(owner)
      return {
        content: [
          {
            type: 'text',
            text: text
              ? `The clipboard holds${text.length > 4000 ? ' (first 4000 characters)' : ''}:\n${text.slice(0, 4000)}`
              : 'The clipboard has no text on it.'
          }
        ]
      }
    }
  )

  server.registerTool(
    'computer_clipboard_write',
    {
      description:
        'Put text on the clipboard, replacing what is there. Then paste it with computer_key "cmd+v": for a long piece of text this is faster and surer than computer_type.',
      inputSchema: { text: z.string().min(1).max(100_000) }
    },
    async ({ text }) => {
      const no = await gate()
      if (no) return failed(no)
      if (stepByStep() && !(await askStep(`Put this on the clipboard: ${shownText(text)}`)))
        return failed(STEP_REFUSED)
      writeClipboard(text, owner)
      note(`Put ${text.length} characters on the clipboard`)
      touchConsent(owner)
      return {
        content: [
          {
            type: 'text',
            text: `${text.length} characters are on the clipboard. Paste with cmd+v.`
          }
        ]
      }
    }
  )
}
