import { useCallback, useEffect, useRef, useState } from 'react'
import type { PermissionAnswer, PermissionCard } from '../../../main/site-permissions'
import type { DownloadAct } from '../../../main/page-downloads'
import { downloadLine, type DownloadRow } from '../../../shared/page-downloads'
import { loginIn } from '../../../shared/bare-address'
import { interpretOmnibox, SEARCH } from '../lib/omnibox'
import { keepWords, lastWords } from '../lib/find-words'
import { Answers } from './Answers'
import './browser-bars.css'

/**
 * The bars between a page's toolbar and the page: a question from the site, its downloads, find in page.
 * They push the page down: a page is a native view, so nothing can be drawn over it, and it cannot draw over
 * these. What only the person may answer is marked `data-agent-off` (lib/agent-guard.ts).
 */
export function BrowserBars({
  paneId,
  visible,
  closed
}: {
  paneId: string
  visible: boolean
  /** Agents are shut out: a site opened with a browser sign-in, or a page that came from one. */
  closed?: 'site' | 'page'
}): React.JSX.Element {
  return (
    <>
      {closed && <ClosedBar site={closed === 'site'} />}
      <PermissionBar paneId={paneId} />
      <DownloadRows paneId={paneId} />
      <FindBar paneId={paneId} visible={visible} />
    </>
  )
}

/** What such a sign-in costs, for as long as it does: a page left open in one project pauses the others. */
function ClosedBar({ site }: { site: boolean }): React.JSX.Element {
  return (
    <div className="browser-bar" role="status">
      <div className="browser-bar-words">
        <strong>
          {site ? 'Agents can’t see this site until Superagent restarts' : 'Agents can’t see this page'}
        </strong>
        <span>
          {site
            ? 'You opened it with a browser sign-in. Opened in another chat, its pages may still show agents what the site saved.'
            : 'You came here from a site you opened with a browser sign-in, or this page loads something from one.'}{' '}
          Until you close or leave this page, this chat’s agent can’t use its browser and computer use is paused in every chat.
        </span>
      </div>
    </div>
  )
}

/**
 * What was typed may be a name and password: it went nowhere, and the person says what it is. Never told to type
 * it another way: `http://joe:12345/pw@host` is an address with the password in its path, saved and shown to agents.
 */
export function HeldSearch({
  typed,
  onGo,
  onClose
}: {
  typed: string
  onGo: (address: string) => void
  onClose: () => void
}): React.JSX.Element | null {
  const to = interpretOmnibox(typed)
  if (!to) return null
  const login = loginIn(typed)
  const search = to.target.startsWith(SEARCH)
  const site = login && new URL(login)
  return (
    <div className="browser-bar ask" role="alert" data-agent-off>
      <div className="browser-bar-words">
        <strong>Not {search ? 'searched' : 'opened'}: this looks like a name and password</strong>
        <span>
          {site
            ? `Sign In uses them on ${site.protocol === 'http:' ? `http://${site.host} (not encrypted)` : site.host} and doesn’t save them.`
            : 'It wasn’t sent anywhere.'}{' '}
          {search ? 'Searching' : 'Opening'} anyway keeps the words in your history.
        </span>
      </div>
      <div className="browser-bar-acts">
        {login && <button onClick={() => onGo(login)}>Sign In</button>}
        <button onClick={() => onGo(to.target)}>{search ? 'Search Google Anyway' : 'Open Anyway'}</button>
        <Close label="Close" onClick={onClose} />
      </div>
    </div>
  )
}

/** Main's word on something of this pane's: what it is now, then each change. */
function useFromMain<T>(
  paneId: string,
  first: T,
  now: (id: string) => Promise<T>,
  on: (id: string, cb: (v: T) => void) => () => void
): T {
  const [value, setValue] = useState(first)
  useEffect(() => {
    let told = false
    const off = on(paneId, (v) => {
      told = true
      setValue(v)
    })
    void now(paneId).then((v) => {
      if (!told) setValue(v)
    })
    return () => {
      told = true
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId])
  return value
}

function PermissionBar({ paneId }: { paneId: string }): React.JSX.Element | null {
  const card = useFromMain<PermissionCard | null>(
    paneId,
    null,
    window.cove.browserPermissionNow,
    window.cove.onBrowserPermission
  )
  if (!card) return null
  const say = (a: PermissionAnswer): void => void window.cove.browserPermissionAnswer(card.id, a)
  return (
    <div
      className="browser-bar ask"
      role="alertdialog"
      aria-label={card.title}
      data-agent-off
      data-agent-pending
      key={card.id}
    >
      <div className="browser-bar-words">
        <strong>{card.title}</strong>
        {card.detail && <span>{card.detail}</span>}
      </div>
      <div className="browser-bar-acts">
        <Answers
          apart={false}
          no={
            <>
              {card.remember && <Close label="Not now" onClick={() => say('close')} />}
              <button onClick={() => say(card.remember ? 'block' : 'close')}>Don’t Allow</button>
            </>
          }
          wider={card.remember && <button onClick={() => say('allow')}>Always Allow</button>}
          yes={<button onClick={() => say('once')}>{card.remember ? 'Only This Time' : 'Allow'}</button>}
        />
      </div>
    </div>
  )
}

function DownloadRows({ paneId }: { paneId: string }): React.JSX.Element | null {
  const rows = useFromMain<DownloadRow[]>(
    paneId,
    [],
    window.cove.browserDownloadsNow,
    window.cove.onBrowserDownloads
  )
  if (!rows.length) return null
  return (
    <div className="browser-downloads" data-agent-off aria-label="Downloads">
      {rows.map((d) => (
        <Download key={d.id} row={d} />
      ))}
    </div>
  )
}

function Download({ row: d }: { row: DownloadRow }): React.JSX.Element {
  const act = (a: DownloadAct): void => void window.cove.browserDownloadAct(d.id, a)
  const asks = d.state === 'ask'
  const moving = d.state === 'going' || d.state === 'paused'
  return (
    <div
      className={`browser-bar download ${d.state}${d.risky ? ' risky' : ''}`}
      {...(asks ? { 'data-agent-pending': '' } : {})}
    >
      <div className="browser-bar-words">
        {!asks && <strong title={d.name}>{d.name}</strong>}
        <span role={asks ? 'alert' : undefined}>{downloadLine(d)}</span>
        {moving && d.total > 0 && (
          <progress value={d.got} max={d.total} aria-label={`${d.name}, downloading`} />
        )}
      </div>
      <div className="browser-bar-acts">
        {asks && <button onClick={() => act('cancel')}>Don’t Save</button>}
        {asks && <button onClick={() => act('keep')}>{d.risky ? 'Keep' : 'Save'}</button>}
        {d.state === 'going' && <button onClick={() => act('pause')}>Pause</button>}
        {d.state === 'paused' && <button onClick={() => act('resume')}>Resume</button>}
        {moving && <button onClick={() => act('cancel')}>Cancel</button>}
        {d.state === 'done' && !d.risky && !d.unmarked && <button onClick={() => act('open')}>Open</button>}
        {d.state === 'done' && <button onClick={() => act('show')}>Show in Finder</button>}
        {(d.state === 'done' || d.state === 'failed') && (
          <Close label="Hide" onClick={() => act('hide')} />
        )}
      </div>
    </div>
  )
}

function FindBar({
  paneId,
  visible
}: {
  paneId: string
  visible: boolean
}): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [found, setFound] = useState<{ at: number; of: number } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  /** Each ⌘F puts the keyboard back in the field, its words selected. */
  const [asked, setAsked] = useState(0)
  useEffect(() => {
    if (!asked) return
    input.current?.focus()
    input.current?.select()
  }, [asked])

  const look = useCallback(
    (words: string, back = false, next = false): void => {
      if (!words) setFound(null)
      window.cove.browserFind(paneId, words, back, next)
    },
    [paneId]
  )
  const start = useCallback((): void => {
    setOpen(true)
    const words = lastWords(paneId)
    setText(words)
    // The page has the keyboard; the field cannot take it from inside the window.
    window.cove.browserFocusShell?.()
    setAsked((n) => n + 1)
    if (words) look(words)
  }, [look, paneId])
  const step = (back: boolean): void => {
    if (!open) start()
    else if (text) look(text, back, true)
  }
  const close = (): void => {
    setOpen(false)
    setFound(null)
    window.cove.browserFindStop(paneId)
  }

  useEffect(() => window.cove.onBrowserFound(paneId, setFound), [paneId])
  useEffect(() =>
    window.cove.onBrowserKey(paneId, (key) => {
      if (key === 'find') start()
      else step(key === 'find-prev')
    })
  )
  // A new page has none of the marks: the count must not be the old page's.
  const url = useRef('')
  useEffect(
    () =>
      window.cove.onBrowserState(paneId, (s) => {
        if (s.url === url.current) return
        url.current = s.url
        setFound(null)
      }),
    [paneId]
  )
  // The same keys while the toolbar or the bar itself has the keyboard.
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent): void => {
      const pane = bar.current?.closest('.browser-pane') ?? null
      if (!pane?.contains(e.target as Node) || !(e.metaKey || e.ctrlKey) || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 'f' && !e.shiftKey) start()
      else if (key === 'g') step(e.shiftKey)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  return (
    <div ref={bar} className={open ? 'browser-bar find' : undefined} role={open ? 'search' : undefined}>
      {open && (
        <>
          <input
            ref={input}
            value={text}
            placeholder="Find in page"
            aria-label="Find in page"
            spellCheck={false}
            maxLength={1000}
            onChange={(e) => {
              keepWords(paneId, e.target.value)
              setText(e.target.value)
              look(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') step(e.shiftKey)
              else if (e.key === 'Escape') {
                e.stopPropagation()
                close()
              } else return
              e.preventDefault()
            }}
          />
          <span className={`browser-find-count${found?.of === 0 ? ' none' : ''}`} aria-live="polite">
            {!text || !found ? '' : found.of ? `${found.at} of ${found.of}` : 'Not found'}
          </span>
          <div className="browser-bar-acts">
            <button
              className="icon"
              aria-label="Previous match"
              title="Previous match (⇧⌘G)"
              disabled={!found?.of}
              onClick={() => step(true)}
            >
              <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden>
                <path d="M2.5 7.5 6 4l3.5 3.5" />
              </svg>
            </button>
            <button
              className="icon"
              aria-label="Next match"
              title="Next match (⌘G)"
              disabled={!found?.of}
              onClick={() => step(false)}
            >
              <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden>
                <path d="M2.5 4.5 6 8l3.5-3.5" />
              </svg>
            </button>
            <Close label="Close find" onClick={close} />
          </div>
        </>
      )}
    </div>
  )
}

function Close({ label, onClick }: { label: string; onClick: () => void }): React.JSX.Element {
  return (
    <button className="icon" aria-label={label} title={label} onClick={onClick}>
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden>
        <path d="M3 3l6 6M9 3l-6 6" />
      </svg>
    </button>
  )
}
