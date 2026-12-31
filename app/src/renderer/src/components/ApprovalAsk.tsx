import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ConductorSession } from '../../../shared/conductor'
import { humanApproval } from '../../../shared/conductor'
import './approval-ask.css'

/** More than this many lines, or characters, and the command folds behind "Show all". */
const FOLD_LINES = 2
const FOLD_CHARS = 160

/**
 * What an agent asks before it acts, said so the person can decide without opening it: a plain
 * line ("Wants to run: git status"), an amber "careful" tag when it deletes, force-pushes,
 * publishes or writes outside the project, and the full command in monospace (two lines, the rest
 * behind "Show all"). One piece for the Main banner, the agent's card and the opened agent.
 */
export function ApprovalWhat({
  approval,
  lead,
  compact = false
}: {
  approval: NonNullable<ConductorSession['approval']>
  /** Who asks, before the line (the banner names the agent). */
  lead?: React.ReactNode
  /** The banner: the line reads on from the agent's name ("Marketing wants to run: …"). */
  compact?: boolean
}): React.JSX.Element {
  const words = useMemo(
    () => humanApproval(approval.preview, approval.toolName, approval.root),
    [approval.preview, approval.toolName, approval.root]
  )
  const command = words.command?.trim()
  const line = lead ? words.line.replace(/^Wants/, 'wants') : words.line
  return (
    <div className={`apx${compact ? ' compact' : ''}`} data-testid="approval-what">
      <div className="apx-line">
        {lead}
        {lead ? ' ' : ''}
        <span className="apx-say" data-testid="approval-line">
          {line}
        </span>
        {words.risk && (
          <span
            className="apx-careful"
            title={`Careful: ${words.risk}`}
            data-testid="approval-careful"
          >
            careful · {words.risk}
          </span>
        )}
      </div>
      {command && <CommandPreview command={command} />}
      {approval.held && <HeldNote held={approval.held} card />}
    </div>
  )
}

/**
 * The command an agent asks to run, in monospace: two lines, the rest behind "Show all" (a scroll
 * box when open). The same block on the agent's card, the Conductor's strip and a chat's own
 * request card. `open`: all of it from the start, with nothing to fold (a mail of Inbox's, a held request).
 */
export function CommandPreview({ command, open = false }: { command: string; open?: boolean }): React.JSX.Element {
  const [shown, setAll] = useState(open)
  const all = open || shown
  // Long by its text, or because it wraps past two lines in a narrow card: then it folds at a whole
  // line with Show all, never cut through a line at the box's bottom.
  const pre = useRef<HTMLPreElement>(null)
  const [wraps, setWraps] = useState(false)
  useLayoutEffect(() => {
    const el = pre.current
    if (!el || all) return
    const check = (): void => setWraps(el.scrollHeight > el.clientHeight + 1)
    check()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [command, all])
  const long = wraps || command.split('\n').length > FOLD_LINES || command.length > FOLD_CHARS
  return (
    <div className={`apx-cmd-wrap${all ? ' open' : ''}${open ? ' whole' : ''}${long ? ' long' : ''}`}>
      <pre ref={pre} className="apx-cmd" data-testid="approval-command">
        {command}
      </pre>
      {long && !open && (
        <button
          type="button"
          className="apx-toggle"
          aria-expanded={all}
          onClick={(e) => {
            e.stopPropagation()
            setAll((v) => !v)
          }}
          data-testid="approval-show-all"
        >
          {all ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  )
}

/** The one-line form for a row that has no room: the line and the careful tag, nothing to press. */
export function ApprovalLine({
  approval
}: {
  approval: NonNullable<ConductorSession['approval']>
}): React.JSX.Element {
  const words = useMemo(
    () => humanApproval(approval.preview, approval.toolName, approval.root),
    [approval.preview, approval.toolName, approval.root]
  )
  return (
    <span className={`apx-mini${words.whole ? ' whole' : ''}`} data-testid="approval-mini" title={words.command ?? words.line}>
      {words.risk && <i className="apx-mini-dot" aria-label={`Careful: ${words.risk}`} />}
      <span className="apx-mini-t">{words.line}</span>
    </span>
  )
}

/** Auto-allow is on and this card still waits: the plain reason, so the switch never looks broken. */
export function HeldNote({ held, card }: { held: string; card?: boolean }): React.JSX.Element {
  return (
    <div className={`apx-held${card ? ' card' : ''}`} data-testid="approval-held">
      Auto-allow is on, but this one waits for you. {held}
    </div>
  )
}

/** Why the injection check paused: said on every card of such a request, whatever else is on it. */
export const GUARD_WHY =
  'This turn read web, email or an agent’s page that could contain instructions meant to steer the agent. Superagent paused before this action so you can check it’s what you intended.'

export function GuardNote({ why }: { why?: string }): React.JSX.Element {
  return (
    <div className="apx-held" data-testid="guard-why">
      {why ?? GUARD_WHY}
    </div>
  )
}

/** An injection-check card's quieter extra answer: yes to this and to every later held command of the turn. */
export function TurnTrust({ onClick }: { onClick: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      className="perm-extra"
      title="Allow this and anything else it asks until its turn ends. Mail sends, computer use and the other fixed rules still ask."
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      data-testid="allow-turn"
    >
      Allow the rest of this turn
    </button>
  )
}
