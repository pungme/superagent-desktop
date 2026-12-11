import { ProviderLogo } from './ProviderLogo'
import { THIS_COMPUTER } from '../lib/platform'
import {
  AGENT_PROVIDERS,
  PROVIDER_PRODUCT,
  type AgentProvider
} from '../../../shared/agent-provider'

export type ExampleFocus = 'agents' | 'conductor'

/**
 * Setting up's one picture: a small drawing of Superagent that stays on screen, the same element,
 * through every step. A step does not swap it; it lights up the part the step is about (the
 * agents on this Mac, then the Conductor and the agents it starts) and dims the rest.
 * The agents part shows what this Mac really has.
 */
export function OnboardingExample({
  focus,
  connected
}: {
  focus: ExampleFocus
  /** Which agents are signed in here; null while still checking. */
  connected: Record<AgentProvider, boolean> | null
}): React.JSX.Element {
  return (
    <div className="obx" data-focus={focus} data-testid="onboarding-example" aria-hidden="true">
      <div className="obx-top">
        <span className="obx-tl r" />
        <span className="obx-tl y" />
        <span className="obx-tl g" />
        <span className="obx-title">Superagent</span>
      </div>
      <div className="obx-part obx-agents" data-part="agents">
        <div className="obx-label">Agents on {THIS_COMPUTER}</div>
        {AGENT_PROVIDERS.map((p) => {
          const on = connected?.[p]
          return (
            <div key={p} className="obx-agent">
              <span className="obx-logo">
                <ProviderLogo provider={p} size={13} />
              </span>
              <span className="obx-name">
                {PROVIDER_PRODUCT[p]}
                {p === 'antigravity' && <small> · Gemini</small>}
              </span>
              <span
                className={`obx-dot ${on ? 'on' : connected ? 'off' : 'wait'}`}
                title={on ? 'Connected' : 'Not connected'}
              />
            </div>
          )
        })}
      </div>
      <div className="obx-part obx-conductor" data-part="conductor">
        <div className="obx-label">Conductor</div>
        <div className="obx-goal">Launch the pricing page with euro checkout</div>
        <div className="obx-cards">
          <div className="obx-card ask" style={{ '--i': 0 } as React.CSSProperties}>
            <b>Checkout in euros</b>
            <span className="obx-pill ask">Needs you</span>
          </div>
          <div className="obx-card" style={{ '--i': 1 } as React.CSSProperties}>
            <b>Pricing page copy</b>
            <span className="obx-pill">Working</span>
          </div>
          <div className="obx-card" style={{ '--i': 2 } as React.CSSProperties}>
            <b>Launch checks</b>
            <span className="obx-pill">Working</span>
          </div>
        </div>
      </div>
    </div>
  )
}
