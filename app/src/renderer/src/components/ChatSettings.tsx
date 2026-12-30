import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { BrowserChoice } from '../../../preload'
import type { useBrowserSetting, useConductorSettings } from '../hooks/useChatSettings'
import {
  namesThatFit,
  untilDoneDetails,
  untilDoneHint,
  type ChatMode,
  type Notable
} from '../lib/chat-settings'
import {
  runLine,
  type UntilDoneState
} from '../../../shared/keep-until-done'
import { SignInsDialog } from './SignInsDialog'
import './chat-settings.css'

/**
 * One button under the message box for the settings people set and forget: Mode, Until done,
 * Routing and Answers (a Conductor's Main chat only) and Browser. They were five pills in a row of
 * seven on two lines (2026-12-21, "this is getting a lot now can we clean it up somehow"). The
 * button names the mode and whatever is not at its default (lib/chat-settings.ts); its panel has
 * one row per setting, all the same control: name, choices, one short line.
 */

interface Choice<T> {
  value: T
  label: string
  /** What this choice does, in one short line: every row keeps room for its longest. */
  hint: string
  /** The rest of it, under the row only while this choice is the chosen one. */
  more?: string
  icon?: string
}

/** One setting: its name, its choices side by side, and what the chosen (or pointed-at) one does. */
function SettingRow<T extends string | boolean>({
  id,
  name,
  value,
  choices,
  onPick,
  note,
  agentOff,
  children
}: {
  id: string
  name: string
  value: T
  choices: Choice<T>[]
  onPick: (v: T) => void
  /** Beside the name: "sent on 3 of 50". */
  note?: React.ReactNode
  /** An agent using the Mac may not press it (lib/agent-guard.ts). */
  agentOff?: boolean
  children?: React.ReactNode
}): React.JSX.Element {
  const [pointed, setPointed] = useState<T | null>(null)
  const uid = useId()
  const shown = choices.some((c) => c.value === pointed) ? pointed : value
  // The chosen one's, never the pointed-at one's: pointing must not move the panel.
  const more = choices.find((c) => c.value === value)?.more
  const onArrow = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    const all = [...e.currentTarget.querySelectorAll('button')]
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    if (at < 0) return
    e.preventDefault()
    all[(at + step + all.length) % all.length].focus()
  }
  return (
    <div
      className="chat-setting"
      data-testid={`setting-${id}`}
      data-value={String(value)}
      {...(agentOff ? { 'data-agent-off': '' } : {})}
    >
      <div className="chat-setting-head">
        <span className="chat-setting-name" id={`${uid}-name`}>
          {name}
          {note && <span className="chat-setting-note">{note}</span>}
        </span>
        <div
          className="chat-setting-choices"
          role="group"
          aria-labelledby={`${uid}-name`}
          aria-describedby={more ? `${uid}-hint ${uid}-more` : `${uid}-hint`}
          onKeyDown={onArrow}
          onMouseLeave={() => setPointed(null)}
          onBlur={() => setPointed(null)}
        >
          {choices.map((c) => (
            <button
              key={String(c.value)}
              type="button"
              className={`chat-setting-choice ${c.value === value ? 'on' : ''}`}
              aria-pressed={c.value === value}
              onMouseEnter={() => setPointed(c.value)}
              onFocus={() => setPointed(c.value)}
              // The one already chosen does nothing: a mode pick restarts the agent.
              onClick={() => c.value !== value && onPick(c.value)}
            >
              {c.icon && <img src={c.icon} alt="" />}
              {c.label}
            </button>
          ))}
        </div>
      </div>
      {/* Every line is laid out in the same place, so pointing at a choice never moves the panel. */}
      <div className="chat-setting-hints" id={`${uid}-hint`}>
        {choices.map((c) => (
          <span key={String(c.value)} className={c.value === shown ? 'on' : ''}>
            {c.hint}
          </span>
        ))}
      </div>
      {children}
      {more && (
        <div className="chat-setting-more" id={`${uid}-more`}>
          {more}
        </div>
      )}
    </div>
  )
}

/** How far this run of Until done is against its limits; the time goes on while the panel is open. */
function RunLine({ state }: { state: UntilDoneState }): React.JSX.Element | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 20_000)
    return () => clearInterval(t)
  }, [])
  const line = runLine(state, now)
  return line ? <>{line}</> : null
}

export function ChatSettings({
  open,
  onOpen,
  notable,
  mode,
  confined,
  modeChoices,
  onPickMode,
  untilDone,
  onUntilDone,
  costKnown,
  conductor,
  browser
}: {
  open: boolean
  onOpen: (open: boolean) => void
  notable: Notable[]
  mode: ChatMode
  /** An app somebody else made: what its agent may do is fixed (main/user-app-guard.ts), so it is said, not chosen. */
  confined: boolean
  modeChoices: Choice<ChatMode>[]
  onPickMode: (m: ChatMode) => void
  untilDone: UntilDoneState
  onUntilDone: (on: boolean) => void
  /** The agent says what its turns cost (Claude), so the cost limit works here. */
  costKnown: boolean
  conductor: ReturnType<typeof useConductorSettings>
  browser: ReturnType<typeof useBrowserSetting>
}): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const names = useRef<HTMLSpanElement>(null)
  const ruler = useRef<HTMLSpanElement>(null)
  const [signIns, setSignIns] = useState(false)
  const [fit, setFit] = useState(notable.length)
  const words = notable.map((n) => n.text).join('|')

  // How many names the row has room for, whole. Measured when a width changes, never per render:
  // this chat re-renders with every streamed word.
  const measure = useCallback((): void => {
    const el = root.current
    const row = el?.parentElement
    const btn = button.current
    if (!el || !row || !btn || !names.current || !ruler.current || !el.offsetParent) return
    const css = getComputedStyle(row)
    const inner = row.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight)
    let room: number
    if (el.offsetWidth >= inner - 1) {
      // The narrow list: a row of its own, the names on the right of it.
      room = inner * 0.7
    } else {
      const others = [...row.children].filter((c) => c !== el) as HTMLElement[]
      const gap = parseFloat(css.columnGap) || 0
      // An account name squeezed by this button gets its room back first.
      const acc = row.querySelector<HTMLElement>('.easy-control-account')
      const squeezed = acc ? Math.max(0, Math.min(acc.scrollWidth, 180) - acc.clientWidth) : 0
      room =
        inner -
        others.reduce((sum, o) => sum + (o.offsetWidth ? o.offsetWidth + gap : 0), 0) -
        (btn.offsetWidth - names.current.offsetWidth) -
        squeezed -
        1
    }
    const parts = [...ruler.current.children].map((c) => c.getBoundingClientRect().width)
    const more = parts.pop() ?? 0
    setFit(namesThatFit(room, parts, more))
  }, [])
  useLayoutEffect(measure, [measure, words])
  useEffect(() => {
    const row = root.current?.parentElement
    if (!row) return
    const sizes = new ResizeObserver(measure)
    const watch = (): void => {
      sizes.disconnect()
      sizes.observe(row)
      for (const c of row.children) sizes.observe(c)
    }
    watch()
    // A pill beside it came or went (a dev server, worktrees).
    const kids = new MutationObserver(watch)
    kids.observe(row, { childList: true })
    return () => {
      sizes.disconnect()
      kids.disconnect()
    }
  }, [measure])

  // Esc closes the panel and nothing else (in a Conductor or an opened agent it means back or stop).
  const onOpenRef = useRef(onOpen)
  useEffect(() => {
    onOpenRef.current = onOpen
  })
  useEffect(() => {
    if (!open) return
    const esc = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopImmediatePropagation()
      onOpenRef.current(false)
      button.current?.focus()
    }
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [open])

  const said = notable.map((n) => n.text).join(', ')
  const left = notable.length - fit
  const ownName = browser.ownName
  return (
    <div className="easy-control chat-settings" ref={root}>
      <button
        ref={button}
        type="button"
        className={`easy-control-btn ${open ? 'open' : ''}`}
        data-testid="chat-settings-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Settings: ${said}`}
        title={open ? undefined : `Settings: ${said}`}
        onClick={(e) => {
          onOpen(!open)
          // Opened from the keyboard: the keyboard goes in with it.
          if (!open && e.detail === 0)
            requestAnimationFrame(() =>
              panel.current?.querySelector<HTMLElement>('.chat-setting-choice.on')?.focus()
            )
        }}
      >
        <svg
          className="chat-settings-icon"
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M1 3.5h5M9.5 3.5H11M1 8.5h1.5M6 8.5h5" />
          <circle cx="7.75" cy="3.5" r="1.6" />
          <circle cx="4.25" cy="8.5" r="1.6" />
        </svg>
        <span className="easy-control-key">Settings</span>
        <span className="chat-settings-names" ref={names}>
          {notable.slice(0, fit).map((n) => (
            <span key={n.id} className="chat-settings-name" data-setting={n.id}>
              {n.text}
            </span>
          ))}
          {left > 0 && <span className="chat-settings-name more">+{left}</span>}
        </span>
        <svg className="easy-control-caret" width="8" height="8" viewBox="0 0 10 10">
          <path
            d="M2 3.5L5 6.5L8 3.5"
            stroke="currentColor"
            strokeWidth="1.4"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {/* The names at their full width, never seen: what the row's room is measured against. */}
      <span className="chat-settings-ruler" ref={ruler} aria-hidden="true">
        {notable.map((n) => (
          <span key={n.id} className="chat-settings-name">
            {n.text}
          </span>
        ))}
        <span className="chat-settings-name more">+{notable.length}</span>
      </span>
      {open && (
        <div
          ref={panel}
          className="easy-control-menu chat-settings-panel"
          role="dialog"
          aria-label="Settings"
          data-testid="chat-settings-panel"
        >
          {confined ? (
            <div className="chat-setting" data-testid="setting-mode" data-value="confined">
              <div className="chat-setting-head">
                <span className="chat-setting-name">Only this app</span>
              </div>
              <div className="chat-setting-hints">
                <span className="on">
                  Somebody else made this app, so its agent is always Claude and works only on this app’s own files
                </span>
              </div>
            </div>
          ) : (
            <SettingRow
              id="mode"
              name="Mode"
              value={mode}
              choices={modeChoices}
              onPick={(m) => {
                // The restart closes every menu; this one stays, as it does for the others.
                onPickMode(m)
                onOpen(true)
              }}
              agentOff
            />
          )}
          <SettingRow
            id="until-done"
            name="Until done"
            note={<RunLine state={untilDone} />}
            value={untilDone.on}
            onPick={onUntilDone}
            choices={[
              {
                value: false,
                label: 'Off',
                hint: 'The agent stops when its turn ends, and you send it on'
              },
              {
                value: true,
                label: 'On',
                hint: untilDoneHint(!!conductor.routing),
                more: untilDoneDetails({
                  main: !!conductor.routing,
                  costKnown,
                  mode: confined ? 'acceptEdits' : mode
                })
              }
            ]}
          >
            {untilDone.note && (
              <div className="chat-setting-status" data-testid="until-done-note" role="status">
                {untilDone.note}
              </div>
            )}
          </SettingRow>
          {conductor.routing && (
            <SettingRow
              id="routing"
              name="Routing"
              value={conductor.routing}
              onPick={conductor.pickRouting}
              choices={[
                {
                  value: 'confirm',
                  label: 'Confirm',
                  hint: 'Starts clear tasks at once; when unsure asks you which agent'
                },
                {
                  value: 'auto',
                  label: 'Auto',
                  hint: 'Starts clear tasks at once; when unsure picks one and tells you'
                }
              ]}
            />
          )}
          {conductor.selfAnswer !== null && (
            <SettingRow
              id="answers"
              name="Answers"
              value={conductor.selfAnswer}
              onPick={conductor.pickSelfAnswer}
              choices={[
                { value: false, label: 'Off', hint: 'Every question an agent asks comes to you' },
                {
                  value: true,
                  label: 'Obvious',
                  hint: 'The Conductor answers obvious, low-risk ones and tells you',
                  more: 'Never releases, merges, deleting, mail, tickets, payments or permissions'
                }
              ]}
            />
          )}
          {!confined && browser.options.length > 0 && (
            <SettingRow
              id="browser"
              name="Browser"
              value={browser.current}
              onPick={browser.pick}
              choices={browser.options.map((o) => ({
                value: o.id,
                label: o.name,
                icon: o.icon,
                hint:
                  o.id === 'builtin'
                    ? 'The agent uses the browser built in beside the chat'
                    : `The agent uses your ${o.name} app, with its own sign-ins`
              }))}
            >
              {browser.error && <div className="chat-setting-error">{browser.error}</div>}
              {browser.current !== 'builtin' && (
                <div className="chat-setting-links">
                  <button
                    type="button"
                    title={`Opens ${ownName ?? 'it'} without the agent`}
                    onClick={() => {
                      onOpen(false)
                      void window.cove.browsersSignIn(
                        browser.current as Exclude<BrowserChoice, 'builtin'>
                      )
                    }}
                  >
                    Sign in yourself…
                  </button>
                  <button
                    type="button"
                    title={`Copy logins from your everyday ${ownName ?? 'browser'}`}
                    onClick={() => {
                      onOpen(false)
                      setSignIns(true)
                    }}
                  >
                    Bring sign-ins over…
                  </button>
                </div>
              )}
            </SettingRow>
          )}
        </div>
      )}
      {signIns && browser.current !== 'builtin' && (
        <SignInsDialog
          browser={browser.current}
          name={ownName ?? 'your browser'}
          onClose={() => setSignIns(false)}
        />
      )}
    </div>
  )
}
