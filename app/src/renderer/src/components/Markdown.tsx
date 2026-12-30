import { SaveCorner } from './ChatImages'
import { picturePathsToImages, spacedImagePaths } from '../../../shared/chat-images'
import { rehypeStreamWords } from '../lib/stream-words'
import {
  expectSize,
  forgetPicture,
  keepPicture,
  keptGone,
  keptPicture,
  keptSize,
  noteSettling,
  pictureKey,
  sizeOfPicture
} from '../lib/picture-memory'
import { createContext, useContext, useEffect, useRef, useState, useMemo, memo } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { PdfCard } from './PdfCard'
import { isPdfTarget } from './pdf-target'
// Core + a curated language set keeps the bundle small vs. the full 190-language build.
import hljs from 'highlight.js/lib/core'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import python from 'highlight.js/lib/languages/python'
import bash from 'highlight.js/lib/languages/bash'
import json from 'highlight.js/lib/languages/json'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'
import markdown from 'highlight.js/lib/languages/markdown'
import go from 'highlight.js/lib/languages/go'
import rust from 'highlight.js/lib/languages/rust'
import java from 'highlight.js/lib/languages/java'
import sql from 'highlight.js/lib/languages/sql'
import yaml from 'highlight.js/lib/languages/yaml'

for (const [name, lang] of Object.entries({
  javascript,
  typescript,
  python,
  bash,
  json,
  xml,
  css,
  markdown,
  go,
  rust,
  java,
  sql,
  yaml
})) {
  hljs.registerLanguage(name, lang)
}
hljs.registerAliases(['js', 'jsx'], { languageName: 'javascript' })
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' })
hljs.registerAliases(['py'], { languageName: 'python' })
hljs.registerAliases(['sh', 'shell', 'zsh'], { languageName: 'bash' })
hljs.registerAliases(['html'], { languageName: 'xml' })
hljs.registerAliases(['yml'], { languageName: 'yaml' })

function CodeBlock({
  code,
  lang,
  streaming
}: {
  code: string
  lang?: string
  streaming?: boolean
}): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  const copy = (): void => {
    window.cove.clipboardWrite(code)
    setCopied(true)
    setTimeout(() => setCopied(false), 1400)
  }

  const highlighted = useMemo(() => {
    // While the message is still streaming, `code` grows every frame — and
    // highlightAuto (which tries every registered language) re-ran on the whole
    // growing block each time, a top CPU cost whenever the agent streams code.
    // Plain text until the block settles; one real highlight at the end.
    if (streaming) return null
    try {
      if (lang && hljs.getLanguage(lang)) {
        return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
      }
      return hljs.highlightAuto(code).value
    } catch {
      return null
    }
  }, [code, lang, streaming])

  return (
    <div className="md-code">
      <div className="md-code-head">
        <span className="md-code-lang">{lang || 'code'}</span>
        <button className="md-code-copy" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        {highlighted ? (
          <code className="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} />
        ) : (
          <code>{code}</code>
        )}
      </pre>
    </div>
  )
}

const isWebImage = (src: string): boolean => /^(https?|data|blob):/i.test(src)

/**
 * The width a reply's picture is read at. It is drawn at most 280x180 CSS px (main.css `.md-img`),
 * so 640 covers a Retina screen; the lightbox reads the file again at full size when opened. It was
 * 1600: each picture in every mounted chat held ~300 KB of base64 in the heap and a decoded
 * 1600 px bitmap (~6 MB) in the window (2026-12-16 RAM investigation).
 */
export const INLINE_IMAGE_WIDTH = 640

/**
 * An image in a reply. A web address loads as it is; a file on this Mac — what
 * an agent means by "here are the screenshots" — is read by main and shown the
 * same way. The window cannot point an <img> at a path on disk itself.
 */
function MdImage({
  src,
  alt,
  baseDir,
  onImage
}: {
  src: string
  alt: string
  baseDir?: string
  /** The picture as shown, and what the agent wrote for it: the file to save. */
  onImage?: (src: string, origin?: string) => void
}): React.JSX.Element | null {
  const web = isWebImage(src)
  const key = pictureKey(src, baseDir)
  const [local, setLocal] = useState<string | null | undefined>(
    () => keptPicture(key) ?? (keptGone(key) === undefined ? undefined : null)
  )
  const holder = useRef<HTMLSpanElement>(null)
  const [, setRoom] = useState(0)
  // The file is gone and no copy of it was kept: said in words, not a bare chip.
  const [gone, setGone] = useState(() => keptGone(key) ?? false)
  useEffect(() => {
    if (web) return
    let alive = true
    let there = false
    // Never drawn before: the room it will take, long before it is decoded.
    if (!keptSize(key) && keptGone(key) === undefined)
      void window.cove
        .fileLook(src, baseDir)
        .then((r) => {
          if (there || !alive || !r || !('size' in r)) return
          expectSize(key, r.size, INLINE_IMAGE_WIDTH)
          noteSettling(holder.current)
          setRoom((n) => n + 1)
        })
        .catch(() => undefined)
    void window.cove
      .fileThumbnail(src, { base: baseDir, width: INLINE_IMAGE_WIDTH })
      .then(async (r) => {
        there = true
        const data = r && 'data' in r ? `data:${r.mediaType};base64,${r.data}` : null
        // Read again each time it is drawn (the file may be a new picture by now); mostly the same.
        if (data && data === keptPicture(key)) {
          if (alive) setLocal(data)
          return
        }
        if (data) keepPicture(key, data, await sizeOfPicture(data))
        else forgetPicture(key, !!r && 'missing' in r)
        if (!alive) return
        noteSettling(holder.current)
        setGone(!!r && 'missing' in r)
        setLocal(data)
      })
      .catch(() => {
        if (!alive) return
        noteSettling(holder.current)
        setLocal(null)
      })
    return () => {
      alive = false
    }
  }, [src, baseDir, web, key])
  const shown = web ? src : local
  const size = web ? undefined : keptSize(key)
  if (shown === undefined && !size)
    return <span ref={holder} className="md-img-loading" aria-hidden="true" />
  // Not a picture we could read: say which and why, rather than a broken-image
  // icon or a grey chip that looks like something to click.
  if (shown === null)
    return (
      <span
        className="md-img-missing"
        title={src}
        role="img"
        aria-label={`${alt || src.split('/').pop()}: ${gone ? 'picture no longer on disk' : 'picture could not be read'}`}
      >
        <span className="md-img-missing-icon" aria-hidden="true" />
        <span className="md-img-missing-text">
          <span className="md-img-missing-caption">{alt || src.split('/').pop()}</span>
          <span className="md-img-missing-why">
            {gone ? 'Picture no longer on disk' : 'Picture could not be read'}
          </span>
        </span>
      </span>
    )
  // Said outright, so the picture takes its room before it is decoded; the same box its own size
  // gives it under main.css (at most 180 px high in a frame of at most 280).
  const box = (max: number): React.CSSProperties | undefined =>
    size && {
      width: Math.min(size.w, (max * size.w) / size.h),
      aspectRatio: `${size.w} / ${size.h}`
    }
  // Drawn before, its bytes let go since: the room it will take, not a small box that grows.
  if (shown === undefined)
    return (
      <span ref={holder} className="md-img-wrap" aria-hidden="true">
        {onImage ? (
          <span className="md-img-thumb">
            <span className="md-img-hold" style={box(180)} />
          </span>
        ) : (
          <span className="md-img-hold" style={box(Infinity)} />
        )}
      </span>
    )
  if (!onImage) return <img className="md-img" src={shown} alt={alt} style={box(Infinity)} />
  return (
    <span ref={holder} className="md-img-wrap">
      <button
        className="md-img-thumb"
        onClick={() => onImage(shown, src)}
        title={alt ? `${alt} — click to enlarge` : 'Click to enlarge'}
      >
        <img src={shown} alt={alt} style={box(180)} />
      </button>
      <SaveCorner image={{ src: shown, origin: src }} cwd={baseDir} />
    </span>
  )
}

/** Renders assistant text as GitHub-flavored markdown, with copyable code blocks. */
// Stable arrays: a new one each render would make react-markdown start over.
const ARRIVING = [rehypeStreamWords]
const NONE: never[] = []
const GFM = [remarkGfm]

/** What the element renderers below need from the reply they draw. */
interface MdOptions {
  streaming?: boolean
  baseDir?: string
  onImage?: (src: string, origin?: string) => void
  onPdf?: (absPath: string) => void
}
const MdContext = createContext<MdOptions>({})

/*
 * The element renderers are module-level components that read the reply's options from context.
 * They were inline functions in the JSX, a new component type on every render: React then threw the
 * old element away and mounted a new one, so each streamed token re-mounted every picture in the
 * reply (MdImage asked main to decode the file again: 66 % of main's time with a streaming agent's
 * chat open, 2026-11-29) and every code block (its highlight ran again, its Copied state was lost).
 */
function MdCode({
  className,
  children,
  ...props
}: React.ComponentPropsWithoutRef<'code'> & { node?: unknown }): React.JSX.Element {
  const { streaming } = useContext(MdContext)
  const match = /language-(\w+)/.exec(className || '')
  const text = String(children)
  const raw = text.replace(/\n$/, '')
  // Fenced blocks carry a language or end in a newline (even a one-line block with no
  // language: markdown turns a line break inside inline code into a space, so inline
  // code never has one). Testing `raw` missed the one-liners: they rendered as a bare
  // <pre> with no box and no space before the next paragraph.
  const isBlock = match || text.includes('\n')
  if (isBlock) return <CodeBlock code={raw} lang={match?.[1]} streaming={streaming} />
  return (
    <code className="md-inline-code" {...props}>
      {children}
    </code>
  )
}

// A screenshot in a reply used to fill the whole bubble width, pushing
// the text around it apart. In the chat it is a preview; the click
// opens it full size.
function MdImg({ src, alt }: React.ComponentPropsWithoutRef<'img'>): React.JSX.Element | null {
  const { baseDir, onImage, onPdf } = useContext(MdContext)
  if (typeof src !== 'string' || !src) return null
  if (isPdfTarget(src)) return <PdfCard src={src} label={alt} baseDir={baseDir} onOpen={onPdf} />
  return <MdImage src={src} alt={alt ?? ''} baseDir={baseDir} onImage={onImage} />
}

function MdLink({ children, href }: React.ComponentPropsWithoutRef<'a'>): React.JSX.Element {
  const { baseDir, onPdf } = useContext(MdContext)
  // A link to a PDF on this Mac is a card that opens it, not a link to nowhere.
  if (href && isPdfTarget(href)) {
    const label = typeof children === 'string' ? children : undefined
    return <PdfCard src={href} label={label} baseDir={baseDir} onOpen={onPdf} />
  }
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
}

const COMPONENTS: Components = { code: MdCode as never, img: MdImg as never, a: MdLink as never }
// The default drops file:// and bare paths from image sources; those are
// exactly the ones MdImage reads from disk. Links keep the safe default.
const URL_TRANSFORM = (url: string, key: string): string =>
  key === 'src' || (key === 'href' && isPdfTarget(url)) ? url : defaultUrlTransform(url)

export const Markdown = memo(function Markdown({
  text,
  streaming,
  arriving,
  onImage,
  onPdf,
  baseDir
}: {
  /** Open a PDF a reply links to (shown as a card). Without it the card only shows. */
  onPdf?: (absPath: string) => void
  /** The chat's folder: where a relative image path in a reply is looked for. */
  baseDir?: string
  text: string
  /** The bubble is still receiving tokens — defer expensive syntax highlight. */
  streaming?: boolean
  /** The reply is being written: each new word comes in out of a blur
   *  (lib/stream-words.ts), and a soft dot marks where it has got to. */
  arriving?: boolean
  /** Show images as a small thumbnail that calls this with the full image —
   *  the chat's lightbox. Without it (a file viewer) they render full width. */
  onImage?: (src: string, origin?: string) => void
}): React.JSX.Element {
  const options = useMemo(
    () => ({ streaming, baseDir, onImage, onPdf }),
    [streaming, baseDir, onImage, onPdf]
  )
  return (
    <div className={arriving ? 'md md-arriving' : 'md'}>
      <MdContext.Provider value={options}>
        <ReactMarkdown
          remarkPlugins={GFM}
          rehypePlugins={arriving ? ARRIVING : NONE}
          urlTransform={URL_TRANSFORM}
          components={COMPONENTS}
        >
          {spacedImagePaths(picturePathsToImages(text))}
        </ReactMarkdown>
      </MdContext.Provider>
    </div>
  )
})
