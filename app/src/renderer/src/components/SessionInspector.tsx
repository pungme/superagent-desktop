import { useEffect, useMemo, useRef, useState } from 'react'
import type { ConductorSession } from '../../../shared/conductor'
import { markdownImages } from '../../../shared/chat-images'
import { Markdown } from './Markdown'
import { AgentFleetStrip, AgentHeaderCard, FleetAsk } from './AgentFleet'
import { fleetOrder, useCue } from '../lib/agent-fleet'
import { Choices, ChoicesAnswered, ChoicesStale } from './Choices'
import { splitAssistant } from './assistantSegments'
import { AgentAccountPill } from './AgentAccountPill'

type Msg = {
  role: 'user' | 'agent' | 'tool'
  text: string
  failed?: boolean
  name?: string
  detail?: string
  result?: string
  step?: 'tool' | 'diff' | 'file' | 'thinking'
}

/** One tool step: a single readable line (name + short preview) that opens to the full text in a
 *  monospace block with its own max height and scroll. */
export function InspectorStep({ m }: { m: Msg }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const full = [m.detail, m.result].filter(Boolean).join('\n\n')
  const expandable = full.length > 0 && full !== m.text
  const name = m.name ?? m.text.split(' ')[0]
  const preview = m.name && m.text.startsWith(m.name) ? m.text.slice(m.name.length).trim() : m.text
  return (
    <div
      className={`cd-insp-tool${m.failed ? ' failed' : ''}${open ? ' open' : ''}`}
      data-testid="cd-insp-step"
    >
      <button
        type="button"
        className="cd-insp-tool-line"
        aria-expanded={expandable ? open : undefined}
        disabled={!expandable}
        onClick={() => setOpen((o) => !o)}
        title={m.text}
      >
        <span className="cd-insp-tool-name">{name}</span>
        <span className="cd-insp-tool-prev">{preview}</span>
      </button>
      {open && <pre className="cd-insp-tool-full">{full}</pre>}
    </div>
  )
}

/**
 * One session, inside the Conductor view (the mockup's third column): its latest messages and a
 * box to write to it directly, without leaving Main. "Open chat" goes to the whole conversation.
 */
export function SessionInspector({
  workspaceId,
  session,
  sessions,
  mini = false,
  onSwitch,
  onBack,
  onOpenChat,
  onImage
}: {
  workspaceId: string
  session: ConductorSession
  /** Every agent of the Conductor, for the fleet strip. */
  sessions: ConductorSession[]
  /** The window is narrow (To-dos or Files are open): the strip is dots. */
  mini?: boolean
  /** Another agent was picked from the strip, the keys or the needs-you chip. */
  onSwitch: (chatId: string) => void
  onBack: () => void
  onOpenChat: () => void
  /** A picture in a message was clicked: the panel's lightbox shows it, among `all` the
   *  conversation's pictures (in order) so ← / → can step through them. */
  onImage?: (src: string, origin: string | undefined, all: string[]) => void
}): React.JSX.Element {
  const [msgs, setMsgs] = useState<Msg[] | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(mini)
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setNarrow(mini || e.contentRect.width < 340))
    ro.observe(el)
    return () => ro.disconnect()
  }, [mini])
  // Every picture of the conversation shown here, in order, for the lightbox.
  const pictures = useMemo(
    () =>
      (msgs ?? []).flatMap((m) =>
        m.role === 'tool' ? [] : markdownImages(m.text).map((i) => i.src)
      ),
    [msgs]
  )
  const showImage = useMemo(
    () => (onImage ? (src: string, origin?: string) => onImage(src, origin, pictures) : undefined),
    [onImage, pictures]
  )
  const cue = useCue(workspaceId, session.chatId)
  const order = fleetOrder(sessions)
  const index = order.findIndex((x) => x.chatId === session.chatId)

  useEffect(() => {
    let alive = true
    let last = ''
    const load = (): void => {
      if (document.hidden) return
      void window.cove.conductorMessages(session.chatId).then((m) => {
        const json = JSON.stringify(m)
        if (!alive || json === last) return
        last = json
        setMsgs(m)
      })
    }
    load()
    const t = window.setInterval(load, 2500)
    return () => {
      alive = false
      window.clearInterval(t)
    }
  }, [session.chatId])
  // Keep the newest message in view as they arrive.
  useEffect(() => {
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [msgs?.length])

  const deliver = async (text: string): Promise<boolean> => {
    setError(null)
    const r = await window.cove.conductorSend(session.chatId, text)
    if (r.ok) setMsgs((m) => [...(m ?? []), { role: 'user', text }])
    else setError(r.error ?? 'Not sent')
    return r.ok
  }
  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true)
    if (await deliver(text)) setDraft('')
    setSending(false)
  }
  // A question stays open only while nothing but the agent's own steps followed it.
  const lastTalk = msgs ? msgs.map((m) => m.role).lastIndexOf('agent') : -1
  const answerOf = (i: number): string | null => {
    for (let j = i + 1; msgs && j < msgs.length; j++)
      if (msgs[j].role === 'user') return msgs[j].text
    return null
  }

  return (
    <div
      className={`cd-insp${narrow ? ' oa-narrow' : ''}`}
      data-testid="conductor-inspector"
      data-chat={session.chatId}
      ref={rootRef}
    >
      <div className="oa-top">
        <AgentHeaderCard
          session={session}
          index={index}
          total={order.length}
          cueN={cue.n}
          lit={cue.lit}
          head={
            <div className="cd-insp-head">
              <button
                className="cd-insp-back"
                onClick={onBack}
                title="Back to the agents"
                aria-label="Back to the agents"
                data-testid="conductor-inspector-back"
              >
                ‹<span className="oa-long"> Agents</span>
              </button>
              <AgentFleetStrip
                sessions={sessions}
                openId={session.chatId}
                narrow={narrow}
                onSwitch={onSwitch}
              />
              <button
                className="oa-full"
                onClick={onOpenChat}
                title="Open as full chat"
                aria-label="Open as full chat"
                data-testid="conductor-inspector-full"
              >
                <svg
                  viewBox="0 0 16 16"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />
                </svg>
              </button>
            </div>
          }
        />
      </div>
      {session.account && (
        <div className="cd-insp-account" data-testid="conductor-inspector-account">
          <span>Runs on</span>
          <AgentAccountPill
            chatId={session.chatId}
            name={session.account}
            limitedUntil={session.accountLimitedUntil}
          />
        </div>
      )}
      <FleetAsk sessions={sessions} openId={session.chatId} onSwitch={onSwitch} />
      <div className="cd-insp-body" ref={bodyRef}>
        {msgs === null ? (
          <p className="cd-hint">Loading…</p>
        ) : msgs.length === 0 ? (
          <p className="cd-hint">Nothing in this conversation yet.</p>
        ) : (
          msgs.map((m, i) =>
            m.role === 'tool' ? (
              <InspectorStep key={i} m={m} />
            ) : (
              <div key={i} className={`cd-insp-msg ${m.role}`}>
                <span className="cd-insp-who">
                  {m.role === 'user' ? 'You / Conductor' : 'Agent'}
                </span>
                <div className="cd-insp-bubble">
                  {m.role === 'agent' ? (
                    splitAssistant(m.text).map((seg, si) =>
                      'md' in seg ? (
                        <Markdown key={si} text={seg.md} onImage={showImage} />
                      ) : answerOf(i) !== null ? (
                        <ChoicesAnswered key={si} text={answerOf(i)!} />
                      ) : i === lastTalk && session.status !== 'closed' ? (
                        <Choices key={si} spec={seg.ask} other onAnswer={(a) => void deliver(a)} />
                      ) : (
                        <ChoicesStale key={si} spec={seg.ask} />
                      )
                    )
                  ) : (
                    <Markdown text={m.text} onImage={showImage} />
                  )}
                </div>
              </div>
            )
          )
        )}
      </div>
      <form
        className="cd-insp-send"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Message this agent directly…"
          data-testid="conductor-inspector-input"
        />
        <button type="submit" disabled={!draft.trim() || sending}>
          {sending ? 'Sending…' : 'Send'}
        </button>
      </form>
      {error && <p className="cd-insp-error">{error}</p>}
    </div>
  )
}
