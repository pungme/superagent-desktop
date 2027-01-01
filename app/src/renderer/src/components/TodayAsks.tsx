import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { GuardrailAsk } from '../../../preload'
import { describeApproval } from '../../../shared/approval-words'
import { answerPlace, type AskChat, type AskPointerRow } from '../../../shared/today-asks'
import { usePressPause } from '../lib/press-pause'
import { useStore } from '../state'
import { AgentIcon } from './AgentIcon'
import { Answers } from './Answers'
import { CommandPreview, GuardNote } from './ApprovalAsk'
import { Chevron } from './DecisionCard'
import './approval-ask.css'

/**
 * The requests under Today's "Needs you" (rules: shared/today-asks.ts). A Conductor's and its agents' are
 * answered in that Conductor's one card: here a row that leads there. Any other chat's are answered here, with
 * the reason, the command and the pause of the card (lib/press-pause.ts).
 */

/** A chat that is no agent, in the place of an agent's topic icon, with where it stands. */
export function ChatMark({ dot }: { dot: 'needs-you' | 'ready' | 'working' }): React.JSX.Element {
  return (
    <span className="tr-icon">
      <AgentIcon topic="chat" size={20} named={false} />
      <i className={`tr-dot ${dot}`} aria-hidden="true" />
    </span>
  )
}

const NeedsYou = (): React.JSX.Element => (
  <span className="cd-pill needs-you">
    <i />
    Needs you
  </span>
)

/** What it asks. A tool to allow is worded by that tool; a hand-off and a browser move say it themselves. */
function wordsOf(a: Pick<GuardrailAsk, 'kind' | 'toolName' | 'preview'>): { line: string; risk?: string; whole?: boolean; full: string; command: boolean } {
  const text = a.preview.trim()
  if (a.kind === 'handoff' || a.kind === 'browser' || a.kind === 'login') {
    const line = text.split('\n')[0].slice(0, 200)
    return { line, full: text === line ? '' : text, command: false }
  }
  const w = describeApproval(a.preview, a.toolName)
  return {
    line: w.line,
    risk: w.risk,
    whole: w.whole,
    full: w.command?.trim() || (text === a.toolName ? '' : text),
    command: true
  }
}

/** The one line a row says about it. */
export const askLine = (a: Pick<GuardrailAsk, 'kind' | 'toolName' | 'preview'>): string => wordsOf(a).line

export function Decide(): React.JSX.Element {
  return (
    <span className="today-pill tr-go">
      Decide <Chevron to="right" />
    </span>
  )
}

/** "· 2 requests", when more than the one in the line waits. */
export const moreWaits = (n: number): string => (n > 1 ? ` · ${n} requests` : '')

export function AskPointer({
  p,
  project,
  onDecide
}: {
  p: AskPointerRow
  project: React.ReactNode
  onDecide: () => void
}): React.JSX.Element {
  return (
    <button className="tr tr-btn tr-need" onClick={onDecide} data-testid="today-pointer">
      <div className="tr-top">
        <ChatMark dot="needs-you" />
        <span className="tr-title">{p.main ? 'The Conductor' : p.title || 'An agent'}</span>
        <NeedsYou />
      </div>
      <div className="tr-foot">
        <p className="tr-line">
          {project} · {wordsOf(p.ask as GuardrailAsk).line}
          {moreWaits(p.count)}
        </p>
        <Decide />
      </div>
    </button>
  )
}

export function TodayAsks({
  asks,
  chats,
  project,
  onOpen
}: {
  asks: GuardrailAsk[]
  /** By the request's session: null for no such chat, undefined until main has said. */
  chats: Record<string, AskChat | null | undefined>
  project: (workspaceId: string) => React.ReactNode
  onOpen: (a: GuardrailAsk) => void
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  // Where each row stands: whatever moves an Allow under the pointer (a row that goes, a command that opens,
  // something new above) starts the pause again.
  const [place, setPlace] = useState('')
  const measure = useRef(() => {
    const el = box.current
    if (!el) return
    // On the window, less what the person scrolled: what stands above the scrolling part counts too.
    const scrolled = el.closest('.today-scroll')?.scrollTop ?? 0
    setPlace(
      [el, ...el.children]
        .map((x) => x.getBoundingClientRect())
        .map((r) => `${Math.round(r.top + scrolled)}+${Math.round(r.height)}`)
        .join(' ')
    )
  })
  useLayoutEffect(() => measure.current())
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined' || !box.current) return
    // At once, before what moved is painted: no frame in which it stands there and takes a press.
    const ro = new ResizeObserver(() => flushSync(() => measure.current()))
    ro.observe(box.current)
    // The page's head taking more room leaves less for the scrolling part.
    const scroll = box.current.closest('.today-scroll')
    if (scroll) ro.observe(scroll)
    return () => ro.disconnect()
  }, [])
  const pause = usePressPause(
    asks.length ? `${asks.map((a) => `${a.requestId}:${answerPlace(a, chats[a.sessionId])}`).join(' ')}|${place}` : null
  )
  return (
    <div ref={box} className={`today-asks${pause.waiting ? ' wait' : ''}`}>
      {asks.map((a) => (
        <Ask
          key={a.requestId}
          a={a}
          chat={chats[a.sessionId]}
          project={project(a.workspaceId)}
          guard={pause.handlers}
          onOpen={() => onOpen(a)}
        />
      ))}
    </div>
  )
}

function Ask({
  a,
  chat,
  project,
  guard,
  onOpen
}: {
  a: GuardrailAsk
  chat: AskChat | null | undefined
  project: React.ReactNode
  /** The pause: on everything that answers. */
  guard: ReturnType<typeof usePressPause>['handlers']
  onOpen: () => void
}): React.JSX.Element {
  const resolve = useStore((s) => s.resolveGuardrailAsk)
  const held = a.kind === 'guardrail'
  const here = answerPlace(a, chat) === 'here'
  const words = useMemo(() => wordsOf(a), [a])
  // Superagent's own app asks (Inbox, before a mail goes): all of it is in sight, and nothing folds it away.
  const own = a.card?.once
  const [open, setOpen] = useState(held)
  return (
    <div className="tr tr-plain tr-need tr-ask" data-testid="today-ask" data-agent-off="" data-agent-pending="">
      <div className="tr-top">
        <ChatMark dot="needs-you" />
        <span className="tr-title">{chat?.title || 'New chat'}</span>
        <NeedsYou />
      </div>
      <p className="tr-line tr-projline">{project}</p>
      <p className={`tr-line${words.whole ? ' whole' : ''}`}>
        {own ? `${own} ${words.line.replace(/^Wants/, 'wants')}` : words.line}
        {words.risk && (
          <span className="apx-careful" title={`Careful: ${words.risk}`}>
            careful · {words.risk}
          </span>
        )}
      </p>
      {here && held && <GuardNote why={a.why} />}
      {here && own && <p className="tr-line whole">{a.card!.note}</p>}
      {here && own ? (
        <CommandPreview command={a.preview} open />
      ) : (
        here && open && words.full && <CommandPreview command={words.full} open={held} />
      )}
      <div className="tr-acts">
        {/* About a key or a login: only its own card in the chat takes the answer. */}
        <button className={`today-pill${here ? '' : ' strong'}`} onClick={onOpen}>
          Open
        </button>
        {here && !own && words.full && (
          <button
            className="today-pill today-quiet"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            data-testid="today-show-command"
          >
            {open ? 'Hide' : 'Show'} {words.command ? 'command' : 'all'}
          </button>
        )}
        {here && (
          <span className="tr-answer" {...guard}>
            <Answers
              apart={false}
              no={
                <button className="today-pill" onClick={() => resolve(a.requestId, false, false)}>
                  Deny
                </button>
              }
              yes={
                <button className="today-pill strong" onClick={() => resolve(a.requestId, true, false)}>
                  Allow
                </button>
              }
            />
          </span>
        )}
      </div>
    </div>
  )
}
