// Writes docs/hero-app.js: the landing hero's Mac window as the REAL app draws it. Every step of the story (landing-hero-scenes.mjs)
// is shown in a hidden test copy of the built app; what is kept is the app's own markup (step one whole, then only what changed)
// and the app's own CSS rules that match it. docs/hero-live.js plays it. Run again when the app's look changes:
//   npx electron-vite build && node scripts/landing-hero-capture.mjs [folder for pictures of the real app]
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { openDemo } from './landing-hero-app.mjs'
import { projects, steps, settled } from './landing-hero-scenes.mjs'

const docs = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs')
const shots = process.argv[2] && resolve(process.argv[2])
if (shots) mkdirSync(shots, { recursive: true })
const W = 1320, H = 825

/** In the page: which style rules match what is on screen, in this theme (indexes into one flat list, the same every time). */
const matchRules = (state) => {
  const all = [], hit = new Set()
  const walk = (rules, wrap) => {
    for (const r of rules) {
      if (r instanceof CSSMediaRule) {
        const m = r.conditionText
        if (/prefers-reduced-motion/.test(m)) walk(r.cssRules, [...wrap, `@media ${m}`])
        else if (matchMedia(m).matches) walk(r.cssRules, wrap) // this window's size, whatever the visitor's is
        else skip(r.cssRules)
      } else if (r instanceof CSSContainerRule) walk(r.cssRules, [...wrap, `@container ${r.conditionText}`])
      else if (r instanceof CSSKeyframesRule) all.push({ key: r.name, css: r.cssText })
      else if (r instanceof CSSStyleRule) {
        const n = all.length, keep = r.selectorText.split(/,(?![^(]*\))/).map((s) => s.trim()).filter((s) => !/:(hover|active|focus|focus-visible|focus-within)\b|::(-webkit-scrollbar|selection|placeholder-x)/.test(s.replace(/:not\([^)]*\)/g, '')))
        const good = keep.filter((s) => { try { return !!document.querySelector(s.replace(/::[a-z-]+(\([^)]*\))?/g, '').replace(/([ >+~])$/, '$1*') || '*') } catch { return true } })
        all.push({ wrap, sel: r.selectorText, body: r.style.cssText })
        good.forEach((s) => hit.add(n + '|' + s))
      }
    }
  }
  const skip = (rules) => { for (const r of rules) if (r.cssRules && !(r instanceof CSSStyleRule)) skip(r.cssRules); else all.push(null) }
  for (const s of document.styleSheets) walk(s.cssRules, [])
  return { hit: [...hit], all: state ? all : null }
}

/** In the page: the markup of what is on screen, without what cannot be seen, private paths, or the app's own bookkeeping. */
const takeMarkup = ({ keep, title }) => {
  const root = document.querySelector('.app'), again = new Set(keep)
  const out = (e) => {
    if (e.nodeType === 3) return document.createTextNode(e.data)
    if (e.nodeType !== 1) return null
    const cs = getComputedStyle(e), svg = e instanceof SVGElement
    if (cs.display === 'none' || (!svg && cs.visibility === 'hidden' && !e.querySelector('*'))) return null
    const c = document.createElementNS(e.namespaceURI, e.localName)
    for (const a of e.attributes) if (svg || ['class', 'style', 'src', 'placeholder', 'rows', 'type', 'disabled'].includes(a.name) || again.has(a.name)) c.setAttribute(a.name, a.value)
    if (e.scrollTop) c.setAttribute('data-top', Math.round(e.scrollTop))
    if (e.offsetWidth - e.clientWidth === 10 && getComputedStyle(e).overflowY !== 'visible') c.setAttribute('data-bar', '') // the room its scrollbar takes
    for (const k of e.childNodes) { const x = out(k); if (x) c.append(x) }
    return c
  }
  const c = out(root); c.normalize()
  c.querySelectorAll('.workspace-path').forEach((p) => { p.textContent = '~/' + root.ownerDocument.querySelector('.workspace-title').textContent })
  const text = document.createTreeWalker(c, NodeFilter.SHOW_TEXT)
  while (text.nextNode()) text.currentNode.data = text.currentNode.data.replace(/^New tab$/, title || 'New tab').replace(/^Type an address$/, '').replace(/Today \d+:\d+ [AP]M/, 'Today 9:41 AM')
  return c.outerHTML
}

/** In any page: what turns one markup into the next, as small edits. */
const makeDiffs = (list) => {
  const parse = (s) => { const t = document.createElement('template'); t.innerHTML = s; return t.content.firstChild }
  const html = (n) => (n.nodeType === 3 ? '#' + n.data : n.outerHTML)
  const attrs = (e) => Object.fromEntries([...e.attributes].map((a) => [a.name, a.value]))
  const diff = (a, b, path, ops) => {
    if (html(a) === html(b)) return
    const A = attrs(a), B = attrs(b), set = {}
    for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) if (A[k] !== B[k]) set[k] = B[k] ?? null
    if (Object.keys(set).length) ops.push(['a', path, set])
    const x = [...a.childNodes], y = [...b.childNodes]
    const same = (m, n) => m.nodeType === n.nodeType && (m.nodeType === 3 ? m.data === n.data : m.localName === n.localName && (m.getAttribute('class') || '').split(' ')[0] === (n.getAttribute('class') || '').split(' ')[0] && m.getAttribute('data-chat') === n.getAttribute('data-chat') && m.getAttribute('data-key') === n.getAttribute('data-key'))
    let s = 0, e = 0
    while (s < x.length && s < y.length && same(x[s], y[s])) s++
    while (e < x.length - s && e < y.length - s && same(x.at(-1 - e), y.at(-1 - e))) e++
    if (x.length - s - e || y.length - s - e) ops.push(['c', path, s, x.length - s - e, y.slice(s, y.length - e).map((n) => (n.nodeType === 3 ? n.data.replace(/&/g, '&amp;').replace(/</g, '&lt;') : n.outerHTML))])
    y.forEach((n, i) => { const m = i < s ? x[i] : i >= y.length - e ? x[x.length - (y.length - i)] : null; if (m && n.nodeType === 1) diff(m, n, [...path, i], ops) })
  }
  const els = list.map(parse)
  return els.slice(1).map((b, i) => { const ops = []; diff(els[i], b, [], ops); return ops })
}

const d = await openDemo(projects), { page } = d
try {
  await page.setViewportSize({ width: W, height: H })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false })
  // Attribute names the app's CSS looks at: only those stay on the markup.
  const keep = await page.evaluate(() => [...new Set([...document.styleSheets].flatMap((s) => [...s.cssRules].map((r) => r.cssText).join('').match(/\[([a-z-]+)[\]=^*~$|]/g) || []).map((x) => x.slice(1, -1)))].filter((a) => a !== 'data-testid' && a !== 'title').concat('data-chat'))
  const seen = new Set(), taken = []
  let all
  for (const step of steps) {
    const now = settled.map((s, i) => (i === step.project ? step.agents : s))
    await d.state(now)
    await d.show(step.project, { main: step.talk }, 'light', step.page)
    const look = async (t) => {
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); document.activeElement?.blur() }, t); await page.waitForTimeout(350)
      const m = await page.evaluate(matchRules, !all); all ??= m.all; m.hit.forEach((x) => seen.add(x))
      if (shots) writeFileSync(join(shots, `app-${step.id}-${t}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    }
    await look('dark'); await look('light')
    const html = await page.evaluate(takeMarkup, { keep, title: { report: 'November expenses.pdf', dinners: 'Dinners' }[step.page] })
    // Where the page beside the chat sits: the hero draws the made-up report and dinners there (the app shows it in a native view).
    const hole = step.page ? await page.evaluate(() => { const c = [...document.querySelectorAll('.split-side.desk')].find((e) => e.getBoundingClientRect().width > 50)?.getBoundingClientRect(); return c && [c.x, c.y, c.width, c.height].map(Math.round) }) : null
    taken.push({ id: step.id, page: step.page || null, hole, html })
    console.log(step.id, html.length, hole)
    if (step.press) { await page.locator('.easy-msg .easy-choices button:visible', { hasText: step.press }).first().click(); await page.waitForTimeout(1200) }
  }
  const diffs = await page.evaluate(makeDiffs, taken.map((t) => t.html))

  // The styles: rules that matched, the shadow root's own names for html and body, only the variables and animations in use.
  const by = new Map()
  for (const x of seen) { const i = x.indexOf('|'), n = +x.slice(0, i); by.set(n, [...(by.get(n) || []), x.slice(i + 1)]) }
  const px = (css) => css.replace(/(-?[\d.]+)d?vw\b/g, (_, n) => (n * W) / 100 + 'px').replace(/(-?[\d.]+)d?vh\b/g, (_, n) => (n * H) / 100 + 'px')
  const name = (s) => s.replace(/:root\b/g, '.hl-root').replace(/(^|[\s,(>])html(?![\w-])/g, '$1.hl-root').replace(/(^|[\s,(>])body(?![\w-])/g, '$1.hl-body').replace(/(^|[\s,(>])#root\b/g, '$1.hl-body').replace(/^\[data-(theme|accent|platform)/, '.hl-root[data-$1')
  let rules = [...by].sort((a, b) => a[0] - b[0]).map(([n, sels]) => ({ wrap: all[n].wrap, sel: sels.map(name).join(','), body: all[n].body }))
  const text = () => rules.map((r) => r.body).join(';') + taken.map((t) => t.html).join('')
  for (let before = -1, body = text(); before !== body.length; ) {
    before = body.length
    const used = new Set(body.match(/var\(\s*--[\w-]+/g)?.map((v) => v.replace(/var\(\s*/, '')))
    rules = rules.map((r) => ({ ...r, body: r.body.replace(/(^|;\s*)(--[\w-]+):[^;]*(?=;|$)/g, (m, p, v) => (used.has(v) ? m : '')).replace(/^;\s*/, '') })).filter((r) => r.body.trim())
    body = text()
  }
  const anim = all.filter((r) => r?.key && new RegExp(`\\b${r.key}\\b`).test(rules.map((r) => r.body.match(/animation[^;]*/g)?.join(' ') || '').join(' ')))
  let css = rules.map((r) => r.wrap.map((w) => w + '{').join('') + `${r.sel}{${px(r.body)}}` + '}'.repeat(r.wrap.length)).join('\n') + '\n' + [...new Set(anim.map((a) => a.css.replace(/\s+/g, ' ')))].join('\n')
  const out = { w: W, h: H, css, first: taken[0].html, steps: taken.map((t, i) => ({ id: t.id, page: t.page, hole: t.hole, ops: i ? diffs[i - 1] : [] })) }
  const js = `/* Made by app/scripts/landing-hero-capture.mjs from the real app; do not edit by hand. Invented projects and names. */\nwindow.__heroApp=${JSON.stringify(out).replace(/<\/script/g, '<\\/script')}\n`
  if (/\/Users\/|\/var\/folders|cove-|hero-app-/.test(js.replace(/var\(--[^)]*\)/g, ''))) console.log('CHECK: a path is in the output:', js.match(/.{60}(\/Users\/|\/var\/folders|hero-app-).{40}/)?.[0])
  writeFileSync(join(docs, 'hero-app.js'), js)
  console.log(`css ${css.length}, first ${taken[0].html.length}, ops ${JSON.stringify(diffs).length}, file ${js.length}, gzip ${gzipSync(js).length}`)
} finally { await d.close() }
