import './mac-busy.css'
import type { ConductorLoad } from '../../../shared/conductor-load'

/**
 * "Mac busy · 3 agents waiting for a build slot": one quiet line in the Conductor's agents header and
 * under an opened agent's fleet strip. Nothing when the Mac is calm and nobody waits. It comes with the
 * Conductor's state (conductor:get), so it costs no poll of its own.
 */
export function MacBusyLine({
  load,
  compact
}: {
  load?: ConductorLoad
  compact?: boolean
}): React.JSX.Element | null {
  if (!load) return null
  return (
    <p
      className={`mac-busy${load.busy ? ' busy' : ''}${compact ? ' compact' : ''}`}
      data-testid="conductor-mac-busy"
      title={`Load ${load.load1} on ${load.cores} cores${load.busy ? ': new agents wait, builds and test suites take turns' : ''}`}
    >
      <i aria-hidden="true" />
      <span>{load.line}</span>
    </p>
  )
}
