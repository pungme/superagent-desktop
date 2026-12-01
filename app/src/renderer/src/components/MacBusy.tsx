import './mac-busy.css'
import type { ConductorLoad } from '../../../shared/conductor-load'

/**
 * "Mac busy · 3 agents waiting for a build slot": one quiet line in the Conductor's agents header and
 * as a chip at the end of an opened agent's header line. Nothing when the Mac is calm and nobody waits. It comes with the
 * Conductor's state (conductor:get), so it costs no poll of its own.
 */
export function MacBusyLine({
  load,
  compact,
  chip
}: {
  load?: ConductorLoad
  compact?: boolean
  /** A small pill at the end of an opened agent's header line, not a line of its own. */
  chip?: boolean
}): React.JSX.Element | null {
  if (!load) return null
  const Tag = chip ? 'span' : 'p'
  return (
    <Tag
      className={`mac-busy${load.busy ? ' busy' : ''}${compact ? ' compact' : ''}${chip ? ' chip' : ''}`}
      data-testid="conductor-mac-busy"
      title={`Load ${load.load1} on ${load.cores} cores${load.busy ? ': new agents wait, builds and test suites take turns' : ''}`}
    >
      <i aria-hidden="true" />
      <span>{load.line}</span>
    </Tag>
  )
}
