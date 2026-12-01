import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../state'
import { openConductor } from '../lib/open-conductor'
import {
  addFolderProject,
  askStartConductor,
  folderProjects,
  type ProjectLite
} from '../lib/start-surface'
import { ConductorGlyph, ConductorPicture, ConductorWords } from './ConductorIntro'
import './start-screen.css'

/** Example starts: a chip puts its words in the box, to send as they are or to change first. */
const STARTERS: { label: string; prompt: string }[] = [
  {
    label: 'Fix a bug in my app',
    prompt:
      'Help me fix a bug in my app. Ask me which folder it is in and what goes wrong, then find the cause and fix it.'
  },
  {
    label: 'Build a landing page',
    prompt:
      'Build me a simple landing page. Ask me what it is for, then make it and show it to me in the browser.'
  },
  {
    label: 'Research a topic',
    prompt:
      'Help me research a topic. Ask me what it is, then search the web and give me a short, sourced summary.'
  },
  {
    label: 'Plan my week',
    prompt:
      'Help me plan my week. Ask what matters most to me, then turn it into a short day-by-day plan.'
  }
]

const MAX_BOX = 220

/**
 * The start surface: what shows when nothing is open (a new person's first screen, or someone
 * with projects who has none on screen). One calm place to begin: ask anything (a chat starts at
 * once, no folder needed), pick a folder to work on (added here, then offered a Conductor or a
 * chat in it), or start a Conductor, introduced with the landing's line.
 */
export function StartScreen({
  onChat
}: {
  /** A new chat (in Chats) that is sent `prompt` as its first message. */
  onChat: (prompt: string) => void
}): React.JSX.Element {
  const tree = useStore((s) => s.tree)
  const projects = useMemo(() => folderProjects(tree), [tree])
  const [text, setText] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  const [added, setAdded] = useState<ProjectLite | null>(null)
  const [picking, setPicking] = useState(false)
  const [pickError, setPickError] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const [withConductor, setWithConductor] = useState<Set<string>>(new Set())

  useEffect(() => {
    box.current?.focus()
  }, [])
  useEffect(() => {
    let alive = true
    void window.cove
      .conductorOverview()
      .then((r) => alive && setWithConductor(new Set(r.map((x) => x.workspaceId))))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [tree])
  // The box grows with what is typed, up to a few lines, then scrolls.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, MAX_BOX)}px`
  }, [text])

  const send = (): void => {
    const t = text.trim()
    if (!t) return
    setText('')
    onChat(t)
  }

  const pick = async (): Promise<ProjectLite | null> => {
    if (picking) return null
    setPicking(true)
    setPickError('')
    try {
      const p = await addFolderProject()
      if (p) {
        setAdded(p)
        setChosen(p.id)
      }
      return p
    } catch {
      setPickError('That folder could not be added. Try another one.')
      return null
    } finally {
      setPicking(false)
    }
  }

  // The project the Conductor card is about: the one just added, else the one picked in its menu,
  // else the first project.
  const target =
    projects.find((p) => p.id === chosen) ??
    (added && projects.find((p) => p.id === added.id)) ??
    projects[0] ??
    null
  const recent = projects.filter((p) => p.id !== added?.id).slice(0, 4)

  return (
    <div className="empty-state ss" data-testid="start-screen">
      <div className="ss-wrap">
        <h1 className="ss-title">What do you want to get done?</h1>

        <form
          className="ss-ask"
          onSubmit={(e) => {
            e.preventDefault()
            send()
          }}
        >
          <textarea
            ref={box}
            className="ss-box"
            data-testid="start-ask"
            rows={2}
            value={text}
            placeholder="Ask anything…"
            aria-label="Ask anything"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send()
              }
            }}
          />
          <div className="ss-ask-foot">
            <span className="ss-ask-note">
              Starts a chat. It can read and write files, browse and run things on your Mac.
            </span>
            <button
              type="submit"
              className="ss-send"
              disabled={!text.trim()}
              aria-label="Start the chat"
              title="Start the chat (Return)"
              data-testid="start-send"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M8 13V3.5M3.8 7.6 8 3.4l4.2 4.2"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          </div>
        </form>

        <div className="ss-chips" role="list" aria-label="Examples">
          {STARTERS.map((s) => (
            <button
              key={s.label}
              role="listitem"
              className="ss-chip"
              onClick={() => {
                setText(s.prompt)
                requestAnimationFrame(() => {
                  const el = box.current
                  if (!el) return
                  el.focus()
                  el.setSelectionRange(el.value.length, el.value.length)
                })
              }}
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="ss-cards">
          <section className="ss-card ss-folder" data-testid="start-folder">
            <div className="ss-card-icon" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 20 20">
                <path
                  d="M2.8 5.6c0-.9.7-1.6 1.6-1.6h3.3l1.7 1.8h6.2c.9 0 1.6.7 1.6 1.6v7c0 .9-.7 1.6-1.6 1.6H4.4c-.9 0-1.6-.7-1.6-1.6z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <h2>Pick a folder to work on</h2>
            <p>An app, a site, any project: agents read it, change it and run it.</p>
            {added && (
              <div className="ss-added" role="status" data-testid="start-added">
                <span className="ss-check" aria-hidden="true">
                  <svg width="12" height="12" viewBox="0 0 16 16">
                    <path
                      d="M3.5 8.4l3 3 6-6.6"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </span>
                <span className="ss-added-name">{added.name}</span> added
                <button
                  className="ss-link"
                  onClick={() => useStore.getState().setActive(added.id)}
                  data-testid="start-open-added"
                >
                  Open it
                </button>
              </div>
            )}
            {recent.length > 0 && (
              <ul className="ss-recent" aria-label="Your projects">
                {recent.map((p) => (
                  <li key={p.id}>
                    <button onClick={() => useStore.getState().setActive(p.id)}>
                      <span className="ss-recent-dot" aria-hidden="true" />
                      {p.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="ss-card-actions">
              <button
                className="ss-btn"
                onClick={() => void pick()}
                disabled={picking}
                data-testid="start-pick"
              >
                {picking
                  ? 'Choosing…'
                  : added || projects.length
                    ? 'Another folder…'
                    : 'Choose a folder…'}
              </button>
            </div>
            {pickError && <p className="ss-err">{pickError}</p>}
          </section>

          <section className="ss-card ss-conductor" data-testid="start-conductor-card">
            <div className="ss-conductor-text">
              <span className="ss-kicker">
                <ConductorGlyph size={12} /> Conductor
              </span>
              <ConductorWords small />
              <div className="ss-card-actions">
                {target ? (
                  withConductor.has(target.id) ? (
                    <button
                      className="ss-btn primary"
                      onClick={() => void openConductor(target.id)}
                      data-testid="start-open-conductor"
                    >
                      Open the Conductor
                    </button>
                  ) : (
                    <button
                      className="ss-btn primary"
                      onClick={() => askStartConductor(target.id)}
                      data-testid="start-conductor-go"
                    >
                      Start Conductor
                    </button>
                  )
                ) : (
                  <button
                    className="ss-btn primary"
                    onClick={() =>
                      void pick().then((p) => {
                        if (p) askStartConductor(p.id)
                      })
                    }
                    disabled={picking}
                    data-testid="start-conductor-pick"
                  >
                    Pick a folder to start
                  </button>
                )}
                {target && projects.length > 1 ? (
                  <label className="ss-for">
                    <span>for</span>
                    <select
                      value={target.id}
                      onChange={(e) => setChosen(e.target.value)}
                      aria-label="Project for the Conductor"
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : target ? (
                  <span className="ss-for">for {target.name}</span>
                ) : (
                  <span className="ss-for muted">It works in a project folder.</span>
                )}
              </div>
            </div>
            <ConductorPicture compact />
          </section>
        </div>
      </div>
    </div>
  )
}
