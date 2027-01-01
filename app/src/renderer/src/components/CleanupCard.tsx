import { useEffect, useState } from 'react'
import { sizeText } from '../../../shared/big-items'
import type { CleanupAnswer, CleanupView } from '../../../shared/cleanup-agent'
import { usePressPause } from '../lib/press-pause'
import './cleanup-card.css'

/** The clean-up agent's mode and card, kept current. */
export function useCleanup(): [CleanupView | null] {
  const [view, setView] = useState<CleanupView | null>(null)
  useEffect(() => {
    let heard = false
    const off = window.cove.onCleanup?.((v) => {
      heard = true
      setView(v)
    })
    void window.cove.cleanupState?.().then((v) => !heard && setView(v))
    return off
  }, [])
  return [view]
}

/**
 * Above the message box of the chat with the focus: the clean-up agent's three questions. Which way it should work
 * (once), whether it may start (Ask me first), and what to do with the things only the person can decide about.
 */
export function CleanupCard({ active }: { active: boolean }): React.JSX.Element | null {
  const [view] = useCleanup()
  const [ticked, setTicked] = useState<string[]>([])
  const card = view?.card
  // Like every card of ours, what goes ahead stands on the right (Answers.tsx).
  // It comes back where a decision's buttons stood: a press meant for those must not answer it.
  const pause = usePressPause(active && card ? card.type : null)
  if (!active || !card) return null
  const answer = (a: CleanupAnswer): void => {
    setTicked([])
    void window.cove.cleanupAnswer(a)
  }
  if (card.type === 'question') {
    const picked = card.items.filter((i) => ticked.includes(i.id))
    const total = picked.filter((i) => i.kind !== 'process').reduce((n, i) => n + i.bytes, 0)
    const verb = picked.some((i) => i.kind === 'simulator') ? 'Clean up' : picked.every((i) => i.kind === 'process') ? 'Stop' : picked.some((i) => i.kind === 'process') ? 'Remove' : 'Delete'
    return (
      <div className="clean-card" role="group" aria-label="Clean-up agent" data-testid="cleanup-card" data-agent-off="" data-agent-pending="">
        <div className="clean-card-title">Can any of these go?</div>
        <ul className="clean-card-list">
          {card.items.map((i) => (
            <li key={i.id}>
              <label className="clean-card-item">
                <input
                  type="checkbox"
                  checked={ticked.includes(i.id)}
                  onChange={(e) => setTicked((t) => (e.target.checked ? [...t, i.id] : t.filter((x) => x !== i.id)))}
                />
                <span className="clean-card-text">
                  <span className="clean-card-name">{i.title}</span>
                  <span className="clean-card-what">{i.what}</span>
                  {i.detail !== i.what && <span className="clean-card-what">{i.detail}</span>}
                </span>
                <span className="clean-card-size">
                  {sizeText(i.bytes)}
                  {i.kind === 'process' ? ' memory' : ''}
                </span>
              </label>
            </li>
          ))}
        </ul>
        <div className="clean-card-row" {...pause.handlers}>
          <button className="clean-card-btn" onClick={() => answer({ type: 'question', ids: [] })}>
            Keep all
          </button>
          <button
            className="clean-card-btn primary"
            disabled={!picked.length}
            onClick={() => answer({ type: 'question', ids: picked.map((i) => i.id) })}
          >
            {picked.length ? `${verb} ${picked.length} selected${total ? ` · ${sizeText(total)}` : ''}` : 'Delete selected'}
          </button>
        </div>
      </div>
    )
  }
  return (
    <div className="clean-card" role="group" aria-label="Clean-up agent" data-testid="cleanup-card" data-agent-off="" data-agent-pending="">
      <div className="clean-card-title">
        {card.type === 'choose' ? 'Should an agent clean up from time to time?' : 'Clean up now?'}
      </div>
      <div className="clean-card-what">
        {card.why} {card.estimate}
        {card.type === 'choose' &&
          ' It removes only what is made again by itself, and asks you about everything else. With Ask me first, too, it clears the wallpaper previews and logs of unused simulators by itself. You can change this in Settings → Advanced.'}
      </div>
      <div className="clean-card-row" {...pause.handlers}>
        {card.type === 'choose' ? (
          <>
            <button className="clean-card-btn quiet" onClick={() => answer({ type: 'choose', pick: 'later' })}>
              Not now
            </button>
            <button className="clean-card-btn" onClick={() => answer({ type: 'choose', pick: 'off' })}>
              Off
            </button>
            <button className="clean-card-btn" onClick={() => answer({ type: 'choose', pick: 'ask' })}>
              Ask me first
            </button>
            <button className="clean-card-btn primary" onClick={() => answer({ type: 'choose', pick: 'auto' })}>
              Automatic
            </button>
          </>
        ) : (
          <>
            <button className="clean-card-btn" onClick={() => answer({ type: 'ask', pick: 'skip' })}>
              Skip
            </button>
            <button className="clean-card-btn primary" onClick={() => answer({ type: 'ask', pick: 'start' })}>
              Start
            </button>
          </>
        )}
      </div>
    </div>
  )
}
