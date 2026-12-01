import { useEffect, useRef, useState } from 'react'
import loopUrl from '../assets/onboarding/conductor-loop.webm'
import stillUrl from '../assets/onboarding/conductor-still.jpg'
import { CONDUCTOR_HEADLINE, CONDUCTOR_LINES } from '../lib/start-surface'
import './conductor-intro.css'

/**
 * The Conductor, shown: a short silent loop of the real app (a goal typed, ten agents starting,
 * one asking a question), with its last frame as the still. Reduced motion, or a video that cannot
 * play, gets the still. Pauses when it is off screen.
 */
export function ConductorPicture({ compact = false }: { compact?: boolean }): React.JSX.Element {
  const ref = useRef<HTMLVideoElement>(null)
  const [still, setStill] = useState(
    () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  )
  useEffect(() => {
    const v = ref.current
    if (!v || still) return
    const io = new IntersectionObserver(([e]) => {
      if (e?.isIntersecting) void v.play().catch(() => setStill(true))
      else v.pause()
    })
    io.observe(v)
    return () => io.disconnect()
  }, [still])
  return (
    <div className={`ci-picture${compact ? ' compact' : ''}`} aria-hidden="true">
      {still ? (
        <img src={stillUrl} alt="" draggable={false} />
      ) : (
        <video
          ref={ref}
          src={loopUrl}
          poster={stillUrl}
          muted
          loop
          playsInline
          autoPlay
          onError={() => setStill(true)}
        />
      )}
    </div>
  )
}

/** The headline and the three lines, used by setting up and the start surface. */
export function ConductorWords({
  small = false,
  title = false
}: {
  small?: boolean
  /** The page's own title (setting up): an h1. */
  title?: boolean
}): React.JSX.Element {
  const Head = title ? 'h1' : 'h2'
  return (
    <div className={`ci-words${small ? ' small' : ''}`}>
      <Head className="ci-head">{CONDUCTOR_HEADLINE}</Head>
      <ul className="ci-lines">
        {CONDUCTOR_LINES.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </div>
  )
}

/** The Conductor's mark: a root with three agents branching off it. */
export function ConductorGlyph({ size = 14 }: { size?: number }): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true">
      <circle cx="2.4" cy="6" r="1.7" fill="currentColor" />
      <path
        d="M4.1 6h1.4M5.5 6c0-2.6 1-3.4 3.2-3.4M5.5 6c0 2.6 1 3.4 3.2 3.4M5.5 6h3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      <circle cx="10.1" cy="2.6" r="1.1" fill="currentColor" />
      <circle cx="10.1" cy="6" r="1.1" fill="currentColor" />
      <circle cx="10.1" cy="9.4" r="1.1" fill="currentColor" />
    </svg>
  )
}
