// Writes docs/hero-app.js (the styles and the first slide) and docs/hero-more.js (the other slides, fetched after the first
// one plays): the landing hero's Mac window as the REAL app draws it. Every step of the story (landing-hero-scenes.mjs)
// is shown in a hidden test copy of the built app; what is kept is the app's own markup (step one whole, then only what changed)
// and the app's own CSS rules that match it. docs/hero-live.js plays it. Run again when the app's look changes:
//   npx electron-vite build && node scripts/landing-hero-capture.mjs [folder for pictures of the real app]
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { openDemo } from './landing-hero-app.mjs'
import { projects, steps, settled, everyday, chats } from './landing-hero-scenes.mjs'
import { pages, css as pageCss } from './landing-hero-pages.mjs'

const docs = resolve(dirname(fileURLToPath(import.meta.url)), '../../docs')
const shots = process.argv[2] && resolve(process.argv[2])
if (shots) mkdirSync(shots, { recursive: true })
const W = 1200, H = 750
// The pictures in the replies: files for the app to read, and their copies in docs/shots for the page.
const pics = mkdtempSync(join(tmpdir(), 'hero-pics-'))
execFileSync(process.execPath, [join(import.meta.dirname, 'landing-hero-pictures.mjs'), pics])
const shown = {}
const real = (text) => text.replace(/!\[([^\]]*)\]\(pic:(\w+)\)/g, (_, alt, name) => { shown[alt] = `shots/hero-pic-${name}.webp`; return `![${alt}](${pics}/${name}.png)` })

/** In the page: which style rules match what is on screen, in this theme (indexes into one flat list, the same every time). */
const matchRules = (state) => {
  const all = [], hit = new Set()
  const walk = (rules, wrap) => {
    for (const r of rules) {
      if (r instanceof CSSMediaRule) {
        const m = r.conditionText
        if (/prefers-reduced-motion/.test(m)) walk(r.cssRules, [...wrap, `@media ${m}`])
        else if (/prefers-color-scheme/.test(m)) walk(r.cssRules, [...wrap, /dark/.test(m) ? '@dark' : '@light']) // follows the hero's own Light / Dark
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
const takeMarkup = ({ keep, title, name, address, shown }) => {
  const root = document.querySelector('.app'), again = new Set(keep)
  const out = (e) => {
    if (e.nodeType === 3) return document.createTextNode(e.data)
    if (e.nodeType !== 1) return null
    const cs = getComputedStyle(e), svg = e instanceof SVGElement
    if (cs.display === 'none' || (!svg && cs.visibility === 'hidden' && !e.querySelector('*'))) return null
    const c = document.createElementNS(e.namespaceURI, e.localName)
    for (const a of e.attributes) if (svg || ['class', 'style', 'src', 'placeholder', 'rows', 'type', 'disabled'].includes(a.name) || again.has(a.name)) c.setAttribute(a.name, a.value)
    if (shown[e.alt]) c.setAttribute('src', shown[e.alt])
    if (e.scrollTop) c.setAttribute('data-top', Math.round(e.scrollTop))
    if (e.offsetWidth - e.clientWidth === 10 && getComputedStyle(e).overflowY !== 'visible') c.setAttribute('data-bar', '') // the room its scrollbar takes
    for (const k of e.childNodes) { const x = out(k); if (x) c.append(x) }
    return c
  }
  const c = out(root); c.normalize()
  c.querySelectorAll('.workspace-path').forEach((p) => { p.textContent = '~/' + name })
  const text = document.createTreeWalker(c, NodeFilter.SHOW_TEXT)
  while (text.nextNode()) text.currentNode.data = text.currentNode.data.replace(/^New tab$/, title || 'New tab').replace(/^Type an address$/, address || '').replace(/Today \d+:\d+ [AP]M/, 'Today 9:41 AM')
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
  const take = async (id, name, { title, page: shows, address } = {}) => {
    // The page beside the chat: where it sits, and nothing of the app's own empty browser under it (it would show through a fade).
    const hole = shows === 'sim' || address === undefined && !title && shows ? await page.evaluate(() => {
      const s = [...document.querySelectorAll('.sim-screen')].find((e) => e.getBoundingClientRect().width > 50), c = s.getBoundingClientRect()
      return [c.x, c.y, c.width, c.height].map((n) => +n.toFixed(1)).concat(getComputedStyle(s).borderRadius)
    }) : title ? await page.evaluate(() => {
      const side = [...document.querySelectorAll('.split-side.desk')].find((e) => e.getBoundingClientRect().width > 50), c = side.getBoundingClientRect()
      const clear = (e) => { for (const k of e.children) { const r = k.getBoundingClientRect(); if (r.top >= c.top + 38) k.style.display = 'none'; else if (r.bottom > c.top + 40) clear(k) } }
      clear(side)
      return [c.x, c.y, c.width, c.height].map(Math.round)
    }) : null
    const look = async (t) => {
      await page.emulateMedia({ colorScheme: t })
      await page.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); document.activeElement?.blur() }, t); await page.waitForTimeout(350)
      const m = await page.evaluate(matchRules, !all); all ??= m.all; m.hit.forEach((x) => seen.add(x))
      if (shots) writeFileSync(join(shots, `app-${id}-${t}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    }
    await look('dark'); await look('light')
    const html = await page.evaluate(takeMarkup, { keep, title, name, address, shown })
    taken.push({ id, page: shows || null, hole, html })
    console.log(id, html.length, hole)
  }
  const only = process.env.HERO_ONLY?.split(',') // some slides only, to look at (writes nothing in docs)
  if (!only) for (const step of steps) {
    await d.state(settled.map((s, i) => (i === step.project ? step.agents : s)))
    await d.show(step.project, { main: step.talk.map((x) => (x.msg ? { ...x, msg: { ...x.msg, text: real(x.msg.text) } } : x)) })
    await take(step.id, projects[step.project].name)
    if (step.press) { await page.locator('.easy-msg .easy-choices button:visible', { hasText: step.press }).first().click(); await page.waitForTimeout(1200) }
  }
  // The landing shows these people no Conductor: the app's offer to start one stays out of the picture.
  const plain = () => page.evaluate(() => { const c = document.querySelector('[data-testid="sidebar-conductor-empty"]'); if (c) c.style.display = 'none'
    // Three chats in a window this small: the buttons that only show under the pointer leave their room to the chats' names.
    for (const b of document.querySelectorAll('.tile-tools > *')) if (getComputedStyle(b).opacity === '0' || getComputedStyle(b.parentElement).opacity === '0') b.style.display = 'none' })
  // The everyday chat: one agent, one turn, one question before the email goes out.
  if (!only) {
    const p = everyday, day = await d.plainChats({ space: p.space, project: p.project, chats: [p.title], before: [p.before], others: p.chats, home: true }), e = day.talks[0]
    await e.ask(p.asks)
    e.words(p.first)
    for (let i = 1; i < 14; i++) e.tool('Read', { file_path: `/Home/Receipts/receipt-${i}.jpg` }, 'ok')
    const last = e.tool('Read', { file_path: '/Home/Receipts/receipt-14.jpg' })
    await page.waitForTimeout(2000); await plain(); await take('receipts', p.project)
    e.result(last, 'ok'); e.tool('Write', { file_path: `/Home/${p.title}.pdf`, content: 'x' }, 'ok'); e.words(real(p.ready))
    const mail = e.tool('mcp__cove-browser__mail_send', p.mail), pdf = { title: p.title + '.pdf', page: 'report' }
    await page.locator('.tile-browser-btn:visible').click(); await page.waitForTimeout(1200)
    await day.send('guardrail:ask', { requestId: 'r1', workspaceId: day.ws, sessionId: e.chat, toolName: 'mcp__cove-browser__mail_send', kind: 'permission', preview: p.preview })
    await page.waitForTimeout(1500); await plain(); await take('send-ask', p.project, pdf)
    await day.send('guardrail:resolved', { requestId: 'r1' }); e.result(mail, 'sent'); e.words(p.sent); e.end()
    await page.waitForTimeout(2500); await plain(); await take('sent', p.project, pdf)
  }

  // The other slides: normal chats, played turn by turn.
  await d.simulator()
  for (const c of chats.filter((x) => !only || only.includes(x.key))) {
    const list = c.chats || [c]
    const h = await d.plainChats({ ...c, name: 'Launch day', chats: list.map((x) => x.title), before: list.map((x) => x.before) })
    for (const [i, x] of list.entries()) await h.talks[i].ask(x.asks)
    if (c.pane === 'browser') { await page.locator('.tile-browser-btn:visible').first().click(); await page.waitForTimeout(1200) }
    const open = list.map(() => null)
    for (const t of c.turns) {
      if (t.press) { await page.locator('.easy-choices button:visible', { hasText: t.press }).first().click(); await page.mouse.move(900, 1); await page.waitForTimeout(1200) }
      for (const [i, one] of (t.in || [t]).entries()) {
        if (!one) continue
        const k = h.talks[i]
        if (open[i]) { k.result(open[i], 'ok'); open[i] = null }
        for (const [name, input] of one.does || []) k.tool(name, input, 'ok')
        k.words(real(one.says))
        if (one.then) open[i] = k.tool(...one.then); else k.end()
      }
      await page.waitForTimeout(2500); await plain()
      await take(t.id, c.project, c.pane === 'sim' ? { page: t.page } : c.pane ? { page: t.page, title: c.tab, address: c.address } : {})
    }
  }
  if (only) process.exitCode = 0
  else {
  // Each slide starts from its own whole markup, so any of them can be opened alone.
  const groups = [steps.map((s) => s.id), ['receipts', 'send-ask', 'sent'], ...chats.map((c) => c.turns.map((t) => t.id))].map((ids) => ids.map((id) => taken.find((t) => t.id === id)))
  const slides = []
  for (const g of groups) { const diffs = await page.evaluate(makeDiffs, g.map((t) => t.html)); slides.push({ first: g[0].html, steps: g.map((t, i) => ({ id: t.id, page: t.page, hole: t.hole, ops: i ? diffs[i - 1] : [] })) }) }

  // The styles: rules that matched, the shadow root's own names for html and body, only the variables and animations in use.
  const by = new Map()
  for (const x of seen) { const i = x.indexOf('|'), n = +x.slice(0, i); by.set(n, [...(by.get(n) || []), x.slice(i + 1)]) }
  const px = (css) => css.replace(/(-?[\d.]+)d?vw\b/g, (_, n) => (n * W) / 100 + 'px').replace(/(-?[\d.]+)d?vh\b/g, (_, n) => (n * H) / 100 + 'px')
  const name = (s) => s.replace(/:root\b/g, '.hl-root').replace(/(^|[\s,(>])html(?![\w-])/g, '$1.hl-root').replace(/(^|[\s,(>])body(?![\w-])/g, '$1.hl-body').replace(/(^|[\s,(>])#root\b/g, '$1.hl-body').replace(/^\[data-(theme|accent|platform)/, '.hl-root[data-$1')
  let rules = [...by].sort((a, b) => a[0] - b[0]).map(([n, sels]) => {
    const theme = all[n].wrap.find((w) => w === '@dark' || w === '@light'), on = theme && (theme === '@dark' ? '.hl-root.dark' : '.hl-root:not(.dark)')
    return { wrap: all[n].wrap.filter((w) => w !== theme), sel: sels.map(name).map((x) => (!on ? x : x.startsWith('.hl-root') ? on + x.slice(8) : `${on} ${x}`)).join(','), body: all[n].body }
  })
  const text = () => rules.map((r) => r.body).join(';') + taken.map((t) => t.html).join('')
  for (let before = -1, body = text(); before !== body.length; ) {
    before = body.length
    const used = new Set(body.match(/var\(\s*--[\w-]+/g)?.map((v) => v.replace(/var\(\s*/, '')))
    rules = rules.map((r) => ({ ...r, body: r.body.replace(/(^|;\s*)(--[\w-]+):[^;]*(?=;|$)/g, (m, p, v) => (used.has(v) ? m : '')).replace(/^;\s*/, '') })).filter((r) => r.body.trim())
    body = text()
  }
  const anim = all.filter((r) => r?.key && new RegExp(`\\b${r.key}\\b`).test(rules.map((r) => r.body.match(/animation[^;]*/g)?.join(' ') || '').join(' ')))
  let css = rules.map((r) => r.wrap.map((w) => w + '{').join('') + `${r.sel}{${px(r.body)}}` + '}'.repeat(r.wrap.length)).join('\n') + '\n' + [...new Set(anim.map((a) => a.css.replace(/\s+/g, ' ')))].join('\n')
  const more = { slides: slides.slice(1), pages, css: pageCss }
  const files = [['hero-app.js', '__heroApp', { w: W, h: H, css, slides: slides.slice(0, 1) }], ['hero-more.js', '__heroMore', more]]
  for (const [file, name, out] of files) {
    const js = `/* Made by app/scripts/landing-hero-capture.mjs from the real app; do not edit by hand. Invented projects and names. */\nwindow.${name}=${JSON.stringify(out).replace(/<\/script/g, '<\\/script')}\n`
    if (/\/Users\/|\/var\/folders|cove-|hero-app-/.test(js.replace(/var\(--[^)]*\)/g, ''))) console.log('CHECK: a path is in the output:', js.match(/.{60}(\/Users\/|\/var\/folders|hero-app-).{40}/)?.[0])
    writeFileSync(join(docs, file), js)
    console.log(`${file} ${js.length}, gzip ${gzipSync(js).length}`)
  }
  }
} catch (err) { if (shots) await page.screenshot({ path: join(shots, 'failed.png') }).catch(() => {}); throw err } finally { await d.close(); rmSync(pics, { recursive: true, force: true }) }
