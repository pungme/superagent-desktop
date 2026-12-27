/**
 * What takes the most room and is still there after a clean-up, in words (2026-12-24: Clean now said "28 MB
 * freed" while 130 GB sat in simulators and 45 GB in one app's cache). Pure; main/disk-biggest.ts measures.
 */
export type BigKind = 'simulator' | 'builds' | 'xcode' | 'agents' | 'cache'

export interface BigItem {
  id: string
  kind: BigKind
  /** "Supercut: motion", "iPad Pro 11-inch (M5) simulator". */
  title: string
  /** Why it is still there, or what it is. */
  detail: string
  bytes: number
  /** The person may delete it with one click (another app's cache). */
  canDelete: boolean
  path?: string
}

/** Smaller than this is not worth a line. */
export const BIG_ITEM_BYTES = 1024 ** 3
export const BIG_ITEMS_SHOWN = 8

export function sizeText(b: number): string {
  if (b >= 100 * 1024 ** 3) return `${Math.round(b / 1024 ** 3)} GB`
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(1)} GB`
  return `${Math.round(b / 1024 ** 2)} MB`
}

export function rankItems(items: BigItem[]): BigItem[] {
  return items
    .filter((i) => i.bytes >= BIG_ITEM_BYTES)
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, BIG_ITEMS_SHOWN)
}

/** "iPad simulator 60.7 GB, Supercut: motion 45.0 GB and Xcode build folders 17.0 GB" */
export function namesText(items: BigItem[], n = 3): string {
  const parts = items.slice(0, n).map((i) => `${i.title} ${sizeText(i.bytes)}`)
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '')
}

/** The low-disk notice: what is free, what was freed if it is worth saying, and what holds the most. */
export function lowDiskNotice(
  free: number,
  freed: number,
  items: BigItem[]
): { title: string; body: string } {
  return {
    title: `Disk is low: ${sizeText(free)} free`,
    body: [
      freed >= 1024 ** 3 ? `Superagent freed ${sizeText(freed)}.` : '',
      items.length ? `The most room is in ${namesText(items)}.` : '',
      items.some((i) => i.canDelete) ? 'Click to see what you can delete.' : ''
    ]
      .filter(Boolean)
      .join(' ')
  }
}

/** Clean now's answer in words, for the agent's tool. */
export function cleanedText(freed: number, count: number, items: BigItem[]): string {
  const did = count
    ? `Cleaned ${count} item${count === 1 ? '' : 's'}, ${sizeText(freed)} freed.`
    : 'Nothing Superagent may clear by itself right now.'
  if (!items.length) return did
  return `${did} Biggest things left:\n${items.map((i) => `- ${i.title}: ${sizeText(i.bytes)} (${i.detail})`).join('\n')}${
    items.some((i) => i.canDelete)
      ? "\nOther apps' caches are only deleted by the person: Settings → Advanced → Biggest things left."
      : ''
  }`
}
