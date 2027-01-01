import { useEffect, useMemo, useRef, useState } from 'react'
import type { GuardrailAsk } from '../../../preload'
import { agentRef, agentTopic, humanApproval, titleWithoutKey, type ConductorSession } from '../../../shared/conductor'
import { isKeyTool, kindWord, kindsLine, openIds, type Decision, type Settled } from '../../../shared/decisions'
import { plainOf } from '../../../shared/ask-plain'
import type { ApprovalAction } from '../lib/approval-keys'
import { hintOf } from '../lib/approval-keys'
import { requestKey } from '../lib/card-answer'
import { backTo, decisions, settled, useDecisions, watchDecisions } from '../lib/decisions-store'
import { keyAtKeyCard } from '../lib/key-use'
import { announceAnswered, announceQuestionSent, announceUnanswered } from '../lib/permission-answered'
import { pauseFor, usePressPause } from '../lib/press-pause'
import { usePermissionKeys } from '../lib/use-permission-keys'
import { useStore } from '../state'
import { AgentIcon } from './AgentIcon'
import { AgentRef } from './AgentRef'
import { CommandPreview, GuardNote, HeldNote, TurnTrust } from './ApprovalAsk'
import { AskImages, AskOptionImage } from './AskImages'
import { isTall, type AskImage } from '../../../shared/agent-images'
import { AutoAllowStripButton } from './AutoAllow'
import { LinkText, LinkedChoices, type OptionMedia } from './Choices'
import { BrowserAsk, HandoffAsk, LoginAsk } from './GuardAsks'
import { KeyCard, KeyUseCard } from './KeyCard'
import { PermissionButtons } from './PermissionButtons'
import { PlainQuestion } from './PlainQuestion'
import './decision-card.css'

/**
 * Everything the person has to decide in this Conductor, in one place: right above its message box, one
 * decision at a time (2026-12-30, "its always feel double that we ask 2 places"; design in
 * .superagent/decisions-one-by-one). Several open: one line, "3 need your decision", and One by one. One open:
 * its card at once. Keys, sign-ins and permissions come first, then questions, then merges, releases and
 * deletions (shared/decisions.ts). The agents' chats and list cards only point here (DecisionPointer).
 *
 * Going on, back, Later, folding: none of it answers anything. The use of a key is the same card as ever
 * (KeyUseCard), answered by a click on it; every card that takes the place of another takes no answer for a
 * moment (lib/press-pause.ts).
 */
export function DecisionCard({
  workspaceId,
  chatId,
  active,
  visible,
  onAnswerOwn,
  onImage
}: {
  workspaceId: string
  chatId: string
  /** On screen: the Conductor's chat stays mounted behind another one. */
  visible: boolean
  /** This chat has the keyboard (EasyChat's `focused`): only then do the keys answer. */
  active: boolean
  /** The answer to the Conductor's own question, sent as the person's message. */
  onAnswerOwn: (text: string, question?: string) => void
  onImage: (src: string) => void
}): React.JSX.Element | null {
  useEffect(() => watchDecisions(workspaceId), [workspaceId])
  const { feed, walk, flash, back, list, failed } = useDecisions(workspaceId)
  const mine = feed?.chatId === chatId
  const cur = walk.mode === 'card' && walk.cur ? walk.items[walk.cur] : undefined
  const done = cur ? walk.done[cur.id] : undefined

  // The request itself, as this window got it; kept while its answer still shows.
  const asks = useStore((s) => s.guardrailAsks)
  const kept = useRef(new Map<string, GuardrailAsk>())
  const reqId = cur?.approval?.requestId
  const found = reqId ? asks.find((a) => a.requestId === reqId) : undefined
  if (found) kept.current.set(found.requestId, found)
  const ask = found ?? (reqId ? kept.current.get(reqId) : undefined)

  // A window loaded anew has no card of what was asked before: main gives it, whole.
  const refresh = useStore((s) => s.refreshGuardrailAsks)
  const resolve = useStore((s) => s.resolveGuardrailAsk)
  const missing = reqId && !ask && !done ? reqId : null
  useEffect(() => {
    if (missing) refresh()
  }, [missing, refresh])

  const pause = usePressPause(cur && !done && visible ? pauseFor(cur.id, flash, !missing) : null)
  const box = useRef<HTMLDivElement>(null)
  const [pressed, setPressed] = useState<string | null>(null)
  /** Whose command was opened or closed by hand; one the injection check held is open from the start. */
  const [openFor, setOpenFor] = useState<{ id: string; open: boolean } | null>(null)

  useEffect(() => {
    if (!walk.fresh) return
    const t = setTimeout(() => decisions.seenNew(workspaceId), 5000)
    return () => clearTimeout(t)
  }, [walk.fresh, workspaceId])
  // A pointer sent the person here: it lights up once.
  useEffect(() => {
    if (!flash || !mine) return
    const el = box.current
    if (!el) return
    el.classList.remove('flash')
    void el.offsetWidth
    el.classList.add('flash')
    el.focus({ preventScroll: true })
    const t = setTimeout(() => el.classList.remove('flash'), 1900)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flash])

  const inspect = (d: Decision): void => {
    if (d.main) return
    // Open beside: no way back needed.
    decisions.goneBack(workspaceId)
    window.dispatchEvent(new CustomEvent('cove:conductor-inspect', { detail: { chatId: d.chatId } }))
  }
  const plain =
    !!cur?.approval &&
    !cur.approval.openOnly &&
    !isKeyTool(cur.approval.toolName) &&
    !(ask && ask.kind && ask.kind !== 'permission' && ask.kind !== 'guardrail')
  const answer = (d: Decision, allow: boolean, trustRest = false): void => {
    const id = d.approval!.requestId
    // The Conductor's own: the way its chat always answered.
    if (d.main) return resolve(id, allow, trustRest)
    announceAnswered(id, allow, trustRest ? 'turn' : undefined)
    void window.cove
      .conductorAnswer(workspaceId, id, allow, trustRest)
      .catch(() => false)
      .then((ok) => {
        if (!ok) announceUnanswered(id)
      })
  }
  const typing = usePermissionKeys({
    active: active && mine,
    requestId: done ? null : reqId,
    several: walk.round.length > 1,
    box,
    act: (a: ApprovalAction) => {
      if (!cur) return
      if (a === 'inspect') return inspect(cur)
      if (a === 'next') return decisions.step(workspaceId)
      if (a === 'prev') return decisions.previous(workspaceId)
      if (!plain) {
        // A key, a login, the person's browser: never from the keyboard, someone may be typing on.
        if (keyAtKeyCard(a, true) === 'say-click') setPressed(cur.id)
        return
      }
      if (pause.ready()) answer(cur, a === 'approve')
    }
  })

  if (!mine) return null
  const open = openIds(walk)
  const backBar = back && (
    <div className="dec-back">
      <button onClick={() => backTo(workspaceId)} data-testid="decision-back">
        <Chevron to="left" /> Back to {back.label}
      </button>
    </div>
  )
  if (walk.mode === 'bar') {
    if (!open.length) return backBar || null
    const kept = open.every((id) => walk.later.includes(id))
    return (
      <>
        {backBar}
        <div
          ref={box}
          className={`dec folded${kept ? ' calm' : ''}`}
          role="region"
          aria-label="Decisions for you"
          tabIndex={-1}
          data-testid="conductor-escalations"
        >
          <div className="dec-bar">
            {!kept && <span className="dec-dot" aria-hidden />}
            <span className="dec-bar-w">
              <b>
                {kept
                  ? `${open.length} kept for later`
                  : open.length === 1
                    ? '1 needs your decision'
                    : `${open.length} need your decision`}
              </b>{' '}
              <span>{kindsLine(open.map((id) => walk.items[id]))}</span>
            </span>
            <button className="dec-go" onClick={() => decisions.start(workspaceId)} data-testid="decision-start">
              {open.length === 1 ? 'Decide' : 'One by one'}
            </button>
          </div>
        </div>
      </>
    )
  }
  if (walk.mode === 'end') {
    const n = Object.values(walk.done).filter((d) => d.by !== 'gone').length
    return (
      <>
        {backBar}
        <div ref={box} className="dec calm" role="status" tabIndex={-1} data-testid="conductor-escalations">
          <div className="dec-end" data-testid="decision-end">
            <div className="dec-end-h">
              {n > 0 && (Object.values(walk.done).some((d) => d.by !== 'gone' && !d.none) ? <Check /> : <Dash />)}
              <b>{n > 0 ? 'That’s all.' : 'Nothing answered.'}</b>
              <span>
                {n === 1 ? 'Your answer is above.' : n > 1 ? `Your ${n} answers are above.` : ''}
                {open.length ? ` ${open.length} kept for later.` : ''}
              </span>
              <button className="dec-q" onClick={() => decisions.fold(workspaceId)} data-testid="decision-close">
                Close
              </button>
            </div>
            {open.map((id) => (
              <div className="dec-end-row" key={id}>
                <Who d={walk.items[id]} />
                <span className="dec-soft">still waits</span>
                <button className="dec-q" onClick={() => decisions.show(workspaceId, id)}>
                  Decide now
                </button>
              </div>
            ))}
          </div>
        </div>
      </>
    )
  }
  if (!cur) return null
  const at = walk.round.indexOf(cur.id)
  const total = walk.round.length
  const several = total > 1
  const more = several && walk.round.some((id) => id !== cur.id && !walk.done[id] && !walk.later.includes(id))
  const sent = done && <Answered s={done} more={more} onNext={() => decisions.next(workspaceId)} />
  const tools = cur.main ? undefined : (
    <button
      className="dec-q dec-open"
      title={`Open this agent (${hintOf('inspect')})`}
      onClick={() => inspect(cur)}
      data-testid="approval-strip-open"
    >
      Open
    </button>
  )
  return (
    <>
      {backBar}
      <div
        ref={box}
        className={`dec${typing ? ' typing' : ''}${pause.waiting && !done ? ' wait' : ''}${done && done.by !== 'here' ? ' calm' : ''}`}
        role="region"
        aria-label={several ? `Decision ${at + 1} of ${total}` : 'Needs your decision'}
        tabIndex={-1}
        data-testid="conductor-escalations"
        data-decision={cur.kind}
        data-agent-off=""
        data-agent-pending=""
      >
        {pause.waiting && !done && <span key={pause.round} className="dec-run" aria-hidden />}
        <div className="dec-top">
          {several ? (
            <button
              className="dec-n"
              aria-expanded={!!list}
              title={`Show all (${hintOf('prev')} back, ${hintOf('next')} on)`}
              onClick={() => decisions.list(workspaceId, !list)}
              data-testid="approval-strip-more"
            >
              Decision {at + 1} of {total} <Chevron to="down" />
            </button>
          ) : (
            <span className="dec-n">Needs your decision</span>
          )}
          {several && (
            <span className="dec-segs" aria-hidden>
              {walk.round.map((id) => (
                <i
                  key={id}
                  className={id === cur.id ? 'c' : walk.done[id] ? (walk.done[id].none ? 'n' : 'd') : walk.later.includes(id) ? 'l' : ''}
                />
              ))}
            </span>
          )}
          {walk.fresh > 0 && (
            <span className="dec-new" role="status" data-testid="decision-new">
              {walk.fresh} new
            </span>
          )}
          <span className="dec-sp" />
          {several && at > 0 && (
            <button className="dec-q" onClick={() => decisions.previous(workspaceId)} data-testid="decision-previous">
              <Chevron to="left" /> Previous
            </button>
          )}
          {!done && (
            <button
              className="dec-q"
              title="Go on. Nothing is answered, the agent keeps waiting."
              onClick={() => decisions.later(workspaceId, cur.id)}
              data-testid="decision-later"
            >
              Later
            </button>
          )}
          <button
            className="dec-q"
            aria-label="Fold to one line"
            title="Fold to one line. Nothing is answered."
            onClick={() => decisions.fold(workspaceId)}
            data-testid="decision-fold"
          >
            <Chevron to="down" />
          </button>
        </div>
        {list && several && (
          <ul className="dec-list" data-testid="approval-strip-list">
            {walk.round.map((id) => {
              const d = walk.items[id]
              const s = walk.done[id]
              return (
                <li key={id}>
                  <button className={id === cur.id ? 'on' : ''} onClick={() => decisions.show(workspaceId, id)}>
                    {s ? s.none ? <Dash /> : <Check /> : <AgentIcon topic={d.main ? 'chat' : agentTopic(asSession(d))} size={16} />}
                    <Who d={d} bare />
                    <span className="dec-k">{s ? s.text : walk.later.includes(id) ? 'Later' : kindWord(d)}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        <div className="dec-pane" key={cur.id} {...pause.handlers}>
          <Body
            d={cur}
            ask={ask}
            done={done}
            failed={failed?.[cur.id] || undefined}
            sent={sent}
            tools={tools}
            workspaceId={workspaceId}
            active={active}
            open={openFor?.id === cur.id ? openFor.open : undefined}
            onOpenCommand={(open) => setOpenFor({ id: cur.id, open })}
            onAnswer={(yes, turn) => answer(cur, yes, turn)}
            onInspect={() => inspect(cur)}
            onAnswerOwn={onAnswerOwn}
            onImage={onImage}
          />
          {pressed === cur.id && !done && (
            <p className="dec-click" role="status" data-testid="approval-strip-click">
              This one is answered with a click, not from the keyboard.
            </p>
          )}
        </div>
      </div>
    </>
  )
}

/** The question's pictures: each with its option where every option has one, the others above the question. */
function pictures(all: AskImage[], onOpen: (src: string) => void): { media?: React.ReactNode; optionMedia?: OptionMedia } {
  const above = all.filter((im) => im.option === undefined)
  const own = all.filter((im) => im.option !== undefined)
  return {
    media: above.length ? <AskImages images={above} hold onOpen={onOpen} /> : undefined,
    optionMedia: own.length
      ? {
          tall: own.some(isTall),
          of: (i) => {
            const im = own.find((x) => x.option === i)
            return im && <AskOptionImage key={im.src} im={im} onOpen={onOpen} />
          }
        }
      : undefined
  }
}

function Body({
  d,
  ask,
  done,
  failed,
  sent,
  tools,
  workspaceId,
  active,
  open,
  onOpenCommand,
  onAnswer,
  onInspect,
  onAnswerOwn,
  onImage
}: {
  d: Decision
  ask?: GuardrailAsk
  done?: Settled
  /** Why the last answer to it did not go. */
  failed?: string
  sent?: React.ReactNode
  tools?: React.ReactNode
  workspaceId: string
  active: boolean
  /** Undefined: nobody touched it. */
  open?: boolean
  onOpenCommand: (v: boolean) => void
  onAnswer: (yes: boolean, turn?: boolean) => void
  onInspect: () => void
  onAnswerOwn: (text: string, question?: string) => void
  onImage: (src: string) => void
}): React.JSX.Element {
  const answerKeyUse = useStore((s) => s.answerKeyUse)
  const known = useStore((s) => s.guardrailAsksKnown)
  const resolve = useStore((s) => s.resolveGuardrailAsk)
  const who = <Who d={d} />
  // As they were when the question came on screen: a file changed or gone since gives no tile another height.
  const [first] = useState(d.askImages)
  const srcs = (l?: AskImage[]): string => (l ?? []).map((im) => im.src).join('\n')
  const shown = (srcs(first) === srcs(d.askImages) ? first : d.askImages) ?? []
  // What lets something out or takes something away is read as it was written, without a press.
  const [original, setOriginal] = useState(d.kind === 'go')
  if (d.ask && !d.approval) {
    const spec = d.ask
    const plain = plainOf(spec)
    const head = plain && (
      <PlainQuestion
        plain={plain}
        question={spec.question!}
        by={d.main ? 'the Conductor' : 'the agent'}
        open={original}
        onOpen={setOriginal}
      />
    )
    return (
      <div data-testid="conductor-card-ask" data-agent-off="" data-agent-pending="">
        <div className="dec-who">
          <AgentIcon topic={d.main ? 'chat' : agentTopic(asSession(d))} size={20} />
          <span className="dec-x">
            {who} <span className="dec-soft">asks</span>
          </span>
          {tools}
        </div>
        <div className="dec-ask">
          {done ? (
            // Over, whoever ended it: the question, and nothing left to press.
            head ||
            (spec.question && (
              <p className="dec-was">
                <LinkText text={spec.question} />
              </p>
            ))
          ) : (
            <LinkedChoices
              key={d.id}
              req={{ chatId: d.chatId, at: d.askAt ?? null, spec, open: true }}
              via={d.main ? 'chat' : 'card'}
              deliver={!d.main}
              other
              onAnswer={d.main ? onAnswerOwn : undefined}
              onSent={(text) => {
                settled(workspaceId, d.id, { text, by: 'here' })
                if (!d.main) announceQuestionSent({ chatId: d.chatId, key: requestKey({ ask: spec })!, text })
              }}
              onFailed={(why) => decisions.failed(workspaceId, d.id, why)}
              head={head}
              {...pictures(shown, onImage)}
            />
          )}
          {!done && failed && (
            <span className="cr-failed" role="alert" data-testid="choices-send-failed">
              Not sent: {failed}
            </span>
          )}
        </div>
        {!done && spec.next && (
          <p className="dec-next" data-testid="conductor-ask-next">
            <LinkText text={spec.next} />
          </p>
        )}
        {sent}
      </div>
    )
  }
  const a = d.approval!
  // The Conductor's own chat is this one: what is done by hand is done here.
  if (d.main && ask?.kind === 'key')
    return done ? <>{sent}</> : <KeyCard key={ask.requestId} ask={ask} agentName="The Conductor" more={0} inside />
  if (d.main && ask?.kind === 'handoff')
    return <HandoffAsk ask={ask} inside agentName="" answered={sent} onAnswer={(yes) => resolve(ask.requestId, yes, false)} />
  if (ask?.kind === 'login' && ask.card)
    return (
      <KeyUseCard
        key={ask.requestId}
        ask={ask}
        inside
        agentName="It"
        who={who}
        tools={tools}
        answered={sent}
        onAnswer={(yes, how) => answerKeyUse(ask, yes, how)}
      />
    )
  if (ask?.kind === 'login' || ask?.kind === 'browser') {
    const Ask = ask.kind === 'login' ? LoginAsk : BrowserAsk
    return (
      <Ask
        ask={ask}
        inside
        agentName="It"
        who={who}
        tools={tools}
        answered={sent}
        onAnswer={(yes, always) => resolve(ask.requestId, yes, always)}
      />
    )
  }
  // Something to type or to do in the agent's own chat or browser: this card only leads there.
  const there = !d.main && (/__ask_for_key$/.test(a.toolName ?? '') || ask?.kind === 'handoff')
  return (
    <Request
      d={d}
      guard={!!a.guard || ask?.kind === 'guardrail'}
      open={open}
      onOpen={onOpenCommand}
      // Its one button is Open already.
      tools={there && !sent ? undefined : tools}
      buttons={
        sent ??
        (there || a.openOnly || isKeyTool(a.toolName) ? (
          <span className="dec-acts">
            {!there && known && (
              // Main has no card of it for this window: without the whole of it there is no yes.
              <>
                <span className="dec-soft">This window does not have the whole request. Deny it, and it can ask again.</span>
                <span className="dec-sp" />
                <button className="easy-guard-deny" onClick={() => resolve(a.requestId, false, false)}>
                  Deny
                </button>
              </>
            )}
            {there && <PermissionButtons testid="approval-strip" openOnly onAllow={onInspect} onDeny={onInspect} onInspect={onInspect} />}
          </span>
        ) : (
          <span className="dec-acts">
            <PermissionButtons
              keys
              keysLive={active}
              testid="approval-strip"
              onAllow={() => onAnswer(true)}
              onDeny={() => onAnswer(false)}
              extra={a.turnTrust ? <TurnTrust onClick={() => onAnswer(true, true)} /> : undefined}
            />
            <span className="dec-sp" />
            {!d.main && <AutoAllowStripButton workspaceId={workspaceId} />}
          </span>
        ))
      }
    />
  )
}

const asSession = (d: Decision): ConductorSession => ({ summary: '', status: 'needs-you', ...d }) as ConductorSession

/** The agent's id as a pill, then its title; for the Conductor's own question, its name. */
function Who({ d, bare = false }: { d: Decision; bare?: boolean }): React.JSX.Element {
  if (d.main) return <b className="dec-name">The Conductor</b>
  return (
    <span className="dec-w">
      <AgentRef s={asSession(d)} className="aps-ref" />{' '}
      <b className={`dec-name${bare ? ' bare' : ''}`}>{titleWithoutKey(d.title) || 'An agent'}</b>
    </span>
  )
}

/** "#208 Shorter checkout", for the way back. */
export function agentLabel(s: Pick<ConductorSession, 'title' | 'ticket' | 'key'>): string {
  return [agentRef(s as ConductorSession), titleWithoutKey(s.title)].filter(Boolean).join(' ')
}

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

function Answered({ s, more, onNext }: { s: Settled; more: boolean; onNext: () => void }): React.JSX.Element {
  const by = s.by === 'phone' ? 'On your phone, ' : s.by === 'here' ? 'You, ' : ''
  return (
    <div className="dec-sent" role="status" data-testid="decision-answered">
      {s.by !== 'gone' && (s.none ? <Dash /> : <Check />)}
      <b>{s.text}</b>
      <span className="dec-soft">
        {by}
        {clock(s.at)}
      </span>
      <span className="dec-sp" />
      {/* Never slid away under the pointer when it was answered elsewhere. */}
      {s.by !== 'here' && s.by !== 'auto' && (
        <button className="easy-guard-deny" onClick={onNext} data-testid="decision-next">
          {more ? 'Next' : 'Close'}
        </button>
      )}
    </div>
  )
}

/** What a command prompt asks, in one line, and the command itself. */
export function Request({
  d,
  guard,
  open = guard,
  onOpen,
  tools,
  buttons
}: {
  d: Decision
  /** The injection check held it: the card says why, always. */
  guard: boolean
  /** Until the person opens or closes it: open when it was held, so what to check is in sight. */
  open?: boolean
  onOpen: (v: boolean) => void
  tools?: React.ReactNode
  buttons: React.ReactNode
}): React.JSX.Element {
  const a = d.approval!
  const words = useMemo(
    () => humanApproval(a.preview, a.toolName, a.root),
    [a.preview, a.toolName, a.root]
  )
  const command = words.command?.trim()
  return (
    <>
      <div className="dec-who">
        <AgentIcon topic={d.main ? 'chat' : agentTopic(asSession(d))} size={20} />
        <span className={`dec-x${words.whole ? ' whole' : ''}`} title={command || words.line} data-testid="approval-what">
          <Who d={d} />{' '}
          <span className="dec-say" data-testid="approval-line">
            {words.line.replace(/^Wants/, 'wants')}
          </span>
          {words.risk && (
            <span className="apx-careful" title={`Careful: ${words.risk}`} data-testid="approval-careful">
              careful · {words.risk}
            </span>
          )}
          {command && (
            <button
              className="dec-q"
              aria-expanded={open}
              onClick={() => onOpen(!open)}
              data-testid="approval-show-command"
            >
              {open ? 'Hide command' : 'Show command'}
            </button>
          )}
        </span>
        {tools}
      </div>
      {open && command && (
        <div className="dec-cmd">
          {/* Held so the person can check it: nothing of it is folded away. */}
          <CommandPreview command={command} open={guard} />
        </div>
      )}
      {guard && <GuardNote why={d.approval?.why} />}
      {a.held && <HeldNote held={a.held} />}
      {buttons}
    </>
  )
}

export function Chevron({ to }: { to: 'left' | 'right' | 'down' }): React.JSX.Element {
  const d = { left: 'M10 3.5L5.5 8l4.5 4.5', right: 'M6 3.5L10.5 8 6 12.5', down: 'M4 6l4 4 4-4' }[to]
  return (
    <svg className="dec-chev" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d={d} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** In the tick's place, for an answer that allowed nothing. */
function Dash(): React.JSX.Element {
  return (
    <svg className="dec-check none" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden data-testid="decision-none">
      <path d="M4 8h8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

export function Check(): React.JSX.Element {
  return (
    <svg className="dec-check" width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M3.5 8.5 6.5 11.5 12.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
