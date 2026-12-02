import { useEffect, useState } from 'react'
import {
  iconOfferLine,
  suggestIcons,
  type IconOption
} from '../../../shared/project-icon-suggest'
import { renderIconPng } from '../lib/icon-render'
import { applyProjectIcon } from '../hooks/useProjectIcon'
import './conductor-icon-offer.css'

interface Offer {
  name: string
  path: string
  options: { opt: IconOption; png: string }[]
}

/**
 * In Main's chat, above its message box: the Conductor offers an icon for a project that only has
 * the generic folder. Three finished square icons made from what the person works on there (name,
 * README / CLAUDE.md, recent chat titles; shared/project-icon-suggest.ts), drawn here and stored
 * like an icon the person picked, plus Skip. Offered once per project: a pick or Skip is remembered
 * (main, kv `iconOffer:<id>`), and an icon the person already set is never replaced.
 */
export function ConductorIconOffer({
  workspaceId,
  active
}: {
  workspaceId: string
  /** This chat is a Main. */
  active: boolean
}): React.JSX.Element | null {
  const [offer, setOffer] = useState<Offer | null>(null)
  useEffect(() => {
    if (!active) return
    let alive = true
    void window.cove
      .projectIconOffer(workspaceId)
      .then((o) => {
        if (!alive || !o) return
        const options = suggestIcons({ name: o.name, docs: o.docs, titles: o.titles }).map(
          (opt) => ({ opt, png: renderIconPng(opt) })
        )
        if (options.every((x) => x.png)) setOffer({ name: o.name, path: o.path, options })
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [workspaceId, active])
  if (!active || !offer) return null
  const pick = (png: string): void => {
    setOffer(null)
    void window.cove.projectIconOfferPick(workspaceId, png).then((ok) => {
      if (ok) applyProjectIcon(workspaceId, offer.path, png)
    })
  }
  const skip = (): void => {
    setOffer(null)
    void window.cove.projectIconOfferSkip(workspaceId)
  }
  return (
    <div className="cio" role="group" aria-label="Icon for this project" data-testid="icon-offer">
      <div className="cio-line">{iconOfferLine(offer.name)}</div>
      <div className="cio-row">
        {offer.options.map(({ opt, png }) => (
          <button
            key={opt.id}
            className="cio-opt"
            data-testid={`icon-offer-${opt.id}`}
            onClick={() => pick(png)}
            title={`Use the ${opt.label.toLowerCase()} icon`}
          >
            <img className="cio-img" src={png} alt="" />
            <span className="cio-label">{opt.label}</span>
          </button>
        ))}
        <button className="cio-skip" data-testid="icon-offer-skip" onClick={skip}>
          Skip
        </button>
      </div>
    </div>
  )
}
