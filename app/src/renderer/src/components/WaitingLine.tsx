import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { phaseWords, waitingLine, type PhaseInfo } from '../../../shared/turn-phase'
import { visiblePoll } from '../lib/sight'

/** Main silent this long: said as that, the line never waits for it. */
const MAIN_QUIET_MS = 3000
/** An answer within a second needs no line. */
const SHOW_AFTER_MS = 1000

const secsWords = (s: number): string => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`)

/** What the chat's agent does, asked of main once a second; undefined: main has not said for a while. */
function usePhase(chatId: string): { info: PhaseInfo | null | undefined; asked: boolean; now: number } {
  const [now, setNow] = useState(() => Date.now())
  const got = useRef<{ info: PhaseInfo | null; at: number } | null>(null)
  const began = useRef(Date.now())
  useEffect(() => {
    let off = false
    let asking = false
    got.current = null
    began.current = Date.now()
    const look = (): void => {
      setNow(Date.now())
      if (asking) return
      asking = true
      void Promise.resolve(window.cove.agentPhase?.(chatId) ?? null)
        .then((info) => {
          if (off) return
          got.current = { info, at: Date.now() }
          setNow(Date.now())
        })
        .catch(() => undefined)
        .finally(() => (asking = false))
    }
    look()
    const stop = visiblePoll(look, 1000)
    return () => {
      off = true
      stop()
    }
  }, [chatId])
  const g = got.current
  const quiet = now - (g?.at ?? began.current) > MAIN_QUIET_MS
  return { info: quiet ? undefined : g?.info, asked: !!g || quiet, now }
}

/** The person's newest message has no answer yet: what is going on, in plain words, always (shared/turn-phase.ts). */
export function WaitingLine({
  chatId,
  askedAt,
  stepShown,
  onGrow
}: {
  chatId: string
  askedAt: number
  stepShown: boolean
  /** It got taller: the chat keeps its end in view. */
  onGrow: () => void
}): React.JSX.Element | null {
  const { info, asked, now } = usePhase(chatId)
  const at = asked && now - askedAt >= SHOW_AFTER_MS ? waitingLine(info, { askedAt, now, stepShown }) : null
  const rows = (at ? 1 : 0) + (at?.why ? 1 : 0)
  useLayoutEffect(() => {
    if (rows) onGrow()
  }, [rows, onGrow])
  if (!at) return null
  return (
    <div className="easy-step-waiting easy-sent" role="status">
      <div data-testid="sent-line">
        <span>
          {at.line} · {secsWords(Math.max(0, Math.floor((now - askedAt) / 1000)))}
        </span>
      </div>
      {at.why && (
        <div className="easy-step-waiting-why" data-testid="sent-why">
          {at.why}
        </div>
      )}
    </div>
  )
}

/** Beside "Working 12s" while no step and no waiting line says what it does. */
export function PhaseNow({ chatId }: { chatId: string }): React.JSX.Element | null {
  const { info, now } = usePhase(chatId)
  const words = info && now - info.since > 2000 ? phaseWords(info, now) : null
  return words ? <span className="easy-step-now">· {words}</span> : null
}
