import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../state'
import { ProjectTile } from './ProjectIcon'
import { useProjectIcon } from '../hooks/useProjectIcon'
import { monogram } from '../../../shared/project-icon-suggest'
import {
  BADGE_COLORS,
  NAME_MAX,
  badgeDrawArgs,
  checkBadge,
  cleanName,
  drawBadgePng
} from '../../../shared/project-look'
import './project-look.css'

type Mode = 'picture' | 'emoji' | 'letters' | 'folder'

const QUICK_EMOJI = ['🚀', '🎬', '🎵', '🎨', '🌐', '📱', '🛠️', '📊', '🤖', '✍️', '💶', '🎮', '📷', '✈️', '✉️', '📚', '⚡', '🌿', '⭐', '🔥']
const SWATCHES = Object.keys(BADGE_COLORS)

/** A dropped or picked picture as the stored PNG: drawn by the window when it can, else by main. */
async function fileToPng(file: File): Promise<string | null> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const w = img.naturalWidth || 256
    const h = img.naturalHeight || 256
    const scale = Math.min(1, 256 / Math.max(w, h))
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(w * scale))
    c.height = Math.max(1, Math.round(h * scale))
    const g = c.getContext('2d')
    if (!g) return null
    g.imageSmoothingQuality = 'high'
    g.drawImage(img, 0, 0, c.width, c.height)
    return c.toDataURL('image/png')
  } catch {
    const path = window.cove.getPathForFile(file)
    return path ? window.cove.projectLookFile(path) : null
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * A project's name and icon, by hand (shared/project-look.ts): the name shown everywhere (the folder
 * keeps its own), and an icon that is a picture (chosen or dropped), an emoji or letters on a colour,
 * or the folder's own. Saved through main's one path (`project:look-set`), the same one the agents'
 * tools use; Undo puts the look before the last change back.
 */
export function ProjectLookSheet({
  workspaceId,
  onClose
}: {
  workspaceId: string
  onClose: () => void
}): React.JSX.Element {
  const ws = useStore((s) => s.tree.flatMap((g) => g.workspaces).find((w) => w.id === workspaceId))
  const enter = useStore((s) => s.enterOverlay)
  const exit = useStore((s) => s.exitOverlay)
  useEffect(() => {
    enter()
    return () => exit()
  }, [enter, exit])
  const shown = useProjectIcon(workspaceId, ws?.path ?? '', ws?.kind ?? 'app')

  const [look, setLook] = useState<Awaited<ReturnType<typeof window.cove.projectLookGet>>>(null)
  const [name, setName] = useState('')
  const [mode, setMode] = useState<Mode>('folder')
  const [picture, setPicture] = useState<string | null>(null)
  const [emoji, setEmoji] = useState('🚀')
  const [letters, setLetters] = useState('')
  const [color, setColor] = useState('blue')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)

  // Read once per project: the caller's onClose is a new function on every render of App.
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])
  const load = useCallback(() => {
    void window.cove.projectLookGet(workspaceId).then((l) => {
      if (!l) return closeRef.current()
      setLook(l)
      setName(l.name)
      setLetters(monogram(l.name).toUpperCase())
      setPicture(l.icon)
      setMode(l.icon ? 'picture' : 'folder')
    })
  }, [workspaceId])
  useEffect(load, [load])
  useEffect(() => {
    if (look) nameRef.current?.select()
  }, [look])

  // What the icon will be on Save: a PNG, null for the folder's own, undefined while not ready.
  const badge = useMemo(() => {
    if (mode !== 'emoji' && mode !== 'letters') return null
    const c = checkBadge({ kind: mode === 'emoji' ? 'emoji' : 'letters', text: mode === 'emoji' ? emoji : letters, color })
    return c.ok ? drawBadgePng(badgeDrawArgs(c.badge), 256) : null
  }, [mode, emoji, letters, color])
  const nextIcon: string | null | undefined =
    mode === 'folder' ? null : mode === 'picture' ? (picture ?? undefined) : (badge ?? undefined)
  const preview =
    mode === 'folder'
      ? look?.icon
        ? (look.detected ?? null)
        : shown
      : nextIcon
        ? ({ source: 'custom', dataUri: nextIcon } as const)
        : null

  const save = async (): Promise<void> => {
    if (!look || busy) return
    const n = cleanName(name)
    if (!n) return setError('A name needs at least one letter.')
    if (nextIcon === undefined)
      return setError(mode === 'picture' ? 'Choose or drop a picture first.' : mode === 'emoji' ? 'Type one emoji.' : 'Type 1 to 3 letters.')
    const change: { name?: string | null; icon?: string | null } = {}
    if (n !== look.name) change.name = n === look.folder ? null : n
    if (nextIcon !== look.icon) change.icon = nextIcon
    if (!('name' in change) && !('icon' in change)) return onClose()
    setBusy(true)
    const res = await window.cove.projectLookSet(workspaceId, change)
    setBusy(false)
    if (!res.ok) return setError(res.why)
    onClose()
  }

  const undo = async (): Promise<void> => {
    setBusy(true)
    const res = await window.cove.projectLookUndo(workspaceId)
    setBusy(false)
    if (!res.ok) return setError(res.why)
    onClose()
  }

  const takePicture = (png: string | null | { error: string }): void => {
    if (!png) return
    if (typeof png !== 'string') return setError(png.error)
    setError('')
    setPicture(png)
    setMode('picture')
  }
  const choose = async (): Promise<void> => takePicture(await window.cove.projectLookPick())
  const onDrop = async (e: React.DragEvent): Promise<void> => {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files[0]
    if (!file) return
    const png = await fileToPng(file)
    takePicture(png ?? { error: 'That file could not be read as a picture.' })
  }

  useEffect(() => {
    const k = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])

  const kind = ws?.kind ?? 'app'
  return (
    <div className="sc-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className={`sc-modal pl-modal ${dragging ? 'dragging' : ''}`}
        role="dialog"
        aria-labelledby="pl-title"
        data-testid="project-look"
        onDragOver={(e) => {
          if (![...e.dataTransfer.types].includes('Files')) return
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragging(false)
        }}
        onDrop={(e) => void onDrop(e)}
      >
        <h2 id="pl-title">Name and icon</h2>
        <p className="sc-sub">
          How {look?.name ?? 'this project'} shows in the sidebar, the Conductor and on your phone. The folder on
          disk keeps its name.
        </p>

        <div className="pl-top">
          <div className="pl-preview" aria-label="Preview">
            <ProjectTile icon={preview ?? null} kind={kind} className="pl-tile" />
          </div>
          <div className="pl-name">
            <label htmlFor="pl-name-input">Name</label>
            <input
              id="pl-name-input"
              ref={nameRef}
              value={name}
              maxLength={NAME_MAX}
              spellCheck={false}
              onChange={(e) => {
                setName(e.target.value)
                setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void save()
              }}
            />
            <div className="pl-folder">
              Folder: <span title={look?.folder}>{look?.folder}</span>
              {look && name.trim() !== look.folder && (
                <button type="button" className="pl-link" onClick={() => setName(look.folder)}>
                  Use the folder&apos;s name
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="pl-label">Icon</div>
        <div className="pl-seg" role="tablist">
          {(
            [
              ['picture', 'Picture'],
              ['emoji', 'Emoji'],
              ['letters', 'Letters'],
              ['folder', "Folder's own"]
            ] as [Mode, string][]
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              className={mode === m ? 'on' : ''}
              onClick={() => {
                setMode(m)
                setError('')
              }}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="pl-pane">
          {mode === 'picture' && (
            <div className="pl-drop" onClick={() => void choose()} role="button" tabIndex={0}>
              {picture ? <img src={picture} alt="" /> : <span className="pl-drop-icon">⤓</span>}
              <div>
                <b>{picture ? 'Drop another picture, or choose one' : 'Drop a picture here'}</b>
                <span>PNG, JPG, SVG, GIF, WebP, HEIC or ICNS</span>
              </div>
              <button
                type="button"
                className="pl-btn"
                onClick={(e) => {
                  e.stopPropagation()
                  void choose()
                }}
              >
                Choose…
              </button>
            </div>
          )}
          {mode === 'emoji' && (
            <>
              <div className="pl-row">
                <input
                  className="pl-emoji-input"
                  value={emoji}
                  aria-label="Emoji"
                  onChange={(e) => setEmoji(e.target.value.trim())}
                  placeholder="🙂"
                />
                <div className="pl-quick">
                  {QUICK_EMOJI.map((q) => (
                    <button key={q} type="button" className={q === emoji ? 'on' : ''} onClick={() => setEmoji(q)}>
                      {q}
                    </button>
                  ))}
                </div>
              </div>
              <Swatches color={color} setColor={setColor} />
            </>
          )}
          {mode === 'letters' && (
            <>
              <div className="pl-row">
                <input
                  className="pl-letters-input"
                  value={letters}
                  maxLength={3}
                  aria-label="Letters"
                  spellCheck={false}
                  onChange={(e) => setLetters(e.target.value.toUpperCase())}
                />
                <span className="pl-hint">1 to 3 letters or digits</span>
              </div>
              <Swatches color={color} setColor={setColor} />
            </>
          )}
          {mode === 'folder' && (
            <p className="pl-hint pl-folder-note">
              The app icon or favicon found in the folder, else the plain folder.
            </p>
          )}
        </div>

        {error && <p className="pl-error">{error}</p>}

        <div className="pl-actions">
          {look?.canUndo && (
            <button type="button" className="pl-btn ghost" disabled={busy} onClick={() => void undo()}>
              Undo last change
            </button>
          )}
          <span className="pl-spacer" />
          <button type="button" className="pl-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="pl-btn primary" disabled={busy} onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </div>
  )
}

function Swatches({ color, setColor }: { color: string; setColor: (c: string) => void }): React.JSX.Element {
  return (
    <div className="pl-swatches" role="radiogroup" aria-label="Colour">
      {SWATCHES.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={c === color}
          aria-label={c}
          title={c}
          className={c === color ? 'on' : ''}
          style={{ background: BADGE_COLORS[c] }}
          onClick={() => setColor(c)}
        />
      ))}
    </div>
  )
}
