/**
 * The Conductor's icon offer for a project that only has the generic folder: three finished-looking
 * square icons (an emoji glyph on a tinted gradient), chosen from what the person works on there.
 * Pure and deterministic: the same words always give the same three, nothing is fetched, nothing is
 * paid for. The renderer draws them (lib/icon-render.ts) and main stores the pick like any icon the
 * person picked (kv `icon:<workspaceId>`), so the sidebar, the Conductor header and the phone's
 * `project.icon` all show it.
 */

export interface IconOption {
  /** Stable id, e.g. "film". */
  id: string
  /** A word for the tooltip. */
  label: string
  /** The glyph drawn in the middle (an emoji, or one or two letters for the monogram). */
  glyph: string
  /** Tint, hue in degrees; the gradient and the ring come from it. */
  hue: number
}

export interface IconContext {
  name: string
  /** The head of README.md / CLAUDE.md, whatever there is. */
  docs?: string
  /** Titles of recent chats and agents. */
  titles?: string[]
}

interface Topic {
  id: string
  label: string
  glyph: string
  hue: number
  words: string[]
}

const TOPICS: Topic[] = [
  { id: 'film', label: 'Film', glyph: '🎬', hue: 12, words: ['film', 'movie', 'screenplay', 'script', 'scene', 'cinema', 'shoot', 'footage', 'trailer', 'director', 'edit', 'video', 'reel'] },
  { id: 'music', label: 'Music', glyph: '🎵', hue: 285, words: ['music', 'song', 'audio', 'album', 'track', 'guitar', 'piano', 'band', 'playlist', 'podcast', 'sound'] },
  { id: 'design', label: 'Design', glyph: '🎨', hue: 330, words: ['design', 'mockup', 'figma', 'logo', 'brand', 'palette', 'illustration', 'ui', 'ux', 'sketch'] },
  { id: 'web', label: 'Website', glyph: '🌐', hue: 205, words: ['website', 'landing', 'web', 'html', 'css', 'frontend', 'page', 'seo', 'site', 'next', 'react'] },
  { id: 'app', label: 'App', glyph: '📱', hue: 225, words: ['ios', 'android', 'swift', 'mobile', 'app', 'testflight', 'xcode', 'iphone'] },
  { id: 'server', label: 'Backend', glyph: '🛠️', hue: 160, words: ['api', 'backend', 'server', 'database', 'sql', 'lambda', 'deploy', 'docker', 'infra', 'endpoint'] },
  { id: 'data', label: 'Data', glyph: '📊', hue: 190, words: ['data', 'analytics', 'chart', 'report', 'metrics', 'stats', 'dashboard', 'csv', 'spreadsheet'] },
  { id: 'ai', label: 'AI', glyph: '🤖', hue: 265, words: ['agent', 'agents', 'llm', 'prompt', 'model', 'claude', 'gpt', 'ai', 'conductor', 'assistant'] },
  { id: 'write', label: 'Writing', glyph: '✍️', hue: 35, words: ['book', 'novel', 'essay', 'article', 'blog', 'writing', 'draft', 'chapter', 'docs', 'notes', 'manuscript'] },
  { id: 'money', label: 'Money', glyph: '💶', hue: 140, words: ['invoice', 'payment', 'billing', 'finance', 'tax', 'budget', 'accounting', 'price', 'sales', 'revenue'] },
  { id: 'game', label: 'Game', glyph: '🎮', hue: 305, words: ['game', 'unity', 'level', 'player', 'sprite', 'godot'] },
  { id: 'photo', label: 'Photos', glyph: '📷', hue: 250, words: ['photo', 'camera', 'image', 'gallery', 'picture'] },
  { id: 'travel', label: 'Travel', glyph: '✈️', hue: 200, words: ['travel', 'trip', 'flight', 'hotel', 'holiday', 'booking', 'map'] },
  { id: 'mail', label: 'Mail', glyph: '✉️', hue: 215, words: ['mail', 'email', 'newsletter', 'campaign', 'outreach', 'inbox'] },
  { id: 'learn', label: 'Learning', glyph: '📚', hue: 25, words: ['course', 'lesson', 'study', 'research', 'paper', 'school', 'learn', 'thesis'] },
  { id: 'cmd', label: 'Tools', glyph: '⌨️', hue: 150, words: ['cli', 'script', 'tool', 'terminal', 'bash', 'automation', 'plugin', 'library', 'sdk'] }
]

/** Used to fill the three when the words give fewer; picked by the name's hash, so it is stable. */
const FALLBACK = ['rocket', 'spark', 'compass', 'leaf', 'bolt', 'star']
const FALLBACK_OPTS: Record<string, Omit<IconOption, 'id'>> = {
  rocket: { label: 'Rocket', glyph: '🚀', hue: 220 },
  spark: { label: 'Spark', glyph: '✨', hue: 45 },
  compass: { label: 'Compass', glyph: '🧭', hue: 185 },
  leaf: { label: 'Leaf', glyph: '🌿', hue: 140 },
  bolt: { label: 'Bolt', glyph: '⚡', hue: 40 },
  star: { label: 'Star', glyph: '⭐', hue: 50 }
}

function hash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

const tokens = (s: string): string[] => s.toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []

/** The project's initials ("film-projects" → "FP"), for the monogram. */
export function monogram(name: string): string {
  const parts = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
  if (parts.length === 0) return '•'
  if (parts.length === 1) return parts[0].slice(0, 2).charAt(0).toUpperCase() + parts[0].slice(1, 2).toLowerCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}

/** Three distinct options: the two best topics for the words, then the project's monogram. */
export function suggestIcons(ctx: IconContext): IconOption[] {
  const score = new Map<string, number>()
  const add = (text: string, weight: number): void => {
    for (const w of tokens(text)) {
      for (const t of TOPICS) {
        if (t.words.includes(w)) score.set(t.id, (score.get(t.id) ?? 0) + weight)
      }
    }
  }
  add(ctx.name.replace(/[-_]/g, ' '), 6)
  for (const t of ctx.titles ?? []) add(t, 2)
  add((ctx.docs ?? '').slice(0, 4000), 1)
  const ranked = TOPICS.filter((t) => (score.get(t.id) ?? 0) > 0).sort(
    (a, b) => (score.get(b.id) ?? 0) - (score.get(a.id) ?? 0) || TOPICS.indexOf(a) - TOPICS.indexOf(b)
  )
  const out: IconOption[] = ranked.slice(0, 2).map((t) => ({ id: t.id, label: t.label, glyph: t.glyph, hue: t.hue }))
  const h = hash(ctx.name)
  for (let i = 0; out.length < 2 && i < FALLBACK.length; i++) {
    const id = FALLBACK[(h + i) % FALLBACK.length]
    if (!out.some((o) => o.id === id)) out.push({ id, ...FALLBACK_OPTS[id] })
  }
  out.push({ id: 'mono', label: 'Initials', glyph: monogram(ctx.name), hue: h % 360 })
  return out
}

/** The Conductor's one line over the three. Calm, plain, short; no fuss. */
export function iconOfferLine(name: string): string {
  return `${name} is still wearing the plain folder. Three marks, drawn from what we're working on. Pick one, or skip.`
}

/** Whether an icon state is the generic one: nothing found, or only the kind's own glyph. */
export function isGenericIcon(icon: { source: string } | null | undefined): boolean {
  return !icon || icon.source === 'kind'
}

/** A PNG data URI the app will store: small, and really a PNG. */
export function okIconPng(dataUri: unknown): dataUri is string {
  return (
    typeof dataUri === 'string' &&
    dataUri.startsWith('data:image/png;base64,') &&
    dataUri.length < 400_000 &&
    /^[A-Za-z0-9+/=]+$/.test(dataUri.slice(22))
  )
}
