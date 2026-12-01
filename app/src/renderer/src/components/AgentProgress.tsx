import {
  progressLabel,
  progressTitle,
  progressWords,
  type AgentProgress
} from '../../../shared/agent-progress'
import './agent-progress.css'

/**
 * An agent's estimated progress (shared/agent-progress.ts): a thin bar along the bottom edge of a
 * card or the opened agent's header, and a ring around a fleet chip. Nothing when there is no
 * honest number. Moves by CSS transition only when the number changes: no timers.
 */

function tone(p: AgentProgress): string {
  if (p.detail === 'done') return 'done'
  if (p.needsYou) return 'ask'
  return p.approx ? 'approx' : 'sure'
}

/** The thin bar; its parent must be position: relative (it fills the parent's rounded edge). */
export function ProgressEdge({
  progress
}: {
  progress: AgentProgress | undefined
}): React.JSX.Element | null {
  if (!progress) return null
  return (
    <i className="ap-edge" aria-hidden="true">
      <i
        className={`ap-fill ${tone(progress)}`}
        data-testid="agent-progress-bar"
        data-pct={progress.pct}
        style={{ width: `${progress.pct}%` }}
      />
    </i>
  )
}

/** "56%" / "~30%" for a meta line, with what it is based on as its tooltip. */
export function ProgressText({
  progress,
  words = false
}: {
  progress: AgentProgress | undefined
  /** "56% done" rather than "56%". */
  words?: boolean
}): React.JSX.Element | null {
  if (!progress) return null
  return (
    <span
      className={`ap-text ${tone(progress)}`}
      data-testid="agent-progress"
      title={progressTitle(progress)}
    >
      {/* The card's pill already says Needs you: the number does not repeat it. */}
      {words ? progressWords({ ...progress, needsYou: undefined }) : progressLabel(progress)}
    </span>
  )
}

/** The ring around a fleet chip (a rounded square, like the chip). */
export function ProgressRing({
  progress
}: {
  progress: AgentProgress | undefined
}): React.JSX.Element | null {
  if (!progress) return null
  return (
    <svg className={`ap-ring ${tone(progress)}`} viewBox="0 0 34 34" aria-hidden="true">
      <rect className="ap-ring-bg" x="1" y="1" width="32" height="32" rx="11" pathLength={100} />
      <rect
        className="ap-ring-fg"
        data-testid="agent-progress-ring"
        data-pct={progress.pct}
        x="1"
        y="1"
        width="32"
        height="32"
        rx="11"
        pathLength={100}
        strokeDasharray={`${progress.pct} 100`}
      />
    </svg>
  )
}

/**
 * The card's one progress mark: a short thin bar with its number right beside it ("▬▬▭ 78%").
 * On a Conductor card this replaces both the bar along the bottom edge and the "~78%" in the
 * meta line (2026-11-29: "just show a bar with a percentage there"). A guess is fainter; that it
 * is a guess, and what it is based on, is the tooltip.
 */
/**
 * A card's status pill that is also its progress meter (2026-12-01, "the progress bar should show
 * in the same width for every list"): one width on every card, the state's word on the left, the
 * number on the right, and its tint filling from the left up to the number. It replaces the short
 * bar between the title and the pill, whose length followed the room the title and the pill's
 * words left. The full state ("Working · 2 background tasks running") and how the number was
 * reached are its tooltip. Spans only: `.cr-pill i` is the pulsing state dot (agent-cards.css).
 */
export function ProgressPill({
  progress,
  word,
  group,
  title
}: {
  progress: AgentProgress
  /** The state's one word: Working, Needs you, Waiting. */
  word: string
  /** The card's group key, for the pill's colour (`.cd-pill.<group>`). */
  group: string
  /** The full state line, before the progress words in the tooltip. */
  title: string
}): React.JSX.Element {
  return (
    <span
      className={`cd-pill cr-pill cr-meter ${group} ${tone(progress)}`}
      data-testid="conductor-pill"
      title={[title, progressTitle(progress)].filter(Boolean).join('\n')}
    >
      <span
        className="cr-meter-fill"
        aria-hidden="true"
        data-testid="agent-progress-bar"
        data-pct={progress.pct}
        style={{ width: `${progress.pct}%` }}
      />
      <span className="cr-meter-w">{word}</span>
      <span className="cr-meter-n" data-testid="agent-progress">
        {progress.pct}%
      </span>
    </span>
  )
}

export function ProgressInline({
  progress
}: {
  progress: AgentProgress | undefined
}): React.JSX.Element | null {
  if (!progress) return null
  return (
    <span
      className={`ap-inline ${tone(progress)}`}
      data-testid="agent-progress"
      title={progressTitle(progress)}
    >
      <i className="ap-inline-bar" aria-hidden="true">
        <i
          data-testid="agent-progress-bar"
          data-pct={progress.pct}
          style={{ width: `${progress.pct}%` }}
        />
      </i>
      <span className="ap-inline-n">{progress.pct}%</span>
    </span>
  )
}
