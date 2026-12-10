/** A link or picture target that names a local PDF. */
export function isPdfTarget(src: string): boolean {
  if (/^(https?|data|blob):/i.test(src)) return false
  return /\.pdf(?:[?#].*)?$/i.test(src.trim())
}

export function humanSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`
  const units = ['KB', 'MB', 'GB']
  let v = bytes / 1000
  let u = 0
  while (v >= 1000 && u < units.length - 1) {
    v /= 1000
    u++
  }
  return `${v >= 100 || Number.isInteger(v) ? Math.round(v) : v.toFixed(1)} ${units[u]}`
}
