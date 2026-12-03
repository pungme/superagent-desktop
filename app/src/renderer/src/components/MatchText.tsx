/**
 * A title with the letters a search found marked (2026-12-03, the agents search made fuzzy):
 * a soft accent tint behind them, nothing else, so a result list stays calm. The ranges come from
 * the same rules as the search (`matchRanges` in shared/agent-fuzzy.ts).
 */
import { useMemo } from 'react'
import { matchRanges } from '../../../shared/agent-fuzzy'
import './match-text.css'

export function MatchText({ text, query }: { text: string; query: string }): React.JSX.Element {
  const parts = useMemo(() => {
    const ranges = query.trim() ? matchRanges(text, query) : []
    if (!ranges.length) return null
    const out: { t: string; hit: boolean }[] = []
    let at = 0
    for (const [s, e] of ranges) {
      if (s > at) out.push({ t: text.slice(at, s), hit: false })
      out.push({ t: text.slice(s, e), hit: true })
      at = e
    }
    if (at < text.length) out.push({ t: text.slice(at), hit: false })
    return out
  }, [text, query])
  if (!parts) return <>{text}</>
  return (
    <>
      {parts.map((p, i) =>
        p.hit ? (
          <mark key={i} className="mt-hit">
            {p.t}
          </mark>
        ) : (
          p.t
        )
      )}
    </>
  )
}
