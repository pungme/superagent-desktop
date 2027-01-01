import { hintOf, tipOf, type ApprovalAction } from '../lib/approval-keys'
import { Answers } from './Answers'
import './permission-buttons.css'

/**
 * The answer to an agent's permission request, the same wherever the request shows: Deny on the left, Allow on
 * the right (Answers.tsx; a quieter extra stands before Allow), the same pills, and the key on each button where
 * the keys answer that request (lib/approval-keys.ts). The Conductor's strip above Main's message box, the
 * agent's card, and a chat's own request card (a normal chat, or the agent opened beside Main) all draw this one.
 * Wording is macOS's: Allow / Deny (2026-12-01: the strip said Approve while the card said Allow).
 */
export function PermissionButtons({
  onAllow,
  onDeny,
  onInspect,
  keys = false,
  keysLive = true,
  compact = false,
  extra,
  openOnly = false,
  testid = 'perm'
}: {
  onAllow: () => void
  onDeny: () => void
  /** Open the agent that asks. Left out where you already are in it. */
  onInspect?: () => void
  /** Show the key hints: only where the keys answer THIS request. */
  keys?: boolean
  /**
   * The keys answer it right now (this chat has the keyboard). When not, the hints stay, faded:
   * taking them away would change the buttons' width under the pointer, and the first click into an
   * opened agent (which gives it the keyboard) landed beside its button and did nothing.
   */
  keysLive?: boolean
  compact?: boolean
  /** One more, quieter, answer before Allow (a chat's "Allow for this turn"). */
  extra?: React.ReactNode
  /** The answer needs the agent's own card (a key): one button that goes there. */
  openOnly?: boolean
  testid?: string
}): React.JSX.Element {
  const kbd = (a: ApprovalAction): React.ReactNode => (keys ? <kbd>{hintOf(a)}</kbd> : null)
  if (openOnly)
    return (
      <span
        className={`perm-btns${compact ? ' compact' : ''}`}
        data-testid={`${testid}-buttons`}
        data-agent-off=""
        data-agent-pending=""
      >
        <button
          type="button"
          className="perm-allow"
          onClick={(e) => {
            e.stopPropagation()
            onInspect?.()
          }}
          data-testid={`${testid}-open`}
        >
          Open
        </button>
      </span>
    )
  return (
    <span
      className={`perm-btns answers${compact ? ' compact' : ''}${keys && !keysLive ? ' keys-off' : ''}`}
      data-testid={`${testid}-buttons`}
      data-agent-off=""
      data-agent-pending=""
    >
      <Answers
        no={
          <button
            type="button"
            className="perm-deny"
            title={keys ? tipOf('Deny', 'deny') : 'Deny'}
            onClick={(e) => {
              e.stopPropagation()
              onDeny()
            }}
            data-testid={`${testid}-deny`}
          >
            Deny {kbd('deny')}
          </button>
        }
        wider={
          <>
            {onInspect && (
              <button
                type="button"
                className="perm-inspect"
                title={keys ? tipOf('Open this agent', 'inspect') : 'Open this agent'}
                onClick={(e) => {
                  e.stopPropagation()
                  onInspect()
                }}
                data-testid={`${testid}-inspect`}
              >
                Inspect {kbd('inspect')}
              </button>
            )}
            {extra}
          </>
        }
        yes={
          <button
            type="button"
            className="perm-allow"
            title={keys ? tipOf('Allow', 'approve') : 'Allow'}
            onClick={(e) => {
              e.stopPropagation()
              onAllow()
            }}
            data-testid={`${testid}-approve`}
          >
            Allow {kbd('approve')}
          </button>
        }
      />
    </span>
  )
}
