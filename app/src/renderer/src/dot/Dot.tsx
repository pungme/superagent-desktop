import { cmdKey } from '../lib/platform'
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties
} from 'react'
import { Markdown } from '../components/Markdown'
import { useArrivingText } from '../lib/use-arriving-text'
import { splitAssistant, type ChoiceSpec } from '../components/assistantSegments'
import { shownHint } from '../../../shared/ask-block'
import { ProjectIcon } from '../components/ProjectIcon'
import { useProjectIcon } from '../hooks/useProjectIcon'
import { dictationBusy, useDictation } from '../lib/dictation'
import { dictationWords } from '../lib/dictation-words'
import { when } from '../lib/relative-time'
import {
  applyDelta,
  applyEvent,
  elapsed,
  followUp,
  newTask,
  quickShown,
  suggestions,
  type DotTask
} from './dot-state'
import { dotHotkeyLabel, talkAction } from '../../../shared/dot-hotkey'
import {
  IDLE_END_MS,
  decide,
  finalAction,
  onPartial,
  startVoice,
  type VoiceAction,
  type VoiceState
} from '../../../shared/voice-session'
import { shouldSpeak, type AskedBy } from '../../../shared/speak'
import './dot.css'

interface Project {
  id: string
  name: string
  kind: string
  path: string
  usedAt: number
  pinned: boolean
}

const COMPUTER = '__desktop_chat__'
const LAST_PROJECT = 'cove.dotProject'

/** The heading a row starts, if it starts one: Pinned, then Recent. */
function sectionAt(list: Project[], i: number): string | null {
  const p = list[i]
  if (p.kind === 'computer') return null
  const prev = list[i - 1]
  const label = p.pinned ? 'Pinned' : 'Recent'
  const before = !prev || prev.kind === 'computer' ? null : prev.pinned ? 'Pinned' : 'Recent'
  return label !== before ? label : null
}

/** A question the agent put as choices: one click answers it, or several and Send. */
function Choices({
  spec,
  disabled,
  onPick
}: {
  spec: ChoiceSpec
  disabled: boolean
  onPick: (said: string) => void
}): React.JSX.Element {
  const [picked, setPicked] = useState<string[]>([])
  return (
    <div className="dot-choices" role="group" aria-label={spec.question ?? 'Choose'}>
      {spec.question && <div className="dot-choices-q">{spec.question}</div>}
      {spec.scope && <div className="dot-choices-scope">For: {spec.scope}</div>}
      {spec.options.map((o) => {
        const on = picked.includes(o.label)
        return (
          <button
            key={o.label}
            className={`dot-choice ${on ? 'on' : ''}`}
            disabled={disabled}
            aria-pressed={spec.multiple ? on : undefined}
            title={shownHint(o)}
            onClick={() =>
              spec.multiple
                ? setPicked((p) => (on ? p.filter((x) => x !== o.label) : [...p, o.label]))
                : onPick(o.label)
            }
          >
            <span>{o.label}</span>
            {o.hint && <small>{shownHint(o)}</small>}
          </button>
        )
      })}
      {spec.multiple && (
        <button
          className="dot-btn primary dot-choices-send"
          disabled={disabled || picked.length === 0}
          onClick={() => onPick(picked.join(', '))}
        >
          Send
        </button>
      )}
    </div>
  )
}

/** A project's own icon; the Mac itself gets a screen. */
function Mark({ project, size = 16 }: { project: Project; size?: number }): React.JSX.Element {
  const icon = useProjectIcon(project.id, project.path, project.kind)
  if (project.kind === 'computer')
    return (
      <svg
        className="dot-mark-computer"
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <rect x="1.5" y="2.5" width="13" height="9" rx="1.4" />
        <path d="M6 14h4" />
      </svg>
    )
  return <ProjectIcon icon={icon} kind={project.kind} size={size} />
}

/**
 * Superagent as a tile in the corner of the screen. See main/dot.ts for the
 * window it lives in; this is everything drawn in it.
 */
export function Dot({ bar = false }: { bar?: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const [filter, setFilter] = useState('')
  /** The row the arrow keys are on, in the list as filtered. */
  const [cursor, setCursor] = useState(0)
  const [projects, setProjects] = useState<Project[]>([])
  const [projectId, setProjectId] = useState(() => localStorage.getItem(LAST_PROJECT) ?? COMPUTER)
  const [text, setText] = useState('')
  const [task, setTask] = useState<DotTask | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  /** A finished answer nobody has looked at yet. */
  const [unseen, setUnseen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  /** How the latest request reached the Dot: a spoken one gets a spoken answer. */
  const askedByRef = useRef<AskedBy>('typed')
  /** Words in the box came from the microphone (the dictation button). */
  const spokenDraft = useRef(false)
  const [speaking, setSpeaking] = useState(false)
  const speakingRef = useRef(false)
  const [muted, setMuted] = useState(false)
  const mutedRef = useRef(false)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  // The shortcut that opens it, for the tile's tooltip; blank when there is
  // none, or when another app has it.
  const [hotkey, setHotkey] = useState('')
  useEffect(() => {
    const take = (k: { hotkey: string; ok: boolean }): void =>
      setHotkey(k.ok ? dotHotkeyLabel(k.hotkey) : '')
    void window.cove.dotHotkey().then(take)
    return window.cove.onDotHotkey(take)
  }, [])
  // An agent is working this Mac's mouse and keyboard right now (any chat's,
  // not only one the dot started): the tile says so, and is the way to stop it.
  const [controlling, setControlling] = useState(false)
  useEffect(() => {
    const offActive = window.cove.onComputerActive?.(setControlling)
    const offStopped = window.cove.onComputerStopped?.(() => setControlling(false))
    return () => {
      offActive?.()
      offStopped?.()
    }
  }, [])
  // The project names are the vocabulary the cleanup spells right.
  const namesRef = useRef<string[]>([])
  useEffect(() => {
    namesRef.current = projects.map((p) => p.name)
  }, [projects])
  const dictation = useDictation({
    context: () => ({ words: dictationWords({ projects: namesRef.current, chats: [] }) })
  })
  // Opening the panel loads Apple's model, so the first words of the request wait for nothing.
  useEffect(() => {
    if (open) window.cove.dotPrewarm?.()
  }, [open])
  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  }, [open])

  const project = useMemo(
    () => projects.find((p) => p.id === projectId) ?? projects[0] ?? null,
    [projects, projectId]
  )
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return q ? projects.filter((p) => p.name.toLowerCase().includes(q)) : projects
  }, [projects, filter])

  const loadProjects = useCallback((): void => {
    void window.cove.dotProjects().then(setProjects)
  }, [])
  useEffect(() => {
    loadProjects()
    return window.cove.onProjectsChanged?.(loadProjects)
  }, [loadProjects])

  // The window is as big as the open panel all the time and see-through where
  // nothing is drawn; main is told whenever the pointer crosses that line, so
  // clicks elsewhere go to whatever is underneath.
  useEffect(() => {
    let solid = false
    const onMove = (e: MouseEvent): void => {
      const over = !!(e.target as Element | null)?.closest?.('[data-solid]')
      if (over !== solid) {
        solid = over
        window.cove.dotSolid(over)
      }
    }
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [])

  const show = useCallback((): void => {
    setOpen(true)
    setUnseen(false)
    loadProjects()
    window.cove.dotFocus(true)
    // After the panel has mounted.
    setTimeout(() => inputRef.current?.focus(), 30)
  }, [loadProjects])
  const hide = useCallback((): void => {
    setOpen(false)
    setPicking(false)
    setFilter('')
    window.cove.dotFocus(false)
  }, [])

  useEffect(() => window.cove.onDotSummon(() => (openRef.current ? hide() : show())), [hide, show])
  // Out of the way for the app's own window: a half-open panel closes with it.
  useEffect(() => window.cove.onDotAway?.(() => openRef.current && hide()), [hide])
  // The menu-bar panel: main shows its window under the icon and says so; it
  // is the panel, there is no tile.
  useEffect(() => {
    if (!bar) return
    const offShown = window.cove.onDotBarShown?.(() => {
      setOpen(true)
      setUnseen(false)
      loadProjects()
      setTimeout(() => inputRef.current?.focus(), 30)
    })
    void window.cove.dotBarOpen?.().then((on) => {
      if (!on) return
      setOpen(true)
      loadProjects()
      setTimeout(() => inputRef.current?.focus(), 30)
    })
    const offHidden = window.cove.onDotBarHidden?.(() => {
      setOpen(false)
      setPicking(false)
      setFilter('')
    })
    return () => {
      offShown?.()
      offHidden?.()
    }
  }, [bar, loadProjects])
  // Speaking: main reads the answer with the Mac's voice and says when it starts and stops.
  useEffect(() => {
    void window.cove.dotMuted?.().then((m) => {
      mutedRef.current = m
      setMuted(m)
    })
    void window.cove.dotSpeaking?.().then((v) => {
      speakingRef.current = v
      setSpeaking(v)
    })
    const offS = window.cove.onDotSpeaking?.((v) => {
      speakingRef.current = v
      setSpeaking(v)
      // The microphone is not open while it speaks: it would hear itself.
      if (v) dictRef.current.cancel()
    })
    const offM = window.cove.onDotMuted?.((m) => {
      mutedRef.current = m
      setMuted(m)
    })
    return () => {
      offS?.()
      offM?.()
    }
  }, [])

  // The chat's events, as the phone would receive them.
  useEffect(() => {
    const offEvent = window.cove.onDotEvent((p) =>
      setTask((t) => {
        if (!t) return t
        const next = applyEvent(t, p.chatId, p.data)
        if (next !== t && next.status !== t.status && next.status !== 'working' && !openRef.current)
          setUnseen(true)
        return next
      })
    )
    const offDelta = window.cove.onDotDelta((p) =>
      setTask((t) => (t ? applyDelta(t, p.chatId, p.text) : t))
    )
    return () => {
      offEvent()
      offDelta()
    }
  }, [])

  const working = task?.status === 'working' || task?.status === 'needs'

  useEffect(() => {
    if (!working) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [working])

  const ask = async (said: string, by: AskedBy = 'typed'): Promise<void> => {
    const q = said.trim()
    if (!q || !project || sending) return
    askedByRef.current = by === 'spoken' || spokenDraft.current ? 'spoken' : 'typed'
    spokenDraft.current = false
    setSending(true)
    setError('')
    // With a request on screen, in the same project, this is a follow-up to
    // it: the same conversation carries on. Clear, or another project, starts
    // a new one.
    const into = task && task.workspaceId === project.id ? task.chatId : undefined
    // Apple's on-device model starts at the same moment as the agent: its first words land in
    // under a second, the agent's after its start. A follow-up needs the conversation, so none.
    const quick = into ? null : window.cove.dotQuick(q).catch(() => null)
    const res = await window.cove.dotAsk(project.id, q, into)
    setSending(false)
    if (!res.ok) {
      setError(res.error)
      return
    }
    localStorage.setItem(LAST_PROJECT, project.id)
    setTask((t) =>
      t && t.chatId === res.chatId
        ? followUp(t, q, Date.now(), res.saw)
        : newTask(res.chatId, res.workspaceId, q, Date.now(), res.saw)
    )
    setNow(Date.now())
    setText('')
    const askedBy = askedByRef.current
    void quick?.then((r) => {
      if (!r) return
      const t = taskRef.current
      // Only while this request is still waiting on the agent's first words.
      if (
        !t ||
        t.chatId !== res.chatId ||
        t.question !== q ||
        t.status !== 'working' ||
        t.answer ||
        t.live
      )
        return
      setTask((cur) => (cur === t ? { ...cur, quick: { kind: r.kind, text: r.text } } : cur))
      // Asked by voice: the first words are heard at once too (the agent's answer replaces them).
      if (shouldSpeak({ askedBy, muted: mutedRef.current, answer: r.text }))
        void window.cove.dotSpeak?.(r.text)
    })
  }

  const pick = (p: Project): void => {
    setProjectId(p.id)
    setPicking(false)
    setFilter('')
    setTimeout(() => inputRef.current?.focus(), 30)
  }

  /** Go to a project in Superagent's window, and get out of the way. */
  const goTo = (p: Project): void => {
    window.cove.dotOpenProject(p.id)
    hide()
  }

  // Asked to switch project (an agent's tool call, from a request made here):
  // the dot's target moves, and the window stays away.
  const projectsRef = useRef(projects)
  useEffect(() => {
    projectsRef.current = projects
  }, [projects])
  useEffect(
    () =>
      window.cove.onDotSwitchProject?.((id) => {
        const p = projectsRef.current.find((x) => x.id === id)
        if (p) pick(p)
      }),
    // pick only touches state setters and refs.
    []
  )

  const toggleMic = async (): Promise<void> => {
    if (dictation.state === 'recording') {
      const heard = (await dictation.stop()).trim()
      if (heard) {
        spokenDraft.current = true
        setText((t) => (t ? `${t} ${heard}` : heard))
      }
      inputRef.current?.focus()
    } else if (dictation.state === 'idle') await dictation.start()
  }

  // The voice session ("Talk to it"): keeps listening while the agent works.
  // A pause ends a sentence and sends it (a second one while the agent runs
  // reaches the same conversation as a follow-up); a spoken "stop" or "wait"
  // takes the same Stop path as the banner and ⌥Esc. Audio never leaves the
  // Mac; only the words do. Rules: shared/voice-session.ts.
  const [talking, setTalking] = useState(false)
  const talkingRef = useRef(false)
  /** The icon is being held down to talk. */
  const holdRef = useRef(false)
  const voiceRef = useRef<VoiceState>(startVoice(Date.now()))
  const lastHeardAt = useRef(0)
  const busyRef = useRef(false)
  const askRef = useRef(ask)
  const taskRef = useRef(task)
  const textRef = useRef(text)
  const dictRef = useRef(dictation)
  useEffect(() => {
    askRef.current = ask
    taskRef.current = task
    textRef.current = text
    dictRef.current = dictation
  })
  const endTalk = useCallback((): void => {
    talkingRef.current = false
    setTalking(false)
    dictRef.current.cancel()
  }, [])
  const startTalk = (): void => {
    if (talkingRef.current) return
    talkingRef.current = true
    voiceRef.current = startVoice(Date.now())
    lastHeardAt.current = Date.now()
    setError('')
    setTalking(true)
    if (!openRef.current) show()
  }
  /** Bumped when a voice stop cancels the segment, so the next one starts even if none was open yet. */
  const [segment, setSegment] = useState(0)
  const stopByVoice = useCallback((): void => {
    // Same ends as the banner's Stop: the Mac's mouse and keyboard, and the turn.
    void window.cove.computerStop()
    window.cove.dotSpeakStop?.()
    const t = taskRef.current
    if (t && (t.status === 'working' || t.status === 'needs')) void window.cove.dotStop(t.chatId)
    voiceRef.current = startVoice(Date.now())
    dictRef.current.cancel()
    setSegment((n) => n + 1)
  }, [])
  // The microphone is on exactly while a session is: one segment at a time.
  useEffect(() => {
    if (
      talking &&
      !speaking &&
      dictation.state === 'idle' &&
      !dictation.micDenied &&
      !dictation.error
    )
      void dictation.start()
  }, [talking, speaking, segment, dictation.state, dictation.micDenied, dictation.error]) // eslint-disable-line react-hooks/exhaustive-deps
  // Microphone refused (or the engine failed): say so in place and drop the session; typing still works.
  useEffect(() => {
    if (talking && (dictation.micDenied || dictation.error)) endTalk()
  }, [talking, dictation.micDenied, dictation.error, endTalk])
  useEffect(() => {
    if (!talking) return
    const act = async (a: VoiceAction): Promise<void> => {
      if (a.kind === 'stop') stopByVoice()
      else if (a.kind === 'send') {
        busyRef.current = true
        try {
          const heard = await dictRef.current.stop()
          const f = finalAction(heard || a.text)
          if (f.kind === 'stop') stopByVoice()
          else if (f.kind === 'send') await askRef.current(f.text, 'spoken')
        } finally {
          voiceRef.current = startVoice(Date.now())
          busyRef.current = false
        }
      }
    }
    const tick = setInterval(() => {
      if (busyRef.current || !talkingRef.current || speakingRef.current) return
      const d = dictRef.current
      if (d.state !== 'recording') return
      const before = voiceRef.current
      voiceRef.current = onPartial(before, d.partial, Date.now())
      if (voiceRef.current !== before) lastHeardAt.current = Date.now()
      const a = decide(voiceRef.current, Date.now())
      if (a.kind !== 'none') void act(a)
      else if (Date.now() - lastHeardAt.current > IDLE_END_MS) endTalk()
    }, 120)
    return () => clearInterval(tick)
  }, [talking, stopByVoice, endTalk])
  // Leaving the page never leaves the microphone open.
  useEffect(() => () => dictRef.current.cancel(), [])
  // Nor does a second press or a release that never comes. A recording outside a voice session (the
  // shortcut, the mic button, a hold on the icon) ends when the panel is put away, and after two
  // minutes without a new word: the microphone goes off and the words wait in the box, unsent.
  // A voice session outlives the panel (the agent's own work puts it away); it has its own idle end.
  /** Dictate anywhere is what is listening: its words go back to main, not into the box. */
  const anywhereRef = useRef(false)
  const anywhereHeard = useRef('')
  const parkMic = useCallback((): void => {
    holdRef.current = false
    const d = dictRef.current
    // Still opening: call it off. (Working out the words: the microphone is already closed.)
    if (d.state === 'idle') d.cancel()
    if (d.state !== 'recording') return
    void d.stop().then((said) => {
      const heard = said.trim()
      if (!heard) return
      if (anywhereRef.current) anywhereHeard.current = heard
      else {
        spokenDraft.current = true
        setText((t) => (t ? `${t} ${heard}` : heard))
      }
    })
  }, [])
  const wasOpen = useRef(false)
  useEffect(() => {
    if (wasOpen.current && !open && !talkingRef.current && !anywhereRef.current) parkMic()
    wasOpen.current = open
  }, [open, parkMic])
  useEffect(() => {
    if (dictation.state !== 'recording' || talking) return
    const t = setTimeout(parkMic, IDLE_END_MS)
    return () => clearTimeout(t)
  }, [dictation.state, dictation.partial, talking, parkMic])
  // The Mac slept, locked or went to another user: off at once, with nothing kept or sent.
  useEffect(
    () =>
      window.cove.onDotMicOff?.(() => {
        holdRef.current = false
        talkingRef.current = false
        setTalking(false)
        // Closed already while words are being worked out: that sentence was finished, let it be.
        const d = dictRef.current
        if (d.state === 'idle' || d.state === 'recording') d.cancel()
      }),
    []
  )

  // The talk shortcut: one press opens the dot listening, the next sends what
  // was said, with nothing to click in between.
  const talkRef = useRef<() => void>(() => {})
  // Kept current after every render, so the press sees what is typed and picked now.
  useEffect(() => {
    talkRef.current = (): void => {
      // A voice session is on: the shortcut ends it (and closes the microphone).
      if (talking) {
        endTalk()
        return
      }
      const what = talkAction(dictation.state)
      if (what === 'listen') {
        if (!openRef.current) show()
        void dictation.start()
      } else if (what === 'send')
        void dictation.stop().then((heard) => {
          const said = `${text} ${heard}`.trim()
          if (said) void ask(said, 'spoken')
        })
    }
  })
  useEffect(() => window.cove.onDotTalk?.(() => talkRef.current()), [])

  // Dictate anywhere (main/dictate-anywhere.ts): this page only listens and hands the words back;
  // main shapes them for the app the person is in and types them there. The panel stays hidden.
  useEffect(
    () =>
      window.cove.onDictateAnywhere?.((cmd) => {
        const d = dictRef.current
        if (cmd === 'start') {
          anywhereRef.current = true
          anywhereHeard.current = ''
          void d.start().then(
            (ok) => window.cove.dictateAnywhereReply({ t: 'started', ok }),
            () => window.cove.dictateAnywhereReply({ t: 'started', ok: false })
          )
        } else if (cmd === 'stop') {
          void d.stop().then(
            (heard) => {
              anywhereRef.current = false
              window.cove.dictateAnywhereReply({ t: 'heard', text: heard || anywhereHeard.current })
            },
            () => {
              anywhereRef.current = false
              window.cove.dictateAnywhereReply({ t: 'heard', text: '' })
            }
          )
        } else {
          anywhereRef.current = false
          d.cancel()
        }
      }),
    []
  )

  // The final answer, read aloud when the request was spoken (shared/speak.ts).
  const spokenFor = useRef('')
  useEffect(() => {
    if (!task || task.status !== 'done' || !task.answer) return
    const key = `${task.chatId}:${task.answer.length}`
    if (spokenFor.current === key) return
    spokenFor.current = key
    if (shouldSpeak({ askedBy: askedByRef.current, muted: mutedRef.current, answer: task.answer }))
      void window.cove.dotSpeak?.(task.answer)
  }, [task])
  // Hold to talk on the menu-bar icon: press talks, release sends what was said.
  useEffect(
    () =>
      window.cove.onDotHold?.((down) => {
        if (down) {
          holdRef.current = true
          spokenDraft.current = true
          if (!openRef.current) setOpen(true)
          if (dictRef.current.state === 'idle') void dictRef.current.start()
          return
        }
        if (!holdRef.current) return
        holdRef.current = false
        void (async () => {
          // Released before the microphone was up: give it a moment to be.
          for (let i = 0; i < 30 && dictRef.current.state !== 'recording'; i++)
            await new Promise((r) => setTimeout(r, 100))
          // It never opened: call it off, or it would open with nobody holding.
          if (dictRef.current.state !== 'recording') {
            dictRef.current.cancel()
            return
          }
          const heard = (await dictRef.current.stop()).trim()
          const said = `${textRef.current} ${heard}`.trim()
          const f = finalAction(heard)
          if (f.kind === 'stop') stopByVoice()
          else if (said) await askRef.current(said, 'spoken')
        })()
      }),
    [stopByVoice]
  )
  // Stop from the menu bar (right-click → Stop): the agent's turn, and its voice.
  useEffect(
    () =>
      window.cove.onDotStopAll?.(() => {
        const t = taskRef.current
        if (t && (t.status === 'working' || t.status === 'needs'))
          void window.cove.dotStop(t.chatId)
        window.cove.dotSpeakStop?.()
      }),
    []
  )

  const listening = dictation.state === 'recording' || talking
  // Words arriving by voice can run past one line: the box grows to show them all (as typing does).
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 120) + 'px'
  }, [dictation.partial])
  const state = controlling
    ? 'controlling'
    : listening
      ? 'listening'
      : task?.status === 'needs'
        ? 'needs'
        : task?.status === 'working'
          ? 'working'
          : unseen && task?.status === 'done'
            ? 'done'
            : 'idle'
  // What the icon in the menu bar says (listening / working / needs you).
  const flagsSig = `${listening}|${working && task?.status === 'working'}|${task?.status === 'needs'}|${controlling}`
  useEffect(() => {
    window.cove.dotState?.({
      listening,
      working: task?.status === 'working',
      needsYou: task?.status === 'needs',
      usingMac: controlling
    })
  }, [flagsSig]) // eslint-disable-line react-hooks/exhaustive-deps
  const taskProject = task ? projects.find((p) => p.id === task.workspaceId) : null

  // Left alone, it fades to an ember (dot.css): a tile nobody is using has no
  // business being on the screen all day. Its box stays where it is, so the
  // pointer finds it, and anything happening (a request, an answer, the Mac
  // in use, the hotkey) keeps it whole. The fade is the stylesheet's, on a
  // delay; this only says when it may. A hidden test run shortens the wait.
  const canRest = !open && !working && !unseen && !controlling && !listening
  const [restMs] = useState(() => Number(localStorage.getItem('dot.restMs')) || 0)

  return (
    <div
      className={`dot-root ${bar ? 'dot-bar' : ''} ${canRest && !bar ? 'dot-restable' : ''}`}
      style={restMs ? ({ '--dot-rest-delay': `${restMs}ms` } as CSSProperties) : undefined}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        if (speakingRef.current) {
          window.cove.dotSpeakStop?.()
          return
        }
        if (picking) setPicking(false)
        else hide()
      }}
    >
      {open && project && (
        <div className="dot-panel" data-solid role="dialog" aria-label="Ask Superagent">
          <div className="dot-where">
            <span className="dot-where-in">In</span>
            <button
              className={`dot-chip ${picking ? 'open' : ''}`}
              aria-expanded={picking}
              aria-label={`Project: ${project.name}`}
              onClick={() => {
                setPicking((v) => !v)
                setCursor(
                  Math.max(
                    0,
                    projects.findIndex((p) => p.id === project.id)
                  )
                )
                setTimeout(() => filterRef.current?.focus(), 30)
              }}
            >
              <Mark project={project} />
              <span className="dot-chip-name">{project.name}</span>
              <span className="dot-chip-caret">{picking ? '▴' : '▾'}</span>
            </button>
          </div>

          {bar && controlling && (
            <button
              className="dot-btn dot-control-bar"
              onClick={() => void window.cove.computerStop()}
            >
              Using your Mac. Stop <kbd>⌥Esc</kbd>
            </button>
          )}
          {speaking && (
            <div className="dot-speaking" role="status">
              <span className="dot-speaking-bars" aria-hidden>
                <i />
                <i />
                <i />
              </span>
              Speaking
              <button
                className="dot-btn"
                data-testid="dot-speak-stop"
                onClick={() => window.cove.dotSpeakStop?.()}
              >
                Stop
              </button>
            </div>
          )}
          {muted && !speaking && !task && (
            <div className="dot-quiet dot-muted">Spoken replies are muted.</div>
          )}

          {picking && (
            <div className="dot-menu" role="listbox" aria-label="Projects">
              <input
                ref={filterRef}
                className="dot-find"
                placeholder="Find a project…"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value)
                  setCursor(0)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    const step = e.key === 'ArrowDown' ? 1 : -1
                    setCursor((c) => (shown.length ? (c + step + shown.length) % shown.length : 0))
                  }
                  const at = shown[Math.min(cursor, shown.length - 1)]
                  // ⌘↩ goes to the project; ↩ alone asks in it.
                  if (e.key === 'Enter' && at && cmdKey(e) && at.kind !== 'computer') goTo(at)
                  else if (e.key === 'Enter' && at) pick(at)
                }}
              />
              <div className="dot-menu-list">
                {shown.map((p, i) => (
                  <Fragment key={p.id}>
                    {/* Headed like the mockup, when the list is not a search:
                        the Mac, then what is pinned, then the rest by recency. */}
                    {!filter.trim() && sectionAt(shown, i) && (
                      <div className="dot-menu-label">{sectionAt(shown, i)}</div>
                    )}
                    <button
                      role="option"
                      aria-selected={i === cursor}
                      className={`dot-item ${i === cursor ? 'on' : ''}`}
                      ref={
                        i === cursor ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined
                      }
                      onMouseMove={() => setCursor(i)}
                      onClick={() => pick(p)}
                    >
                      <Mark project={p} />
                      <span className="dot-item-name">{p.name}</span>
                      {p.kind !== 'computer' && (
                        // Not a button inside a button: a mark that takes its own click.
                        <span
                          role="button"
                          tabIndex={-1}
                          className="dot-item-go"
                          title={`Open ${p.name} in Superagent (⌘↩)`}
                          aria-label={`Open ${p.name} in Superagent`}
                          onClick={(e) => {
                            e.stopPropagation()
                            goTo(p)
                          }}
                        >
                          ↗
                        </span>
                      )}
                      <span className="dot-item-note">
                        {p.id === project.id
                          ? '✓'
                          : p.kind === 'computer'
                            ? 'this Mac'
                            : p.usedAt
                              ? when(p.usedAt)
                              : ''}
                      </span>
                    </button>
                  </Fragment>
                ))}
                {shown.length === 0 && <div className="dot-empty">No project by that name.</div>}
              </div>
              <div className="dot-menu-keys" aria-hidden>
                <span>↩ ask in it</span>
                <span>⌘↩ open it in Superagent</span>
              </div>
            </div>
          )}

          {task && !picking && (
            <div className={`dot-task dot-task-${task.status}`}>
              <div className="dot-you">{task.question}</div>
              {task.saw && <div className="dot-saw">Looked at your screen as you asked</div>}
              {task.status === 'needs' && task.approval ? (
                <>
                  <div className="dot-approval">
                    {task.approval.line && <strong>{`${task.approval.line}\n`}</strong>}
                    {task.approval.preview || task.approval.toolName}
                  </div>
                  {task.approval.handoff ? (
                    // Stuck in the browser: it is yours to do there, and the
                    // browser is in the app, so that is where this goes.
                    <div className="dot-row">
                      <span className="dot-quiet">It needs you in the browser.</span>
                      <button
                        className="dot-btn primary"
                        onClick={() => window.cove.dotOpen(task.chatId)}
                      >
                        Open in Superagent
                      </button>
                    </div>
                  ) : (
                    <div className="dot-row">
                      <span className="dot-quiet">It needs your yes to carry on.</span>
                      <button
                        className="dot-btn"
                        onClick={() => void window.cove.dotAnswer(task.approval!.id, false)}
                      >
                        Not now
                      </button>
                      {task.approval.inApp ? (
                        <button
                          className="dot-btn primary"
                          onClick={() => window.cove.dotOpen(task.chatId)}
                        >
                          Open in Superagent
                        </button>
                      ) : (
                        <button
                          className="dot-btn primary"
                          onClick={() => void window.cove.dotAnswer(task.approval!.id, true)}
                        >
                          Allow
                        </button>
                      )}
                    </div>
                  )}
                </>
              ) : (
                <>
                  {task.status === 'working' && (
                    <div className="dot-steps">
                      {task.steps.slice(-3).map((s, i, all) => (
                        <div
                          key={`${i}-${s}`}
                          className={`dot-step ${i === all.length - 1 ? 'now' : ''}`}
                        >
                          <i />
                          <span>{s}</span>
                        </div>
                      ))}
                      {task.steps.length === 0 && !task.live && !task.answer && (
                        <div className="dot-step now">
                          <i />
                          <span>
                            {quickShown(task)?.kind === 'doing'
                              ? quickShown(task)!.text
                              : 'Starting…'}
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                  {quickShown(task)?.kind === 'answer' && (
                    <div className="dot-quick" data-testid="dot-quick">
                      <div className="dot-quick-text">{quickShown(task)!.text}</div>
                      <div className="dot-quick-tag">
                        Quick answer on this Mac · the agent is checking
                      </div>
                    </div>
                  )}
                  {(task.answer || task.live) && (
                    <div className="dot-answer">
                      <DotAnswer
                        text={task.live || task.answer}
                        working={task.status === 'working'}
                        disabled={task.status === 'working' || sending}
                        onPick={(said) => void ask(said)}
                      />
                    </div>
                  )}
                  {task.status === 'failed' && <div className="dot-error">{task.error}</div>}
                  <div className="dot-row">
                    {task.status === 'working' ? (
                      <>
                        <span className="dot-quiet">{elapsed(now - task.startedAt)}</span>
                        <button
                          className="dot-btn"
                          onClick={() => void window.cove.dotStop(task.chatId)}
                        >
                          Stop
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="dot-link"
                          onClick={() => window.cove.dotOpen(task.chatId)}
                        >
                          Open in Superagent ↗
                        </button>
                        <button className="dot-btn" onClick={() => setTask(null)}>
                          Clear
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {!picking && (
            <>
              <div className={`dot-ask ${listening ? 'listening' : ''}`}>
                <textarea
                  ref={inputRef}
                  className="dot-input"
                  rows={1}
                  placeholder={
                    listening
                      ? 'Listening…'
                      : task
                        ? 'Ask something else…'
                        : 'Ask, or tell it what to do…'
                  }
                  // The words heard so far appear as you speak; they become real when you stop.
                  value={
                    dictation.partial
                      ? `${text}${text && !/\s$/.test(text) ? ' ' : ''}${dictation.partial}`
                      : text
                  }
                  readOnly={!!dictation.partial}
                  onChange={(e) => {
                    setText(e.target.value)
                    e.target.style.height = 'auto'
                    e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px'
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      void ask(text)
                    }
                    if (e.key === 'Tab' && !text) {
                      e.preventDefault()
                      setCursor(
                        Math.max(
                          0,
                          projects.findIndex((p) => p.id === project.id)
                        )
                      )
                      setPicking(true)
                      setTimeout(() => filterRef.current?.focus(), 30)
                    }
                  }}
                />
                <button
                  className={`dot-talk ${talking ? 'on' : ''}`}
                  data-testid="dot-talk"
                  title={
                    talking
                      ? 'End the voice session (the microphone goes off)'
                      : 'Talk to it: it acts as you speak. Say "stop" to stop it.'
                  }
                  aria-label={talking ? 'End voice session' : 'Talk to it'}
                  aria-pressed={talking}
                  onClick={() => (talking ? endTalk() : startTalk())}
                >
                  {talking ? 'Listening' : 'Talk'}
                </button>
                <button
                  className={`dot-mic ${listening ? 'on' : ''}`}
                  title={listening ? 'Stop and use what I said' : 'Speak instead of typing'}
                  aria-label="Dictate"
                  disabled={dictationBusy(dictation.state)}
                  onClick={() => void toggleMic()}
                >
                  {dictationBusy(dictation.state) ? (
                    <span className="dot-spin" />
                  ) : (
                    <span
                      className="dot-mic-dot"
                      style={{ scale: String(1 + dictation.level * 0.9) }}
                    />
                  )}
                </button>
              </div>
              {(error || dictation.error) && (
                <div className="dot-error" role="alert">
                  {error || dictation.error}
                  {dictation.micDenied && (
                    <button
                      className="dot-btn dot-error-fix"
                      onClick={() => void window.cove.micOpenSettings()}
                    >
                      Open System Settings
                    </button>
                  )}
                </div>
              )}
              {!task && !text && (
                <div className="dot-suggest">
                  {suggestions(project.kind).map((s) => (
                    <button
                      key={s}
                      className="dot-suggestion"
                      onClick={() => {
                        // One that ends in a colon is a start to finish typing.
                        if (s.endsWith(': ')) {
                          setText(s)
                          inputRef.current?.focus()
                        } else void ask(s)
                      }}
                    >
                      {s.replace(/: $/, '…')}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {controlling && !bar && (
        <button
          className="dot-tag dot-control"
          data-solid
          title="Stop the agent using this Mac"
          onClick={() => void window.cove.computerStop()}
        >
          <span className="dot-control-dot" />
          Using your Mac
          <kbd>⌥Esc</kbd>
          <span className="dot-control-stop">Stop</span>
        </button>
      )}
      {!bar && working && taskProject && !open && !controlling && (
        <div className="dot-tag" data-solid>
          <Mark project={taskProject} size={13} />
          {taskProject.name}
        </div>
      )}
      {!bar && unseen && !open && <div className="dot-badge">1</div>}
      {/* What it is and how to call it, on hover, as in the mockup. */}
      {!bar && !open && !working && !controlling && (
        <div className="dot-hint" aria-hidden>
          Ask Superagent{hotkey && <kbd>{hotkey}</kbd>}
        </div>
      )}
      {!bar && (
        <button
          className={`dot-tile dot-${state}`}
          data-solid
          aria-label="Superagent"
          title={open ? 'Close' : `Ask Superagent${hotkey ? `  ${hotkey}` : ''}`}
          // A button and nothing else: it stays in its corner, not dragged about.
          onClick={() => (open ? hide() : show())}
        >
          <span className="dot-core" />
        </button>
      )}
    </div>
  )
}

/**
 * The answer in the panel, arriving the way a reply does in the chat: at an
 * even pace, each new word coming in (lib/stream-words.ts).
 */
function DotAnswer({
  text,
  working,
  disabled,
  onPick
}: {
  text: string
  working: boolean
  disabled: boolean
  onPick: (said: string) => void
}): React.JSX.Element {
  const { text: said, arriving } = useArrivingText(text, working)
  return (
    <>
      {splitAssistant(said).map((seg, i) =>
        'md' in seg ? (
          <Markdown key={i} text={seg.md} streaming={working || arriving} arriving={arriving} />
        ) : (
          // The agent asking you to choose: buttons, as in the chat, not the
          // block of JSON it is written as. A pick is your next message in
          // the conversation.
          <Choices key={i} spec={seg.ask} disabled={disabled} onPick={onPick} />
        )
      )}
    </>
  )
}
