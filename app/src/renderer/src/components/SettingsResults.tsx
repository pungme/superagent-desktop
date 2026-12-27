import { useEffect, useRef } from 'react'
import { settingDef, type SettingsSection } from '../lib/settings-index'
import {
  markMatches,
  matchingLine,
  RESULTS_ID,
  resultId,
  type SearchHit
} from '../lib/settings-search'
import { SettingIcon } from './SettingRow'

function Marked({ text, query }: { text: string; query: string }): React.JSX.Element {
  return (
    <>
      {markMatches(text, query).map((p, i) =>
        p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>
      )}
    </>
  )
}

/**
 * What the search in Settings found, in the page's place. Names and fixed words only, never a value,
 * and no control: a result opens its page at the setting (lib/setting-landing.ts).
 */
export function SettingsResults({
  hits,
  query,
  active,
  onActive,
  onPick,
  pageIcon
}: {
  hits: SearchHit[]
  query: string
  active: number
  onActive: (i: number) => void
  onPick: (hit: SearchHit) => void
  pageIcon: (id: SettingsSection) => React.JSX.Element
}): React.JSX.Element {
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active, hits])
  return (
    <div className="settings-results">
      <div className="settings-results-col">
        <div className="settings-results-count" role="status">
          {hits.length === 0
            ? 'No results'
            : hits.length === 1
              ? '1 result'
              : `${hits.length} results`}
        </div>
        {hits.length === 0 ? (
          <div className="settings-search-none">
            <strong>Nothing matches &ldquo;{query.trim()}&rdquo;</strong>
            <span>Try one word for what you want to change, like sound, sleep or theme.</span>
          </div>
        ) : (
          <div
            className="settings-results-list"
            role="listbox"
            id={RESULTS_ID}
            aria-label="Settings found"
            ref={list}
          >
            {hits.map((h, i) => (
              <div
                key={h.key}
                id={resultId(h.key)}
                role="option"
                aria-selected={i === active}
                className="settings-result"
                data-key={h.key}
                // The keyboard stays in the search box.
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => i !== active && onActive(i)}
                onClick={() => onPick(h)}
              >
                {h.setting ? (
                  <SettingIcon name={settingDef(h.setting).icon} />
                ) : (
                  pageIcon(h.section)
                )}
                <div className="settings-result-words">
                  <strong>
                    <Marked text={h.title} query={query} />
                  </strong>
                  <span className="settings-result-desc">
                    <Marked text={matchingLine(h.desc, query)} query={query} />
                  </span>
                </div>
                <span className="settings-result-place">{h.place}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
