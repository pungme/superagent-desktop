/** The Files panel's data: the tree built from the flat listing, what kind each file is. */

export interface TreeNode {
  name: string
  path: string // relative to the listed folder
  dir: boolean
  children: TreeNode[]
}

/** How many paths a listing returns at most (main/files.ts listProjectFiles). */
export const LIST_BUDGET = 8000

/** Assemble a nested tree from the flat, sorted list of relative file paths. */
export function buildTree(paths: string[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', dir: true, children: [] }
  // Looked up by path, not searched among siblings: a folder of thousands was searched once per file.
  const seen = new Map<string, TreeNode>()
  for (const p of paths) {
    // A trailing slash means the listing named this directory itself, rather
    // than us inferring it from a file inside — which is what lets a folder
    // whose contents were beyond the listing's budget still show up.
    const isDirEntry = p.endsWith('/')
    const parts = (isDirEntry ? p.slice(0, -1) : p).split('/')
    let node = root
    let path = ''
    for (let i = 0; i < parts.length; i++) {
      const dir = isDirEntry || i < parts.length - 1
      path = path ? `${path}/${parts[i]}` : parts[i]
      const key = dir ? `${path}/` : path
      let child = seen.get(key)
      if (!child) {
        child = { name: parts[i], path, dir, children: [] }
        seen.set(key, child)
        node.children.push(child)
      }
      node = child
    }
  }
  // One collator for every comparison: localeCompare sets one up each time.
  const names = new Intl.Collator()
  const sort = (n: TreeNode): void => {
    // Folders first, then files; each group alphabetical.
    n.children.sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : names.compare(a.name, b.name)))
    n.children.forEach(sort)
  }
  sort(root)
  return root.children
}

export type FileKind = 'code' | 'text' | 'image' | 'pdf' | 'data' | 'media' | 'archive' | 'other'

const KINDS: Record<Exclude<FileKind, 'other'>, string> = {
  code: 'ts tsx js jsx mjs cjs swift kt kts java c h cc cpp hpp m mm cs go rs rb py php sh bash zsh fish ps1 lua dart scala sql html htm xml css scss sass less vue svelte astro gradle',
  text: 'md mdx markdown txt rtf log doc docx pages',
  image: 'png jpg jpeg gif svg webp ico icns bmp avif heic heif tif tiff psd',
  pdf: 'pdf',
  data: 'json jsonc json5 jsonl yml yaml toml ini conf cfg env plist csv tsv xls xlsx numbers db sqlite lock',
  media: 'mp4 mov m4v avi mkv webm mp3 wav m4a aac flac ogg opus aiff',
  archive: 'zip tar gz tgz bz2 xz 7z rar dmg pkg iso jar apk ipa'
}

const BY_EXT = new Map<string, FileKind>(
  Object.entries(KINDS).flatMap(([kind, exts]) =>
    exts.split(' ').map((e) => [e, kind as FileKind] as const)
  )
)

/** Files known by their whole name, without an extension. */
const CODE_NAMES = new Set(['makefile', 'dockerfile', 'gemfile', 'podfile', 'rakefile', 'procfile'])

const extension = (name: string): string => {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

export function fileKind(name: string): FileKind {
  if (CODE_NAMES.has(name.toLowerCase())) return 'code'
  return BY_EXT.get(extension(name)) ?? 'other'
}

/** The pictures macOS scales in a process of its own (main/thumbnail.ts): cheap enough for a row. */
export const hasThumbnail = (name: string): boolean =>
  ['png', 'jpg', 'jpeg'].includes(extension(name))

const TAIL = 10

/** A long name in two parts, so it can be cut in the middle and keep its end and extension. */
export function splitName(name: string): [string, string] {
  if (name.length <= TAIL * 2) return [name, '']
  // By code points: cutting an emoji in half leaves two broken characters.
  const chars = Array.from(name)
  return [chars.slice(0, -TAIL).join(''), chars.slice(-TAIL).join('')]
}
