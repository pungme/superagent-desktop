import './mac-load.css'
import { useEffect, useState } from 'react'
import type { MacLoad } from '../../../shared/heavy-jobs'
import { visiblePoll } from '../lib/sight'

/**
 * The Conductor view's small "Mac load" line: how busy the Mac is, how much of it is Superagent, and
 * how many agents hold or wait for a build slot. Asked every 5 s while the window can be seen (an OS
 * call in main, no process started); nothing while it is hidden.
 */
export function MacLoadLine({
  titleOf
}: {
  titleOf?: (chatId: string) => string
}): React.JSX.Element | null {
  const [m, setM] = useState<MacLoad | null>(null)
  useEffect(() => {
    let alive = true
    const load = (): void => {
      void window.cove
        .governorLoad?.()
        .then((v) => alive && setM(v))
        .catch(() => undefined)
    }
    load()
    const stop = visiblePoll(load, 5000)
    return () => {
      alive = false
      stop()
    }
  }, [])
  if (!m) return null
  const names = (ids: string[]): string =>
    ids
      .map((id) => titleOf?.(id))
      .filter(Boolean)
      .join(', ')
  const running = m.heavy.length
  const waiting = m.waiting.length
  return (
    <p className={`mac-load${m.high ? ' high' : ''}`} data-testid="mac-load">
      <i aria-hidden="true" />
      <span
        title={`Load average ${m.load1} on ${m.cores} cores${m.high ? ': busy, heavy jobs run one at a time' : ''}`}
      >
        Mac {m.cpu}% CPU · load {m.load1}
        {m.high ? (m.holdingBack ? ' (busy: holding back)' : ' (busy)') : ''}
      </span>
      <span title="Superagent's own processes (main, windows, GPU), as Activity Monitor counts them">
        Superagent {m.superagentCpu}%
      </span>
      <span
        title={
          running || waiting
            ? `Running: ${names(m.heavy.map((h) => h.chatId)) || running}${waiting ? `. Waiting: ${names(m.waiting.map((h) => h.chatId)) || waiting}` : ''}`
            : m.slots == null
              ? 'No limit on builds and test suites at once (Settings → Advanced)'
              : `Up to ${m.slots} builds or test suites at once${m.holdingBack ? ' (one while the Mac is busy)' : ''}`
        }
      >
        {m.slots == null ? `${running} heavy jobs, no limit` : `${running}/${m.slots} build slots`}
        {waiting ? `, ${waiting} waiting` : ''}
      </span>
    </p>
  )
}
