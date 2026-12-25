import { useEffect, useRef } from 'react'
import { SHORTCUT_SHEET } from '../../../shared/shortcut-sheet'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { useOverlayLock } from '../state'
import { useSidebarKey } from '../lib/sidebar-key'
import { isMac, keyLabel } from '../lib/platform'
import './keyboard.css'

/** A chord's keys drawn as separate keycaps: "⌃⌘S" → ⌃ ⌘ S. */
function splitLabel(label: string): string[] {
  // Windows/Linux: "Ctrl+Shift+B" as Ctrl · Shift · B.
  if (!isMac) return keyLabel(label).split('+').filter(Boolean)
  const mods = label.match(/^[⌃⌥⇧⌘]*/)?.[0] ?? ''
  return [...mods, label.slice(mods.length).trim()].filter(Boolean)
}

/**
 * Every keyboard shortcut on one sheet (⌘/, ?, or Help → Keyboard Shortcuts). The list is
 * shared/shortcut-sheet.ts; the sidebar's key is the person's own (Settings → Keyboard).
 */
export function ShortcutSheet({ onClose }: { onClose: () => void }): React.JSX.Element {
  useEscapeClose(onClose)
  useOverlayLock(true)
  const sidebarKey = useSidebarKey()
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => panel.current?.focus(), [])
  const sidebarKeys = splitLabel(sidebarKey.label)
  return (
    <div className="kbd-sheet-backdrop" onMouseDown={onClose} data-testid="shortcut-sheet">
      <div
        className="kbd-sheet"
        role="dialog"
        aria-label="Keyboard shortcuts"
        tabIndex={-1}
        ref={panel}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="kbd-sheet-head">
          <h2>Keyboard Shortcuts</h2>
          <span className="kbd-sheet-hint">
            Arrows, Return, Esc and / never act while you type, except in an empty message box.
          </span>
          <button
            className="kbd-sheet-close"
            onClick={onClose}
            aria-label="Close"
            title="Close (Esc)"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path
                d="M2 2l8 8M10 2l-8 8"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </header>
        <div className="kbd-sheet-cols">
          {SHORTCUT_SHEET.map((sec) => (
            <section key={sec.title} className="kbd-sheet-sec">
              <h3>{sec.title}</h3>
              {sec.items.map((it) => {
                const keys =
                  it.label === 'Show or hide the sidebar'
                    ? [sidebarKeys]
                    : ((!isMac && it.other) || it.keys)
                return (
                  <div className="kbd-sheet-row" key={it.label + keys.join()}>
                    <span className="kbd-sheet-what">
                      {it.label}
                      {it.when && <em>{it.when}</em>}
                    </span>
                    <span className="kbd-sheet-keys">
                      {keys.map((k, i) => (
                        <span key={i} className="kbd-sheet-alt">
                          {i > 0 && <span className="kbd-sheet-or">or</span>}
                          {k.map((c, j) => (
                            <kbd key={j}>{c}</kbd>
                          ))}
                        </span>
                      ))}
                    </span>
                  </div>
                )
              })}
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
