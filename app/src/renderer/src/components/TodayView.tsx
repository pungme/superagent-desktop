import { visiblePoll } from '../lib/sight'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import type { BoardCard, CalendarEvent, Chat, ChatRef, Contact, Workspace } from '../../../preload'
import { useStore } from '../state'
import { liveAgents, splitAsks } from '../../../shared/today-asks'
import { groupFollowUps, pickTodos, projectSpaces } from '../../../shared/today'
import { agentTopic, stateLabel, stateTone, titleWithoutKey } from '../../../shared/conductor'
import {
  attentionLine,
  buildToday,
  perProject,
  standingLine,
  todayHeadline,
  type TodayAgent,
  type TodayConductor
} from '../../../shared/today-agents'
import { AgentIcon } from './AgentIcon'
import { AgentRef } from './AgentRef'
import { ProgressPill } from './AgentProgress'
import { ReviewChip } from './ReviewChip'
import { ProjectTile } from './ProjectIcon'
import { AskPointer, ChatMark, Decide, TodayAsks, askLine, moreWaits } from './TodayAsks'
import { useProjectIcon, type ProjectIconState } from '../hooks/useProjectIcon'
import { savedFavicon } from '../lib/favicon'
import { revealWorkspace } from '../lib/reveal-workspace'
import { endedAsks } from '../lib/ended-asks'
import { openConductor } from '../lib/open-conductor'
import { decide, useDecisionStore, watchDecisions } from '../lib/decisions-store'
import './agent-state.css'
import './agent-stopped.css'
import './agent-state-menu.css'
import './agent-cards.css'
import './agent-progress.css'
import './today.css'

/**
 * Today: the day on one screen, in the Conductor's model.
 *
 * The main column answers three questions from every project's Conductor, with the agents list's
 * own states, pills and ids (shared/today-agents.ts does the grouping): what needs me (Needs you,
 * then Ready to check), what is moving (Working, Later, Waiting), what landed today (Done today).
 * A strip of the Conductors opens Main; every agent row opens that agent, one that waits for an answer the Conductor's one card. Beside it the calendar
 * and every project's open to-dos (a to-do can be handed to an agent: main/today.ts). The box at
 * the bottom asks the assistant that is not tied to a project, in a new chat under Chats.
 */

/** How many rows Moving and Landed show before "Show all". */
const FEW = 6

const pad = (n: number): string => String(n).padStart(2, '0')
const ymd = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const minutes = (iso: string): number =>
  iso.length < 16 ? 0 : Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16))
const hhmm = (m: number): string => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`

function useNow(everyMs = 30_000): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), everyMs)
    return () => clearInterval(t)
  }, [everyMs])
  return now
}

/** The home of the chats that belong to no project. */
const LOOSE = '__desktop_chat__'
const refsByKey = (refs: ChatRef[]): Record<string, ChatRef> =>
  Object.fromEntries(refs.map((r) => [r.key, r]))

export function TodayView({ visible }: { visible: boolean }): React.JSX.Element {
  const now = useNow()
  const today = ymd(now)
  const tree = useStore((s) => s.tree)
  const busy = useStore((s) => s.busy)
  const unread = useStore((s) => s.unread)
  const asks = useStore((s) => s.guardrailAsks)
  const setActive = useStore((s) => s.setActive)
  const selectChat = useStore((s) => s.selectChat)
  const setOverlay = useStore((s) => s.setOverlay)

  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [cards, setCards] = useState<BoardCard[]>([])
  const [chats, setChats] = useState<Chat[]>([])
  /** Every project's Conductor with its agents, as the agents list reads them. */
  const [conductors, setConductors] = useState<TodayConductor[]>([])
  /** A row was pressed whose request was over: said for a moment. */
  const [answered, setAnswered] = useState(false)
  useEffect(() => {
    if (!answered) return
    const t = setTimeout(() => setAnswered(false), 4000)
    return () => clearTimeout(t)
  }, [answered])
  const [allMoving, setAllMoving] = useState(false)
  const [allLanded, setAllLanded] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [newTodo, setNewTodo] = useState('')
  const [handing, setHanding] = useState<string | null>(null)
  /** The to-do list is a few by default (in progress, then newest); this shows every one. */
  const [allTodos, setAllTodos] = useState(false)
  /** Where the last request from the box went: its chat, for a way to look. */
  const [sentTo, setSentTo] = useState<{ workspaceId: string; chatId: string } | null>(null)

  const parked = useStore((s) => s.parked)
  /** Every project by id. Today lists all of them, also those of the other workspaces (Spaces). */
  const byId = useMemo(
    () => new Map([...tree.flatMap((g) => g.workspaces), ...parked].map((w) => [w.id, w] as const)),
    [tree, parked]
  )
  const projects = useMemo(
    () => tree.flatMap((g) => g.workspaces).filter((w) => w.kind === 'app'),
    [tree]
  )
  const [spaces, setSpaces] = useState<{ id: string; name: string }[]>([])
  /** The workspace's name, for a project whose name another workspace's project also has. */
  const spaceOf = useMemo(() => projectSpaces([...byId.values()], spaces), [byId, spaces])
  /** The chats of to-dos and of permission asks, wherever they live. */
  const [cardRefs, setCardRefs] = useState<Record<string, ChatRef>>({})
  /** By the request's session: null when main knows no such chat; missing until it has answered. */
  const [askRefs, setAskRefs] = useState<Record<string, ChatRef | null>>({})
  const askKeys = asks.map((a) => a.sessionId).join('\n')
  useEffect(() => {
    if (!visible || !askKeys) return
    const keys = askKeys.split('\n')
    void window.cove
      .todayChatRefs(keys)
      .then((r) => setAskRefs({ ...Object.fromEntries(keys.map((k) => [k, null])), ...refsByKey(r) }))
      .catch(() => undefined)
  }, [visible, askKeys])
  /** Contacts in any project whose follow-up has come (ContactsPanel). */
  const [followUps, setFollowUps] = useState<Contact[]>([])
  const [todoProject, setTodoProject] = useState('')
  const project = todoProject || projects[0]?.id || ''

  const load = useCallback(async (): Promise<void> => {
    const [ev, [cs, refs], all, sp] = await Promise.all([
      window.cove.calendarList(
        today,
        ymd(new Date(new Date(`${today}T12:00`).getTime() + 86_400_000))
      ),
      // A to-do's chat is read with the cards, never after them: a to-do that has its chat must
      // not offer "Hand to agent".
      window.cove.todayCards().then(async (list) => {
        const keys = list.flatMap((c) => (c.chatId ? [c.chatId] : []))
        return [list, await window.cove.todayChatRefs(keys)] as const
      }),
      window.cove.chatListAll(),
      window.cove.spacesList()
    ])
    setEvents(ev)
    setCardRefs(refsByKey(refs))
    setCards(cs)
    setSpaces(sp.spaces)
    // Archived chats stay out of the day (lib/archived.ts).
    setChats(all.filter((c) => c.archivedAt == null))
    setFollowUps(await window.cove.contactsDue(today))
  }, [today])

  const loadAgents = useCallback(async (): Promise<void> => {
    const overview = await window.cove.conductorOverview()
    const states = await Promise.all(
      overview.map(async (o) => {
        const st = await window.cove.conductorGet(o.workspaceId)
        return st
          ? ({
              workspaceId: o.workspaceId,
              name: o.name,
              mainChatId: st.chatId,
              sessions: st.sessions
            } satisfies TodayConductor)
          : null
      })
    )
    setConductors(states.filter((c): c is TodayConductor => !!c))
  }, [])

  useEffect(() => {
    if (!visible) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const soon = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => void loadAgents(), 500)
    }
    const first = setTimeout(() => void loadAgents(), 0)
    const poll = visiblePoll(() => void loadAgents(), 15_000)
    const off = window.cove.onConductorChanged?.(soon)
    return () => {
      clearTimeout(first)
      clearTimeout(timer)
      poll()
      off?.()
    }
  }, [visible, loadAgents])

  useEffect(() => {
    if (!visible) return
    // Off the effect's own turn: the first read lands like every later one.
    const first = setTimeout(() => void load(), 0)
    const t = visiblePoll(() => void load(), 5000)
    const onBoard = (): void => void load()
    const off = window.cove.onBoardChanged?.(onBoard)
    const offContacts = window.cove.onContactsChanged?.(onBoard)
    return () => {
      clearTimeout(first)
      t()
      off?.()
      offContacts?.()
    }
  }, [visible, load])

  /** Put the project's (or the loose chat's) workspace on screen first, when it is another one. */
  const reveal = async (workspaceId: string, spaceId?: string): Promise<boolean> => {
    if (workspaceId !== LOOSE) {
      await revealWorkspace(workspaceId)
      return false
    }
    const st = useStore.getState()
    if (!spaceId || !st.space || spaceId === st.space) return false
    await st.switchSpace(spaceId).catch(() => undefined)
    await useStore.getState().refresh()
    return true
  }
  const open = async (
    workspaceId: string,
    chatId: string,
    spaceId?: string,
    archived = false
  ): Promise<void> => {
    // An archived chat opens as it is; an archived project has no chats to show, so it comes back first.
    // Main knows which it is (`parked` holds archived projects too) and leaves one that is not archived alone.
    if (archived && workspaceId !== LOOSE && (await window.cove.projectArchive(workspaceId, false)).ok)
      await useStore.getState().refresh()
    const switchedChats = (await reveal(workspaceId, spaceId)) || (archived && workspaceId === LOOSE)
    // Its list may not have been read yet, and an archived one is on none that was.
    if (archived) await useStore.getState().loadChats(workspaceId)
    setOverlay(null)
    setActive(workspaceId)
    selectChat(workspaceId, chatId)
    if (switchedChats) window.dispatchEvent(new CustomEvent('cove:open-chats'))
  }

  // --- calendar --------------------------------------------------------------
  const nowMin = now.getHours() * 60 + now.getMinutes()
  const allDay = events.filter((e) => e.allDay)
  const timed = events
    .filter((e) => !e.allDay && e.start.slice(0, 10) === today)
    .sort((a, b) => minutes(a.start) - minutes(b.start))
  const nowIndex = timed.findIndex((e) => minutes(e.start) > nowMin)

  // --- agents ----------------------------------------------------------------
  const read = useMemo(() => buildToday(conductors, now.getTime()), [conductors, now])
  /** What is over goes at once: the agents are read again a moment later. */
  const agents = useMemo(
    () => ({
      ...read,
      needsYou: liveAgents(read.needsYou, asks, askRefs, (id) => endedAsks.has(id), askLine)
    }),
    [read, asks, askRefs]
  )
  /** Chats outside every Conductor (a Main and its agents are shown as agents, not as chats). */
  const plain = useMemo(() => {
    const own = new Set<string>()
    for (const c of conductors) {
      own.add(c.mainChatId)
      for (const s of c.sessions) own.add(s.chatId)
    }
    return chats.filter((c) => !own.has(c.id))
  }, [conductors, chats])
  const plainWorking = plain.filter((c) => busy[c.id]?.generating)
  const plainFinished = plain
    .filter((c) => unread[c.id] && !busy[c.id]?.generating)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 4)
  /** A Conductor's and its agents' requests are answered in its one card; the rest here. */
  const { rows: plainAsks, pointers, countOf } = useMemo(
    () => splitAsks(asks, askRefs, new Set(agents.needsYou.map((a) => a.s.chatId))),
    [asks, askRefs, agents.needsYou]
  )
  // The cards the rows lead to, kept ready.
  const cardsOf = [...new Set([...pointers, ...agents.needsYou].map((x) => x.workspaceId))].sort().join('\n')
  useEffect(() => {
    if (!cardsOf) return
    const stops = cardsOf.split('\n').map(watchDecisions)
    return () => stops.forEach((f) => f())
  }, [cardsOf])
  const toCard = (workspaceId: string, chatId: string, requestId?: string): void => {
    const feed = useDecisionStore.getState().of[workspaceId]?.feed
    const over = !!requestId && endedAsks.has(requestId)
    const elsewhere = !over && !!feed && !feed.open.some((s) => s.chatId === chatId)
    // Not in that Conductor's list (`elsewhere`): its own chat shows it, so it can always be answered.
    // Answered while the pointer was on its way, and nothing else of that chat waits: stay here and say so.
    if (!decide(workspaceId, chatId, undefined, false, requestId)) return setAnswered(true)
    if (elsewhere) return void open(workspaceId, chatId)
    setOverlay(null)
    void openConductor(workspaceId)
  }
  const openAgent = (a: TodayAgent): void => {
    setOverlay(null)
    void openConductor(a.workspaceId, a.s.chatId)
  }
  const openMain = (workspaceId: string): void => {
    setOverlay(null)
    void openConductor(workspaceId)
  }
  const strip = useMemo(() => {
    // With the Conductor's own request, as the rows below have it.
    const need = perProject([...agents.needsYou, ...pointers])
    const ready = perProject(agents.ready)
    const moving = perProject(agents.moving)
    // Only the Conductors with something to say; a quiet project is in the sidebar.
    return conductors
      .map((c) => ({
        c,
        need: need.get(c.workspaceId) ?? 0,
        ready: ready.get(c.workspaceId) ?? 0,
        moving: moving.get(c.workspaceId) ?? 0
      }))
      .filter((x) => x.need + x.ready + x.moving > 0)
  }, [conductors, agents, pointers])

  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (!text || sending) return
    setSending(true)
    setError(null)
    const r = await window.cove.todayAsk(text)
    setSending(false)
    if (!r.ok) return setError(r.error)
    // Stay here: the assistant finds the right conversation and hands it the work
    // (asking to allow each hand-over, in Agents). Opening its chat is one click.
    setDraft('')
    setSentTo({ workspaceId: r.workspaceId, chatId: r.chatId })
  }

  const todos = useMemo(() => pickTodos(cards, allTodos), [cards, allTodos])

  const hand = async (c: BoardCard): Promise<void> => {
    setHanding(c.id)
    setError(null)
    const r = await window.cove.todayHand(c.id)
    setHanding(null)
    if (!r.ok) setError(r.error)
    void load()
  }

  const addTodo = async (): Promise<void> => {
    const title = newTodo.trim()
    if (!title || !project) return
    await window.cove.boardAdd(project, title)
    setNewTodo('')
    void load()
  }

  const dateLine = now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })
  const needCount = agents.needsYou.length + pointers.length + plainAsks.length
  const headline = todayHeadline(agents, needCount)
  const movingShown = allMoving ? agents.moving : agents.moving.slice(0, FEW)
  const landedShown = allLanded ? agents.landed : agents.landed.slice(0, FEW)
  const quiet = needCount === 0 && agents.ready.length === 0

  return (
    <div className="today">
      <header className="today-head">
        <h1>Today</h1>
        <span className="today-sub">
          {dateLine}
          {headline ? ` · ${headline}` : ''}
          {` · ${timed.length + allDay.length} ${timed.length + allDay.length === 1 ? 'event' : 'events'} · ${cards.length} to-do${cards.length === 1 ? '' : 's'}`}
        </span>
      </header>

      <div className="today-scroll">
        <div className="today-cols">
          <div className="today-main">
            {strip.length > 0 && (
              <nav
                className="today-conductors"
                aria-label="Conductors"
                data-testid="today-conductors"
              >
                {strip.map(({ c, need, ready, moving }) => (
                  <TodayConductorChip
                    key={c.workspaceId}
                    c={c}
                    need={need}
                    ready={ready}
                    moving={moving}
                    ws={byId.get(c.workspaceId)}
                    space={spaceOf.get(c.workspaceId)}
                    onOpen={() => openMain(c.workspaceId)}
                  />
                ))}
              </nav>
            )}

            <section className="today-sec" aria-label="Needs you" data-testid="today-needs-you">
              <h2 className={needCount ? 'need' : ''}>
                Needs you {needCount > 0 && <b>{needCount}</b>}
                {answered && (
                  <span className="today-answered" role="status">
                    That one is already answered.
                  </span>
                )}
              </h2>
              <TodayAsks
                asks={plainAsks}
                chats={askRefs}
                project={(id) => <ProjectName id={id} ws={byId.get(id)} space={spaceOf.get(id)} />}
                onOpen={(a) => {
                  const ref = askRefs[a.sessionId]
                  void open(a.workspaceId, ref?.id ?? a.sessionId, ref?.spaceId, ref?.archived)
                }}
              />
              {pointers.map((p) => (
                <AskPointer
                  key={p.chatId}
                  p={p}
                  project={
                    <ProjectName
                      id={p.workspaceId}
                      ws={byId.get(p.workspaceId)}
                      space={spaceOf.get(p.workspaceId)}
                    />
                  }
                  onDecide={() => toCard(p.workspaceId, p.chatId, p.ask.requestId)}
                />
              ))}
              {agents.needsYou.map((a) => (
                <TodayRow
                  key={a.s.chatId}
                  ws={byId.get(a.workspaceId)}
                  space={spaceOf.get(a.workspaceId)}
                  a={a}
                  line={attentionLine(a.s) + moreWaits(countOf.get(a.s.chatId) ?? 0)}
                  decide={!!(a.s.approval || a.s.ask)}
                  onOpen={() =>
                    a.s.approval || a.s.ask
                      ? toCard(a.workspaceId, a.s.chatId, a.s.approval?.requestId)
                      : openAgent(a)
                  }
                />
              ))}
              {needCount === 0 && (
                <p className="today-empty today-calm">
                  {conductors.length === 0 && agents.moving.length === 0
                    ? 'Nothing needs you.'
                    : 'Nothing needs you right now.'}
                </p>
              )}
            </section>

            {(agents.ready.length > 0 || plainFinished.length > 0) && (
              <section className="today-sec" aria-label="Ready to check" data-testid="today-ready">
                <h2>
                  Ready to check <b>{agents.ready.length + plainFinished.length}</b>
                </h2>
                {agents.ready.map((a) => (
                  <TodayRow
                    key={a.s.chatId}
                    ws={byId.get(a.workspaceId)}
                    space={spaceOf.get(a.workspaceId)}
                    a={a}
                    line={standingLine(a.s)}
                    onOpen={() => openAgent(a)}
                  />
                ))}
                {plainFinished.map((c) => (
                  <button
                    key={c.id}
                    className="tr tr-btn tr-plain"
                    onClick={() => void open(c.workspaceId, c.id)}
                  >
                    <div className="tr-top">
                      <ChatMark dot="ready" />
                      <span className="tr-title">{c.title || 'New chat'}</span>
                      <span className="cd-pill ready">
                        <i />
                        Finished
                      </span>
                    </div>
                    <p className="tr-line">
                      <ProjectName
                        id={c.workspaceId}
                        ws={byId.get(c.workspaceId)}
                        space={spaceOf.get(c.workspaceId)}
                      />
                      {' · finished while you were away'}
                    </p>
                  </button>
                ))}
              </section>
            )}

            <section className="today-sec" aria-label="Moving" data-testid="today-moving">
              <h2>
                Moving{' '}
                {agents.moving.length + plainWorking.length > 0 && (
                  <b>{agents.moving.length + plainWorking.length}</b>
                )}
              </h2>
              {movingShown.map((a) => (
                <TodayRow
                  key={a.s.chatId}
                  ws={byId.get(a.workspaceId)}
                  space={spaceOf.get(a.workspaceId)}
                  a={a}
                  line={standingLine(a.s)}
                  onOpen={() => openAgent(a)}
                />
              ))}
              {agents.moving.length > FEW && (
                <button className="today-more" onClick={() => setAllMoving((v) => !v)}>
                  {allMoving ? 'Show fewer' : `Show all ${agents.moving.length}`}
                </button>
              )}
              {plainWorking.map((c) => (
                <button
                  key={c.id}
                  className="tr tr-btn tr-plain"
                  onClick={() => void open(c.workspaceId, c.id)}
                >
                  <div className="tr-top">
                    <ChatMark dot="working" />
                    <span className="tr-title">{c.title || 'New chat'}</span>
                    <span className="cd-pill working">
                      <i />
                      Working
                    </span>
                  </div>
                  <p className="tr-line">
                    <ProjectName
                      id={c.workspaceId}
                      ws={byId.get(c.workspaceId)}
                      space={spaceOf.get(c.workspaceId)}
                    />
                    {busy[c.id]?.doing ? ` · ${busy[c.id]!.doing!.slice(0, 120)}` : ''}
                  </p>
                </button>
              ))}
              {agents.moving.length === 0 && plainWorking.length === 0 && (
                <p className="today-empty">
                  {quiet ? 'All quiet: no agent is running.' : 'No agent is running or waiting.'}
                </p>
              )}
            </section>

            {agents.landed.length > 0 && (
              <section className="today-sec" aria-label="Landed today" data-testid="today-landed">
                <h2>
                  Landed today <b>{agents.landed.length}</b>
                </h2>
                {landedShown.map((a) => (
                  <TodayRow
                    key={a.s.chatId}
                    ws={byId.get(a.workspaceId)}
                    space={spaceOf.get(a.workspaceId)}
                    a={a}
                    line={standingLine(a.s)}
                    onOpen={() => openAgent(a)}
                    landed
                  />
                ))}
                {agents.landed.length > FEW && (
                  <button className="today-more" onClick={() => setAllLanded((v) => !v)}>
                    {allLanded ? 'Show fewer' : `Show all ${agents.landed.length}`}
                  </button>
                )}
              </section>
            )}
          </div>

          <aside className="today-side">
            <section className="today-col" aria-label="Calendar">
              <h2>Calendar</h2>
              {allDay.map((e) => (
                <div key={e.id} className="today-ev allday">
                  <time>All day</time>
                  <div className="today-ev-b">{e.title}</div>
                </div>
              ))}
              {timed.length === 0 && allDay.length === 0 && (
                <p className="today-empty">Nothing on the calendar today.</p>
              )}
              {timed.map((e, i) => {
                const start = minutes(e.start)
                const end = e.end ? minutes(e.end) : start + 30
                return (
                  <div key={e.id}>
                    {i === nowIndex && (
                      <div className="today-now">
                        {hhmm(nowMin)}
                        <i />
                      </div>
                    )}
                    <div className={`today-ev ${end <= nowMin ? 'past' : ''}`}>
                      <time>{hhmm(start)}</time>
                      <div
                        className="today-ev-b"
                        style={e.color ? ({ '--ev': e.color } as React.CSSProperties) : undefined}
                      >
                        {e.title}
                        <small>
                          {Math.max(end - start, 0) >= 60
                            ? `${Math.round(((end - start) / 60) * 10) / 10} h`
                            : `${end - start} min`}
                          {e.notes ? ` · ${e.notes.split('\n')[0].slice(0, 60)}` : ''}
                        </small>
                      </div>
                    </div>
                  </div>
                )
              })}
              {timed.length > 0 && nowIndex === -1 && (
                <div className="today-now">
                  {hhmm(nowMin)}
                  <i />
                </div>
              )}
            </section>

            <section className="today-col" aria-label="To-do">
              <h2>To-do</h2>
              {followUps.length > 0 && (
                <div className="today-follow" data-testid="today-followups">
                  <div className="today-follow-h">
                    {followUps.length === 1
                      ? '1 follow-up due'
                      : `${followUps.length} follow-ups due`}
                  </div>
                  {groupFollowUps(followUps).map((g) => (
                    <div key={g.workspaceId} className="today-follow-g">
                      <div className="today-follow-p">
                        <ProjectName
                          id={g.workspaceId}
                          ws={byId.get(g.workspaceId)}
                          space={spaceOf.get(g.workspaceId)}
                        />
                        {g.ask && <small title={g.ask}>{g.ask}</small>}
                      </div>
                      {g.contacts.map((c) => (
                        <button
                          key={c.id}
                          className="today-follow-row"
                          // A deleted project has no place to open.
                          disabled={!byId.has(c.workspaceId)}
                          onClick={async () => {
                            await revealWorkspace(c.workspaceId)
                            setOverlay(null)
                            setActive(c.workspaceId)
                            // The project's Contacts (ChatDesk opens it).
                            setTimeout(
                              () =>
                                window.dispatchEvent(
                                  new CustomEvent('cove:app-pane', { detail: { pane: 'contacts' } })
                                ),
                              50
                            )
                          }}
                        >
                          <span>{c.name}</span>
                          {!g.ask && c.ask && <small>{c.ask}</small>}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              {cards.length === 0 && <p className="today-empty">No open to-dos in any project.</p>}
              {todos.shown.map((c) => {
                const ref = c.chatId ? cardRefs[c.chatId] : undefined
                // Archived chats stay out of the day.
                const chat = ref && !ref.archived ? ref : undefined
                const running = !!(c.chatId && busy[c.chatId]?.generating)
                return (
                  <div key={c.id} className="today-td">
                    <button
                      className="today-ck"
                      aria-label={`Done: ${c.title}`}
                      onClick={() => void window.cove.boardMove(c.id, 'done', null).then(load)}
                    />
                    <div className="today-td-t">
                      <span>{c.title}</span>
                      <small>
                        <ProjectName
                          id={c.workspaceId}
                          ws={byId.get(c.workspaceId)}
                          space={spaceOf.get(c.workspaceId)}
                        />
                        {c.status !== 'todo' && (
                          <span>· {c.status === 'doing' ? 'Doing' : 'Testing'}</span>
                        )}
                      </small>
                    </div>
                    {running && chat ? (
                      <button
                        className="today-pill working"
                        onClick={() => void open(chat.workspaceId, chat.id, chat.spaceId)}
                      >
                        Agent working
                      </button>
                    ) : chat ? (
                      <button
                        className="today-pill"
                        onClick={() => void open(chat.workspaceId, chat.id, chat.spaceId)}
                      >
                        Open chat
                      </button>
                    ) : (
                      <button
                        className="today-pill strong"
                        disabled={handing === c.id}
                        onClick={() => void hand(c)}
                      >
                        {handing === c.id ? 'Handing…' : 'Hand to agent'}
                      </button>
                    )}
                    <button
                      className="today-del"
                      aria-label={`Delete: ${c.title}`}
                      title="Delete"
                      onClick={() => {
                        if (window.confirm(`Delete “${c.title}”?`))
                          void window.cove.boardRemove(c.id).then(load)
                      }}
                    >
                      ×
                    </button>
                  </div>
                )
              })}
              {todos.hidden > 0 && (
                <button className="today-more" onClick={() => setAllTodos(true)}>
                  Show all {cards.length}
                </button>
              )}
              {allTodos && cards.length > todos.shown.length - 1 && cards.length > 10 && (
                <button className="today-more" onClick={() => setAllTodos(false)}>
                  Show fewer
                </button>
              )}
              {projects.length > 0 && (
                <form
                  className="today-new"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void addTodo()
                  }}
                >
                  <input
                    value={newTodo}
                    onChange={(e) => setNewTodo(e.target.value)}
                    placeholder="+ New to-do"
                    aria-label="New to-do"
                  />
                  {newTodo.trim() && (
                    <select
                      value={project}
                      onChange={(e) => setTodoProject(e.target.value)}
                      aria-label="Project"
                    >
                      {projects.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </select>
                  )}
                </form>
              )}
            </section>
          </aside>
        </div>
      </div>

      <form
        className="today-ask"
        data-agent-off=""
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={'Ask about your day, or anything: "what\'s left today?"'}
          aria-label="Ask"
          disabled={sending}
        />
        {error && <span className="today-err">{error}</span>}
        {sentTo && !error && !draft && (
          <button
            type="button"
            className="today-sent"
            onClick={() => void open(sentTo.workspaceId, sentTo.chatId)}
          >
            Sent to your Today assistant. Open
          </button>
        )}
        <button
          type="submit"
          className="today-go"
          disabled={!draft.trim() || sending}
          aria-label="Send"
        >
          ↑
        </button>
      </form>
    </div>
  )
}

const clock = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/**
 * A row's project: the icon the sidebar shows (a small tile) and the name the sidebar shows, cut
 * with an ellipsis when long. A chat that belongs to no project says "Chats".
 */
const ProjectName = memo(function ProjectName({
  id,
  ws,
  name,
  space
}: {
  id: string
  ws?: Workspace
  name?: string
  space?: string
}): React.JSX.Element {
  const icon = useRowIcon(ws)
  // No project by that id: a chat that never had one, or a project since deleted.
  const loose = !ws && !name && id === LOOSE
  const said = ws?.name ?? name ?? (loose ? 'Chats' : 'Deleted project')
  return (
    <span className="today-proj" title={space ? `${said} (${space})` : said}>
      <ProjectTile
        icon={icon}
        kind={ws?.kind ?? (loose ? 'chats' : 'folder')}
        className="today-proj-tile"
      />
      <span className="today-proj-name">{said}</span>
      {space && <span className="today-proj-space">({space})</span>}
    </span>
  )
})

/** The icon the sidebar shows: a browser project wears its site's saved favicon. */
function useRowIcon(ws?: Workspace): ProjectIconState {
  const icon = useProjectIcon(ws?.id ?? '', ws?.path ?? '', ws?.kind ?? 'folder')
  const favicon = ws?.kind === 'browser' ? savedFavicon(ws.id) : ''
  return favicon ? { source: 'favicon', dataUri: favicon } : icon
}

/**
 * One agent, drawn like its card in the agents list: topic icon (a dot for Needs you and Working),
 * its id, its title, its state pill (the list's own colours; the meter while it has an honest
 * progress number), and under it its project and where it stands. The whole row opens the agent.
 */
function TodayRow({
  a,
  ws,
  space,
  line,
  onOpen,
  landed,
  decide = false
}: {
  a: TodayAgent
  ws?: Workspace
  space?: string
  line: string
  onOpen: () => void
  landed?: boolean
  /** Answered in its Conductor's one card: the row leads there. */
  decide?: boolean
}): React.JSX.Element {
  const s = a.s
  const full = stateLabel(s)
  // The pill is a short word: a long reason ("Ready to check · Checked Ceren's two claims…") is
  // the card's business, and its tooltip's.
  const word = full.length <= 26 ? full : full.split(' · ')[0]
  const title = titleWithoutKey(s.title) || s.title
  return (
    <button
      className={`tr tr-btn ${a.state}`}
      onClick={onOpen}
      data-testid="today-agent"
      data-state={a.state}
    >
      <div className="tr-top">
        <span className="tr-icon">
          <AgentIcon topic={agentTopic(s)} size={20} named={false} />
          {(a.state === 'working' || a.state === 'needs-you') && (
            <i className={`tr-dot ${a.state}`} aria-hidden="true" />
          )}
        </span>
        <AgentRef s={s} className="tr-ref" />
        <span className="tr-title" title={s.title}>
          {title}
        </span>
        <ReviewChip review={s.review} />
        {s.progress && a.state === 'working' ? (
          <ProgressPill progress={s.progress} word="Working" group={a.state} title={full} />
        ) : (
          <span
            className={`cd-pill ${a.state === 'done' ? stateTone(s) : a.state}`}
            title={full !== word ? full : undefined}
          >
            <i />
            {word}
          </span>
        )}
      </div>
      <div className="tr-foot">
        <p className="tr-line">
          <ProjectName id={a.workspaceId} ws={ws} name={a.project} space={space} />
          {line ? ` · ${line}` : ''}
          {landed ? ` · ${clock(a.at)}` : ''}
        </p>
        {decide && <Decide />}
      </div>
    </button>
  )
}

/** A project's Conductor as a chip: its tile, name and what its agents need. Opens Main. */
function TodayConductorChip({
  c,
  ws,
  space,
  need,
  ready,
  moving,
  onOpen
}: {
  c: TodayConductor
  ws?: Workspace
  space?: string
  need: number
  ready: number
  moving: number
  onOpen: () => void
}): React.JSX.Element {
  const icon = useRowIcon(ws)
  const bits = [
    need ? `${need} ${need === 1 ? 'needs' : 'need'} you` : '',
    ready ? `${ready} to check` : '',
    moving ? `${moving} moving` : ''
  ].filter(Boolean)
  return (
    <button
      className={`tcc${need ? ' need' : ''}`}
      onClick={onOpen}
      title={`Open ${c.name}'s Conductor`}
      data-testid="today-conductor"
    >
      <ProjectTile icon={icon} kind={ws?.kind ?? ''} className="tcc-tile" />
      <span className="tcc-t">
        <b>{space ? `${c.name} (${space})` : c.name}</b>
        <small>{bits.length ? bits.join(' · ') : 'Quiet'}</small>
      </span>
    </button>
  )
}
