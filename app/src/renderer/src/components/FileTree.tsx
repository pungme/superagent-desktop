import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../state'
import {
  LIST_BUDGET,
  buildTree,
  fileKind,
  hasThumbnail,
  splitName,
  type TreeNode
} from '../lib/file-tree'
import { isMac } from '../lib/platform'
import { rowThumbs } from '../lib/row-thumbs'
import { ChevronGlyph, FileGlyph, FolderGlyph, RefreshGlyph } from './FileIcons'

interface FileTreeProps {
  cwd: string
  workspaceId: string
}

/** What a row can do; one object for every row, so a row redraws only when it changed. */
interface RowActions {
  toggle: (path: string) => void
  open: (path: string) => void
  menu: (path: string) => void
  dragOver: (path: string, e: React.DragEvent) => void
  dragLeave: (path: string) => void
}

/** The row's picture once it is on screen (PNG and JPEG); the file's icon until then, or instead. */
function Thumb({ abs, version }: { abs: string; version: number }): React.JSX.Element {
  const box = useRef<HTMLSpanElement>(null)
  const [url, setUrl] = useState<string | null>(() => rowThumbs.get(abs) ?? null)
  useEffect(() => {
    let cancel: (() => void) | undefined
    let gone = false
    const seen = new IntersectionObserver((entries) => {
      const visible = entries[entries.length - 1].isIntersecting
      if (visible && !cancel) {
        cancel = rowThumbs.request(abs, (next) => {
          if (!gone) setUrl(next)
        })
        return
      }
      // Scrolled past before its turn: give the turn up, and ask again if it comes back.
      if (!visible && cancel) {
        cancel()
        cancel = undefined
      }
    })
    seen.observe(box.current!)
    return () => {
      gone = true
      seen.disconnect()
      cancel?.()
    }
  }, [abs, version])
  return (
    <span className="ft-slot" ref={box}>
      {url ? (
        <img className="ft-thumb" src={url} alt="" draggable={false} onError={() => setUrl(null)} />
      ) : (
        <FileGlyph kind="image" />
      )}
    </span>
  )
}

/** A long name keeps its end: the middle is cut, and the whole name is in the tooltip. */
function Name({ name }: { name: string }): React.JSX.Element {
  const [head, tail] = splitName(name)
  return (
    <span className="file-tree-name">
      <span className="ft-head">{head}</span>
      {tail && <span className="ft-tail">{tail}</span>}
    </span>
  )
}

const depthStyle = (depth: number): React.CSSProperties =>
  ({ '--depth': depth }) as React.CSSProperties

const DirRow = memo(function DirRow({
  node,
  depth,
  open,
  drop,
  actions
}: {
  node: TreeNode
  depth: number
  open: boolean
  drop: boolean
  actions: RowActions
}): React.JSX.Element {
  return (
    <button
      className={`file-tree-row file-tree-dir ${drop ? 'drop-target' : ''}`}
      style={depthStyle(depth)}
      onClick={() => actions.toggle(node.path)}
      onContextMenu={(e) => {
        e.preventDefault()
        actions.menu(node.path)
      }}
      onDragOver={(e) => actions.dragOver(node.path, e)}
      onDragLeave={() => actions.dragLeave(node.path)}
      title={node.path}
      aria-label={node.name}
      aria-expanded={open}
    >
      <span className={`file-tree-caret ${open ? 'open' : ''}`} aria-hidden="true">
        <ChevronGlyph />
      </span>
      <span className="ft-slot">
        <FolderGlyph open={open} />
      </span>
      <Name name={node.name} />
    </button>
  )
})

const FileRow = memo(function FileRow({
  node,
  depth,
  selected,
  abs,
  version,
  actions
}: {
  node: TreeNode
  depth: number
  selected: boolean
  abs: string
  version: number
  actions: RowActions
}): React.JSX.Element {
  return (
    <button
      className={`file-tree-row file-tree-file ${selected ? 'selected' : ''}`}
      style={depthStyle(depth)}
      onClick={() => actions.open(node.path)}
      onContextMenu={(e) => {
        e.preventDefault()
        actions.menu(node.path)
      }}
      title={`Open ${node.path}`}
      aria-label={node.name}
      aria-current={selected || undefined}
    >
      <span className="file-tree-caret" aria-hidden="true" />
      {/* Thumbnails are made by macOS in a process of its own; elsewhere the icon stays. */}
      {isMac && hasThumbnail(node.name) ? (
        <Thumb key={abs} abs={abs} version={version} />
      ) : (
        <span className="ft-slot">
          <FileGlyph kind={fileKind(node.name)} />
        </span>
      )}
      <Name name={node.name} />
    </button>
  )
})

/** Absolute paths of files dragged in from Finder (empty for in-app drags). */
function droppedPaths(e: React.DragEvent): string[] {
  return Array.from(e.dataTransfer.files)
    .map((f) => window.cove.getPathForFile(f))
    .filter(Boolean)
}

export function FileTree({ cwd, workspaceId }: FileTreeProps): React.JSX.Element {
  const openPath = useStore((s) => s.openPath)
  const [paths, setPaths] = useState<string[]>([])
  // Which folders are open, remembered per project. Reopening Files (or
  // restarting) puts you back where you were instead of fully collapsed.
  const expandKey = `fileTree:expanded:${workspaceId}`
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(expandKey)
      return new Set(raw ? (JSON.parse(raw) as string[]) : [])
    } catch {
      return new Set()
    }
  })
  const [loading, setLoading] = useState(true)
  // Counts listings, so pictures on screen are asked for again after one (a file may have changed).
  const [version, setVersion] = useState(0)
  // Finder drag hovering the tree ('' = root) or a specific folder row.
  const [dropDir, setDropDir] = useState<string | null>(null)

  // The file open in the viewer (per active chat) — so the tree can highlight it
  // and auto-reveal the folders leading to it. Path is relative to cwd, matching
  // the node paths.
  const textAbs = useStore((s) => s.openFile[s.activeChatId[workspaceId] ?? workspaceId] ?? '')
  // A PDF/image doesn't go through the text viewer — it loads in the pane as a
  // file:// URL (which CLEARS openFile), so the tree never showed a selected
  // state for exactly the files people click most. Fold the pane's document in.
  const paneFileAbs = useStore((s) => {
    const chat = s.activeChatId[workspaceId]
    const u = s.previewUrls[chat ? `${workspaceId}::${chat}` : workspaceId] ?? ''
    if (!u.startsWith('file://')) return ''
    try {
      return decodeURI(u.slice('file://'.length).split(/[?#]/)[0])
    } catch {
      return ''
    }
  })
  const openAbs = textAbs || paneFileAbs
  const openRel = openAbs && openAbs.startsWith(`${cwd}/`) ? openAbs.slice(cwd.length + 1) : ''
  const openAncestors = useMemo(() => {
    const set = new Set<string>()
    if (!openRel) return set
    const parts = openRel.split('/')
    parts.pop() // drop the file name; keep the folders above it
    let acc = ''
    for (const p of parts) {
      acc = acc ? `${acc}/${p}` : p
      set.add(acc)
    }
    return set
  }, [openRel])

  const load = useCallback(() => {
    // `loading` starts true, so we don't set it synchronously here (that would
    // fire a setState inside the mount effect); we only clear it when done.
    window.cove
      .filesList(cwd)
      .then((list) => {
        setPaths(list)
        setVersion((v) => v + 1)
      })
      .finally(() => setLoading(false))
  }, [cwd])

  useEffect(() => {
    load()
    // Refresh when Claude finishes a turn (files may have changed).
    const onIdle = (e: Event): void => {
      const detail = (e as CustomEvent).detail
      if (detail?.workspaceId === workspaceId) load()
    }
    window.addEventListener('cove:workspace-idle', onIdle)
    return () => window.removeEventListener('cove:workspace-idle', onIdle)
  }, [load, workspaceId])

  // The tree is for browsing, so dotfiles (.DS_Store, .claude, .gitignore) stay out
  // of it. @-mention completion reads the unfiltered list, so they're still reachable.
  const tree = useMemo(
    () => buildTree(paths.filter((p) => !p.split('/').some((seg) => seg.startsWith('.')))),
    [paths]
  )

  const importTo = async (relDir: string, e: React.DragEvent): Promise<void> => {
    e.preventDefault()
    e.stopPropagation()
    setDropDir(null)
    const sources = droppedPaths(e)
    if (!sources.length) return
    const dest = relDir ? `${cwd}/${relDir}` : cwd
    await window.cove.filesImport(dest, sources)
    load()
  }

  const actions = useMemo<RowActions>(
    () => ({
      toggle: (path) =>
        setExpanded((prev) => {
          const next = new Set(prev)
          if (next.has(path)) next.delete(path)
          else next.add(path)
          try {
            localStorage.setItem(expandKey, JSON.stringify([...next]))
          } catch {
            /* storage disabled — expansion just won't persist */
          }
          return next
        }),
      // Routing (text → in-app viewer, PDF/image → pane, else → OS) lives in the store
      // so the agent's open_file tool opens files exactly the same way.
      open: (path) => openPath(workspaceId, `${cwd}/${path}`),
      menu: (path) => window.cove.filesMenu(`${cwd}/${path}`),
      dragOver: (path, e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        e.stopPropagation()
        setDropDir(path)
      },
      dragLeave: (path) => setDropDir((d) => (d === path ? '' : d))
    }),
    [cwd, workspaceId, openPath, expandKey]
  )

  // A listing cut at its budget leaves folders unlisted: those are not known to be empty.
  const complete = paths.length < LIST_BUDGET
  const rows: React.JSX.Element[] = []
  const render = (nodes: TreeNode[], depth: number): void => {
    for (const node of nodes) {
      if (node.dir) {
        // Reveal folders leading to the open file, on top of the user's own picks.
        const open = expanded.has(node.path) || openAncestors.has(node.path)
        rows.push(
          <DirRow
            key={`${node.path}/`}
            node={node}
            depth={depth}
            open={open}
            drop={dropDir === node.path}
            actions={actions}
          />
        )
        if (!open) continue
        if (node.children.length) render(node.children, depth + 1)
        else if (complete)
          rows.push(
            <div key={`${node.path}//none`} className="ft-none" style={depthStyle(depth + 1)}>
              Nothing to show
            </div>
          )
      } else {
        rows.push(
          <FileRow
            key={node.path}
            node={node}
            depth={depth}
            selected={node.path === openRel}
            abs={`${cwd}/${node.path}`}
            version={version}
            actions={actions}
          />
        )
      }
    }
  }
  render(tree, 0)

  return (
    <div
      className={`file-tree ${dropDir === '' ? 'drop-target' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault()
          if (dropDir === null) setDropDir('')
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDropDir(null)
      }}
      onDrop={(e) => void importTo(dropDir ?? '', e)}
    >
      <div className="file-tree-header">
        <span className="file-tree-title">Files</span>
        <button className="file-tree-refresh" onClick={load} title="Refresh" aria-label="Refresh">
          <RefreshGlyph />
        </button>
      </div>
      <div className="file-tree-scroll">
        {loading && paths.length === 0 ? (
          <div className="file-tree-empty">Loading…</div>
        ) : rows.length === 0 ? (
          <div className="file-tree-empty">No files found.</div>
        ) : (
          rows
        )}
      </div>
    </div>
  )
}
