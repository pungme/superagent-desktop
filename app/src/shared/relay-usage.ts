/**
 * Superagent Plus, as the Mac shows it. Pure, so the wording is testable and the
 * same numbers read the same here and on the phone (see RelayUsage in the iOS app).
 */

export interface RelayUsage {
  day: string
  bytes: number
  limit: number
  /** Older relays send neither: that is free. */
  tier?: 'free' | 'plus'
  /** End of the paid period, ms since epoch (Plus only). */
  until?: number
}

/**
 * Off until a Plus product exists in Stripe (and a verifier is hosted).
 * While false, nothing in the UI mentions Plus for a free machine and no Upgrade
 * button is drawn: pointing at something that cannot be bought is a dead end.
 */
export const PLUS = {
  forSale: false,
  /** Where the Plus verifier runs; empty until it is deployed. */
  verifierUrl: ''
}

export function formatSize(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${Math.round(bytes / 100_000_000) / 10} GB`
  return `${Math.round(bytes / 1_000_000)} MB`
}

export interface RelayUsageView {
  share: number
  summary: string
  isPlus: boolean
  near: boolean
  over: boolean
  /** The sentence under the number. */
  note: string
  /** Draw the Upgrade button: only when there is something to buy and the person is close to the wall. */
  showUpgrade: boolean
}

export function relayUsageView(u: RelayUsage, forSale: boolean = PLUS.forSale): RelayUsageView {
  const share = u.limit > 0 ? Math.min(100, Math.round((u.bytes / u.limit) * 100)) : 0
  const isPlus = u.tier === 'plus'
  const near = share >= 80
  const over = u.limit > 0 && u.bytes >= u.limit
  const summary = `${formatSize(u.bytes)} of ${formatSize(u.limit)}`
  let note: string
  if (isPlus) {
    const until = u.until ? ` Renews or ends ${new Date(u.until).toLocaleDateString()}.` : ''
    note = `Superagent Plus.${until} Resets at midnight UTC.`
  } else if (over) {
    note =
      `Today's ${formatSize(u.limit)} is used up, so your phone can't reach this Mac until midnight UTC.` +
      (forSale ? ' Plus raises it to 5 GB a day.' : '')
  } else if (near && forSale) {
    note = 'Nearly used up. Plus raises the daily limit to 5 GB.'
  } else {
    note =
      'Resets at midnight UTC. Mirroring a page or the simulator is what spends it; the conversation itself is tiny.'
  }
  return { share, summary, isPlus, near, over, note, showUpgrade: forSale && !isPlus && near }
}
