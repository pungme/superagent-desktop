import { useEffect, useRef, useState } from 'react'
import { closeNewApp, sayInApp, useUserApps } from '../lib/user-apps'
import { useStore } from '../state'
import { ProviderLogo } from './ProviderLogo'
import { FieldMic } from './FieldMic'
import { AGENT_PROVIDERS, type AgentProvider } from '../../../shared/agent-provider'

const IDEAS: [string, string][] = [
  ['Read my reviews', 'Read the customer reviews I paste, put those that say the same together, and show what people love, what annoys them and what to change first.'],
  ['Prepare a trip', 'Read about the place I name and the days I give you, and lay out a plan for each day with opening times, how to get there and where you read it.'],
  ['Compare offers', 'Read the offers I give you and put them side by side: price, terms, what is missing, and what to ask each of them.']
]
const AGENT: Record<string, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Gemini' }

/** "What should your agent do?": one sentence, and an agent builds it while the person watches. */
export function NewAppSheet(): React.JSX.Element {
  const [text, setText] = useState(() => useUserApps.getState().draft)
  const [files, setFiles] = useState<{ path: string; name: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [provider, setProvider] = useState<AgentProvider>(() => useStore.getState().provider)
  const [agents, setAgents] = useState<Awaited<ReturnType<typeof window.cove.envDetect>> | null>(null)
  const [agentMenu, setAgentMenu] = useState(false)
  const agentButton = useRef<HTMLButtonElement>(null)
  const agentList = useRef<HTMLDivElement>(null)
  const making = useRef(false)
  useEffect(() => {
    if (agentMenu) {
      const menu = agentList.current
      ;(menu?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') ?? menu?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus()
    }
  }, [agentMenu])
  const closeAgentMenu = (): void => { setAgentMenu(false); agentButton.current?.focus() }
  const [detectFailed, setDetectFailed] = useState(false)
  useEffect(() => {
    let live = true
    void window.cove.envDetect().then((a) => { if (live) setAgents(a) }).catch(() => { if (live) setDetectFailed(true) })
    return () => { live = false }
  }, [])
  const enter = useStore((s) => s.enterOverlay)
  const exit = useStore((s) => s.exitOverlay)
  const box = useRef<HTMLTextAreaElement>(null)
  const pick = useRef<HTMLInputElement>(null)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    enter()
    return () => {
      exit()
      // Back to where the person was, unless the new app has the keyboard by now.
      if (!document.activeElement || document.activeElement === document.body) before?.focus?.()
    }
  }, [enter, exit])

  const make = async (): Promise<void> => {
    if (making.current || !text.trim()) return
    making.current = true
    setBusy(true)
    setError('')
    const current = await window.cove.envDetect().catch(() => null)
    if (current) setAgents(current)
    if (!current?.[provider].installed || !current[provider].loggedIn) {
      setError(!current ? `Could not check ${AGENT[provider]}. Try again.` : !current[provider].installed ? `${AGENT[provider]} is not installed.` : `Sign in to ${AGENT[provider]} in Settings → Agents, then try again.`)
      making.current = false
      setBusy(false)
      return
    }
    const brief = text.trim() + (files.length ? `\n\nAttached files:\n${files.map((f) => f.path).join('\n')}` : '')
    const made = await window.cove.userApps.make(brief, provider).catch(() => null)
    if (!made) {
      making.current = false
      setBusy(false)
      setError('It could not be started. Try again.')
      return
    }
    if (made.error) sayInApp(made.id, made.error)
    closeNewApp()
  }
  const add = (list: FileList | File[] | null): void => {
    const more = [...(list ?? [])].flatMap((f) => {
      const path = window.cove.getPathForFile(f)
      return path ? [{ path, name: f.name }] : []
    })
    setFiles((was) => [...was, ...more.filter((m) => !was.some((w) => w.path === m.path))])
  }

  return (
    <div className="sc-scrim" onMouseDown={(e) => e.target === e.currentTarget && !text.trim() && closeNewApp()}>
      <div
        ref={card}
        className="sc-modal uapp-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="uapp-ask"
        data-testid="new-app-sheet"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault()
          e.stopPropagation()
          add(e.dataTransfer.files)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            if (agentMenu) { e.preventDefault(); closeAgentMenu(); return }
            closeNewApp()
          }
          if (e.key !== 'Tab') return
          // Tab stays in the sheet.
          const all = [...card.current!.querySelectorAll<HTMLElement>('button:not(:disabled), textarea')]
          const [first, last] = [all[0], all[all.length - 1]]
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault()
            last.focus()
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault()
            first.focus()
          }
        }}
      >
        <h2 id="uapp-ask">What should your agent do?</h2>
        <div className="uapp-ask">
          <textarea
            ref={box}
            autoFocus
            rows={3}
            aria-labelledby="uapp-ask"
            placeholder="Read the reviews I paste, group the ones that say the same, and tell me what to change first."
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              void make()
            }}
          />
          {files.length > 0 && (
            <div className="uapp-files">
              {files.map((f) => (
                <span key={f.path} className="uapp-file" title={f.path}>
                  {f.name}
                  <button
                    aria-label={`Remove ${f.name}`}
                    onClick={() => setFiles((was) => was.filter((w) => w.path !== f.path))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="uapp-ask-foot">
            <button className="uapp-add" onClick={() => pick.current?.click()}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20 11.5l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.7 17.2a1.7 1.7 0 0 1-2.4-2.4l7.7-7.7" />
              </svg>
              Add a file
            </button>
            <input
              ref={pick}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                add(e.target.files)
                e.target.value = ''
                box.current?.focus()
              }}
            />
            <FieldMic field={() => box.current} setValue={setText} />
          </div>
        </div>
        <div className="uapp-ideas">
          <span>Or try</span>
          {IDEAS.map(([name, brief]) => (
            <button
              key={name}
              onClick={() => {
                setText(brief)
                box.current?.focus()
              }}
            >
              {name}
            </button>
          ))}
        </div>
        {error && (
          <p className="uapp-error" role="alert">
            {error}
          </p>
        )}
        <div className="uapp-sheet-foot">
          <div className="uapp-agent easy-control">
            <button ref={agentButton} className="easy-control-btn" aria-label="What it runs on" aria-haspopup="menu" aria-expanded={agentMenu}
              disabled={busy} onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  if (!agentMenu) setAgentMenu(true)
                  else agentList.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
                }
              }} onClick={() => setAgentMenu((v) => !v)}>
              <ProviderLogo provider={provider} size={15} />
              <span>{AGENT[provider]}</span><span aria-hidden="true">⌄</span>
            </button>
            {agentMenu && <div ref={agentList} onKeyDown={(e) => {
              if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
              e.preventDefault()
              const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
              const at = items.indexOf(document.activeElement as HTMLButtonElement)
              const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
              items[next]?.focus()
            }} className="easy-control-menu easy-control-menu-wide easy-agent-menu" role="menu" aria-label="What it runs on">
              {AGENT_PROVIDERS.map((p) => {
                const why = !agents ? (detectFailed ? 'Could not check — reopen this sheet to retry' : 'Checking…') : !agents[p].installed ? 'Not installed' : !agents[p].loggedIn ? 'Sign in in Settings → Agents' : ''
                return <button key={p} role="menuitemradio" aria-checked={provider === p} disabled={!!why}
                  className={`easy-control-item easy-agent-row${provider === p ? ' on' : ''}`}
                  onClick={() => { setProvider(p); setError(''); closeAgentMenu() }}>
                  <ProviderLogo provider={p} size={17} />
                  <span className="easy-control-item-text"><span className="easy-control-item-label">{AGENT[p]}</span>
                    <span className="easy-control-item-hint">{why || 'Builds it and does its jobs'}</span></span>
                </button>
              })}
            </div>}
          </div>
          <span className="uapp-agent-caption">builds its page while you watch</span>
          <button className="uapp-cancel" onClick={closeNewApp}>
            Cancel
          </button>
          <button className="uapp-make" disabled={busy || !text.trim()} onClick={() => void make()}>
            Make it <kbd aria-hidden="true">⏎</kbd>
          </button>
        </div>
      </div>
    </div>
  )
}
