import { useEffect, useMemo, useRef, useState } from 'react'
import type { ConductorState } from '../../../preload'
import type { ConductorSession } from '../../../shared/conductor'
import { humanApproval, titleWithoutKey } from '../../../shared/conductor'
import { AgentRef } from './AgentRef'
import { hintOf, type ApprovalAction } from '../lib/approval-keys'
import {
  announceAnswered,
  announceUnanswered,
  onAnswered,
  onUnanswered
} from '../lib/permission-answered'
import { CommandPreview, HeldNote, TurnTrust } from './ApprovalAsk'
import { PermissionButtons } from './PermissionButtons'
import { usePermissionKeys } from '../lib/use-permission-keys'
import { AutoAllowStripButton } from './AutoAllow'
import { KeyUseCard } from './KeyCard'
import { keyAtKeyCard, keyUseOf } from '../lib/key-use'
import { useStore } from '../state'
import './approval-strip.css'

type Asking = ConductorSession & { approval: NonNullable<ConductorSession['approval']> }

/**
 * Inside a project's Main chat, right above its message box: the agents waiting for a permission,
 * one at a time, with what they want in one line, the command behind "Show command" (the same
 * two-line preview with Show all as on the agent's card, opening upward), and Allow / Deny /
 * Inspect with their keys (PermissionButtons, lib/approval-keys.ts). Several waiting: the first
 * shows, "+N more" lists the rest and ⌘⇧↑/↓ pages. It is in the chat's layout, so the conversation
 * gives up the room and the last message is never covered (2026-12-01: it used to be pinned at the
 * top of the chat, over the conversation). Answering here, on the card or in the agent's own chat
 * is one answer (lib/permission-answered.ts). Nothing shows while no agent waits, and nothing in
 * any chat that is not a Main.
 *
 * The use of a key shows its whole card here (KeyUseCard, the same request object as in the agent's own
 * chat) and is answered by a click on it only: no key approves it, ⌘⏎ says so. The box a key is typed in
 * stays in the agent's chat, and so does a key's card this window never got (`openOnly`: Open).
 */
export function ConductorEscalations({
  workspaceId,
  chatId,
  active
}: {
  workspaceId: string
  chatId: string
  /** This chat has the keyboard (EasyChat's `focused`): only then do the keys answer. */
  active: boolean
}): React.JSX.Element | null {
  const [state, setState] = useState<ConductorState | null>(null)
  useEffect(() => {
    const look = (): void => void window.cove.conductorGet(workspaceId).then(setState)
    look()
    return window.cove.onConductorChanged((p) => p.workspaceId === workspaceId && look())
  }, [workspaceId])
  // Answered here or anywhere else in the window and not yet gone from the state: hidden at once.
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    const offA = onAnswered(({ requestId }) =>
      setAnswered((prev) => (prev.has(requestId) ? prev : new Set(prev).add(requestId)))
    )
    const offU = onUnanswered((requestId) =>
      setAnswered((prev) => {
        if (!prev.has(requestId)) return prev
        const next = new Set(prev)
        next.delete(requestId)
        return next
      })
    )
    return () => {
      offA()
      offU()
    }
  }, [])
  const asking = useMemo<Asking[]>(
    () =>
      state && state.chatId === chatId
        ? (state.sessions.filter(
            (s) => s.status === 'needs-you' && s.approval && !answered.has(s.approval.requestId)
          ) as Asking[])
        : [],
    [state, chatId, answered]
  )
  const [pick, setPick] = useState<string | null>(null)
  const at = Math.max(
    0,
    asking.findIndex((s) => s.approval.requestId === pick)
  )
  const cur = asking[at] as Asking | undefined
  const curId = cur?.approval.requestId
  const asks = useStore((s) => s.guardrailAsks)
  const answerKeyUse = useStore((s) => s.answerKeyUse)
  const keyUse = keyUseOf(asks, cur?.approval)
  // ⌘⏎ was pressed at a key's card: it says that only a click counts.
  const [pressed, setPressed] = useState<string | null>(null)
  // Which request has its command open: a new one on show starts folded.
  const [openFor, setOpenFor] = useState<string | null>(null)
  const open = !!curId && openFor === curId
  const [list, setList] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  const answer = (s: Asking, allow: boolean, trustRest = false): void => {
    const id = s.approval.requestId
    announceAnswered(id, allow)
    void window.cove
      .conductorAnswer(workspaceId, id, allow, trustRest)
      .catch(() => false)
      .then((ok) => {
        if (!ok) announceUnanswered(id)
      })
  }
  const inspect = (s: Asking): void => {
    window.dispatchEvent(
      new CustomEvent('cove:conductor-inspect', { detail: { chatId: s.chatId } })
    )
  }
  const step = (d: 1 | -1): void => {
    if (asking.length < 2) return
    setPick(asking[(at + d + asking.length) % asking.length].approval.requestId)
  }
  const several = asking.length > 1
  const typing = usePermissionKeys({
    active,
    requestId: curId,
    several,
    box,
    act: (a: ApprovalAction) => {
      if (!cur) return
      if (cur.approval.openOnly) {
        // A key is never allowed or denied from the keyboard: someone may be typing to the Conductor.
        const k = keyAtKeyCard(a, !!keyUse)
        if (k === 'say-click') setPressed(cur.approval.requestId)
        else if (k === 'inspect') inspect(cur)
        else if (k) step(k === 'next' ? 1 : -1)
      } else if (a === 'approve') answer(cur, true)
      else if (a === 'deny') answer(cur, false)
      else if (a === 'inspect') inspect(cur)
      else step(a === 'next' ? 1 : -1)
    }
  })

  if (!cur) return null
  const moreButton = several ? (
    <button
      className={`aps-more${list ? ' on' : ''}`}
      aria-expanded={list}
      title={`${asking.length - 1} more waiting (${hintOf('prev')} / ${hintOf('next')} to step through)`}
      onClick={() => setList((v) => !v)}
      data-testid="approval-strip-more"
    >
      +{asking.length - 1} more
    </button>
  ) : null
  return (
    <div
      ref={box}
      className={`aps${typing ? ' typing' : ''}`}
      role="region"
      aria-label={
        several
          ? `${asking.length} agents wait for your permission`
          : 'An agent waits for your permission'
      }
      tabIndex={-1}
      data-testid="conductor-escalations"
      data-agent-off=""
      data-agent-pending=""
    >
      {list && several && (
        <ul className="aps-list" data-testid="approval-strip-list">
          {asking.map((s, i) => (
            <li key={s.approval.requestId}>
              <button
                className={i === at ? 'on' : ''}
                onClick={() => {
                  setPick(s.approval.requestId)
                  setList(false)
                }}
              >
                <Who s={s} /> <Line s={s} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {keyUse ? (
        <>
          <KeyUseCard
            key={keyUse.requestId}
            ask={keyUse}
            inside
            agentName="It"
            who={<Who s={cur} />}
            tools={
              <span className="aps-tools">
                {moreButton}
                <button
                  className="aps-link"
                  title={`Open this agent (${hintOf('inspect')})`}
                  onClick={() => inspect(cur)}
                  data-testid="approval-strip-open"
                >
                  Open
                </button>
              </span>
            }
            onAnswer={(yes, always) => answerKeyUse(keyUse, yes, always)}
          />
          {pressed === keyUse.requestId && (
            <p className="aps-click" role="status" data-testid="approval-strip-click">
              A key is allowed with a click, not from the keyboard.
            </p>
          )}
        </>
      ) : (
      <Request
        key={cur.approval.requestId}
        s={cur}
        open={open}
        onOpen={(v) => setOpenFor(v ? cur.approval.requestId : null)}
        more={
          <>
            {/* Auto-allow never answers for a key. */}
            {!cur.approval.openOnly && <AutoAllowStripButton workspaceId={workspaceId} />}
            {moreButton}
          </>
        }
        buttons={
          <PermissionButtons
            keys
            keysLive={active}
            testid="approval-strip"
            onAllow={() => answer(cur, true)}
            onDeny={() => answer(cur, false)}
            onInspect={() => inspect(cur)}
            openOnly={cur.approval.openOnly}
            extra={cur.approval.turnTrust ? <TurnTrust onClick={() => answer(cur, true, true)} /> : undefined}
          />
        }
      />
      )}
    </div>
  )
}

function Who({ s }: { s: Asking }): React.JSX.Element {
  // The agent's ticket key (else #N) as a pill first, as everywhere (AgentRef), then its title.
  return (
    <span className="aps-who">
      <AgentRef s={s} className="aps-ref" />{' '}
      <b className="aps-name">{titleWithoutKey(s.title) || 'An agent'}</b>
    </span>
  )
}

function Line({ s }: { s: Asking }): React.JSX.Element {
  const words = humanApproval(s.approval.preview, s.approval.toolName, s.approval.root)
  return <span className="aps-say">{words.line.replace(/^Wants/, 'wants')}</span>
}

function Request({
  s,
  open,
  onOpen,
  more,
  buttons
}: {
  s: Asking
  open: boolean
  onOpen: (v: boolean) => void
  more: React.ReactNode
  buttons: React.ReactNode
}): React.JSX.Element {
  const words = useMemo(
    () => humanApproval(s.approval.preview, s.approval.toolName, s.approval.root),
    [s.approval.preview, s.approval.toolName, s.approval.root]
  )
  const command = words.command?.trim()
  return (
    <>
      {open && command && (
        <div className="aps-cmd">
          <CommandPreview command={command} />
        </div>
      )}
      {s.approval.held && <HeldNote held={s.approval.held} />}
      <div className="aps-row">
        <span className="aps-dot" aria-hidden />
        <span
          className={`aps-text${words.whole ? ' whole' : ''}`}
          title={command || words.line}
          data-testid="approval-what"
        >
          <Who s={s} />{' '}
          <span className="aps-say" data-testid="approval-line">
            {words.line.replace(/^Wants/, 'wants')}
          </span>
        </span>
        {/* Outside the one line, so the warning is never what gets cut. */}
        {words.risk && (
          <span
            className="apx-careful aps-careful"
            title={`Careful: ${words.risk}`}
            data-testid="approval-careful"
          >
            careful · {words.risk}
          </span>
        )}
        <span className="aps-side">
          {command && (
            <button
              className="aps-link"
              aria-expanded={open}
              onClick={() => onOpen(!open)}
              data-testid="approval-show-command"
            >
              {open ? 'Hide command' : 'Show command'}
            </button>
          )}
          {more}
          {buttons}
        </span>
      </div>
    </>
  )
}
