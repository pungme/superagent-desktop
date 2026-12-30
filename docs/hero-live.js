/* The hero, alive. The Mac window is the real app: its own markup and styles, taken from a hidden test copy with invented
   projects (docs/hero-app.js, made by app/scripts/landing-hero-capture.mjs) and played step by step in a shadow root, so neither
   page can touch the other's styles. The iPhone shows pictures of the real iPhone app at the same steps (shots/hero-ios-*).
   Two examples. Building software: the Conductor hands three jobs to agents, asks one question and reports back. Everyday jobs:
   one normal chat, no Conductor, makes an expense report and asks once before it emails it.
   The names under the window say which one plays: the current one fills up, a click goes there. It all waits while out of sight.
   Only the page beside the chat is drawn here (the app shows it in a native view, which has no markup).
   Phone widths show the iPhone app instead of a window too small to read. Reduced motion holds each example still; the
   pictures shots/hero-conductor-* stay for no-JS. All names and numbers are made up. */
(() => {
  const mock = document.querySelector('.mock'), win = mock && mock.querySelector('.mock-win')
  if (!win) return
  const reduce = matchMedia('(prefers-reduced-motion: reduce)'), narrow = matchMedia('(max-width: 734px)')
  const base = document.currentScript ? document.currentScript.src.replace(/[^/]*$/, '') : ''

  /* ---------- around the app: the window's place, the page beside the chat, a finger's touch ---------- */
  const outer = `
.mock.live .mock-mac, .mock.live .mock-phone { display: none; }
.hl-mac { position: absolute; inset: 0; border-radius: 12px; box-shadow: 0 0 0 1px rgba(0,0,0,.1), 0 50px 100px -30px rgba(30,30,60,.45), 0 18px 40px -20px rgba(30,30,60,.3); }
.hl-phone { position: absolute; z-index: 2; left: -6%; bottom: -24px; width: 18.5%; max-width: 211px; aspect-ratio: 600 / 1227; filter: drop-shadow(0 30px 40px rgba(20,20,40,.35)); }
.hl-phone > .fr { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.hl-screen { position: absolute; left: 5.333%; top: 2.5%; width: 89.333%; height: 94.98%; border-radius: 12.4% / 5.72%; overflow: hidden; background: #fff; } .mock[data-theme="dark"] .hl-screen { background: #1e1e20; }
.hl-screen img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: top; opacity: 0; transition: opacity .45s ease; } .hl-screen img.on { opacity: 1; } .hl-screen.apart img { transition-duration: .22s; }
@media (max-width: 734px) { .mock.live .mock-win { display: none; } .mock.live .hl-phone { display: block; position: relative; left: auto; bottom: auto; width: min(100%, 340px); max-width: none; margin: 0 auto; } }
@media (prefers-reduced-motion: reduce) { .hl-screen img { transition: none; } }`
  const inner = `
:host { all: initial; }
.hl-clip { position: absolute; inset: 0; border-radius: 12px; overflow: hidden; }
.hl-root { position: relative; transform-origin: 0 0; overflow: hidden; pointer-events: none; user-select: none; -webkit-user-select: none; }
.hl-clip > .hl-root { background: #f3f3f5; } .hl-clip > .hl-root.dark { background: #17181c; }
[data-bar] { border-right: 10px solid transparent !important; } /* the room the app keeps for its scrollbar */
.hl-root, .hl-body { display: block; margin: 0; }
.hl-root * { scrollbar-width: none; } .hl-root *::-webkit-scrollbar { display: none; }
.hl-body { width: 100%; height: 100%; }
.hl-lights { position: absolute; z-index: 60; left: 19px; top: 19px; display: flex; gap: 8px; } .hl-lights i { width: 12px; height: 12px; border-radius: 6px; }
.hl-side-page { position: absolute; z-index: 20; overflow: hidden; background: #fff; color: #1d1d1f; font: 14px/1.45 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif; -webkit-font-smoothing: antialiased; }
.hl-side-page * { box-sizing: border-box; } .hl-side-page svg { display: block; fill: none; stroke: currentColor; stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; } .hl-side-page b { font-weight: 650; }
.hl-touch { position: absolute; z-index: 90; width: 46px; height: 46px; margin: -23px 0 0 -23px; border-radius: 23px; background: rgba(120,120,130,.5); pointer-events: none; }
/* the PDF */
.hl-pdfbar { height: 44px; background: #3b3b3d; color: #f1f1f3; display: flex; align-items: center; justify-content: space-between; padding: 0 20px; font-size: 13.5px; } .hl-pdfbar span { display: flex; gap: 18px; align-items: center; } .hl-pdfbar svg { width: 16px; height: 16px; } .hl-pdfbar em { font-style: normal; background: #1d1d1f; padding: 2px 9px; }
.hl-pdf { position: absolute; left: 0; right: 0; top: 44px; bottom: 0; background: #29292b; overflow: hidden; }
.hl-page { position: absolute; left: 50%; top: 18px; width: 672px; height: 952px; margin-left: -336px; background: #fff; color: #1d1d1f; padding: 36px 48px; box-shadow: 0 10px 30px rgba(0,0,0,.35); transform-origin: 50% 0; transform: scale(var(--fit)); }
.hl-page .hd { display: flex; justify-content: space-between; font-size: 12.5px; color: #6e6e73; }
.hl-page h3 { font: 700 40px/1.1 "New York", ui-serif, Georgia, serif; letter-spacing: -.01em; margin: 8px 0 0; color: #1d1d1f; }
.hl-page .sum { display: flex; margin: 20px 0 0; background: #1d1d1f; color: #fff; border-radius: 14px; padding: 17px 24px; align-items: flex-end; gap: 34px; }
.hl-page .sum small { display: block; font-size: 12px; color: #a1a1a6; line-height: 16px; } .hl-page .sum b { display: block; font-size: 19px; line-height: 24px; margin-top: 3px; } .hl-page .sum div:first-child { margin-right: auto; } .hl-page .sum div:first-child b { font-size: 40px; line-height: 42px; letter-spacing: -.02em; }
.hl-page .bar { display: flex; gap: 3px; height: 12px; margin: 22px 0 10px; } .hl-page .bar i { border-radius: 3px; transform-origin: 0 50%; }
.hl-page .lg { display: flex; justify-content: space-between; font-size: 12.5px; color: #6e6e73; } .hl-page .lg b { display: block; color: #1d1d1f; font-size: 14.5px; } .hl-page .lg i { display: inline-block; width: 9px; height: 9px; border-radius: 3px; margin-right: 6px; }
.hl-page .t { margin-top: 18px; border-top: 1.5px solid #1d1d1f; } .hl-page .t div { display: grid; grid-template-columns: 66px 180px 1fr auto; height: 26px; align-items: center; border-bottom: 1px solid #ececef; font-size: 13px; } .hl-page .t span { color: #6e6e73; } .hl-page .t em { font-style: normal; font-variant-numeric: tabular-nums; } .hl-page .t .tot { border: 0; font-weight: 700; font-size: 15px; height: 40px; }
`

  const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild }
  const svg = (d, vb = 16) => `<svg viewBox="0 0 ${vb} ${vb}">${d}</svg>`

  /* ---------- what gets made ---------- */
  const ROWS = [['3 Nov', 'Coast Rail', 'Train to Porto', '62.40'], ['3 Nov', 'Hotel Miradouro', 'Porto, 2 nights', '238.00'], ['4 Nov', 'Tavola Nova', 'Client lunch', '84.50'], ['5 Nov', 'Hopcab', 'Client visits', '31.80'],
    ['12 Nov', 'Larkwing Air', 'Flights to Madrid', '430.00'], ['12 Nov', 'Casa Olmo', 'Madrid, 1 night', '142.00'], ['13 Nov', 'Mesa Larga', 'Client dinner', '96.20'], ['13 Nov', 'Citycar', 'Airport transfers', '58.00'], ['19 Nov', 'Paperhouse', 'Labels and bags', '47.90'],
    ['24 Nov', 'Roadside Fuel', 'Fuel, Faro trip', '88.60'], ['24 Nov', 'Tollway', 'Tolls', '42.40'], ['25 Nov', 'Hotel Lagoa', 'Faro, 1 night', '54.00'], ['25 Nov', 'Café Amora', 'Coffee tasting', '36.00'], ['28 Nov', 'Fonline', 'Roaming', '74.60']]
  const CATS = [['Travel', 48, '713.20', '#1d1d1f'], ['Hotels', 29, '434.00', '#6e6e73'], ['Client meals', 15, '216.70', '#a8a8ad'], ['Office and other', 8, '122.50', '#d5d5da']]
  const PDF = `<div class="hl-pdfbar"><span>November expenses</span><span><em>1</em>/ 1</span><span>${svg('<path d="M8 2.5v8M4.8 7.6 8 10.8l3.2-3.2M3 13.4h10"/>')}${svg('<path d="M4.5 6V2.5h7V6M4.5 11.5H2.5V6h11v5.5h-2M4.5 9.5h7v4h-7z"/>')}</span></div>
    <div class="hl-pdf"><div class="hl-page"><div class="hd"><span>Expense report</span><span>Sam Rivera</span></div><h3>November expenses</h3>
      <div class="sum"><div><small>To pay back</small><b>€1,486.40</b></div><div><small>Receipts</small><b>14</b></div><div><small>Trips</small><b>3</b></div><div><small>VAT back</small><b>€211.18</b></div></div>
      <div class="bar">${CATS.map((c) => `<i style="flex:${c[1]};background:${c[3]}"></i>`).join('')}</div>
      <div class="lg">${CATS.map((c) => `<div><i style="background:${c[3]}"></i>${c[0]}<b>€${c[2]}</b></div>`).join('')}</div>
      <div class="t">${ROWS.map((r) => `<div><span>${r[0]}</span>${r[1]}<span>${r[2]}</span><em>€${r[3]}</em></div>`).join('')}<div class="tot"><span></span>Total<span></span><em>€1,486.40</em></div></div>
    </div></div>`

  /* ---------- the iPhone ---------- */
  const PHONE = ['jobs', 'asks', 'answered', 'all-done', 'receipts', 'send-ask', 'sent'] // the steps it has a picture of
  const phone = h('<div class="hl-phone" aria-hidden="true"><div class="hl-screen"></div><img class="fr" src="shots/iphone-frame-600.webp" alt="" width="600" height="1227"></div>')
  const screen = phone.firstElementChild
  /** `apart`: another example, so the old picture is gone before the new one comes. Within one example they fade across. */
  const phoneShow = (id, apart) => {
    const t = mock.dataset.theme || 'light', name = `shots/hero-ios-${t}-${id}.webp`
    if (screen.dataset.now === name) return
    screen.dataset.now = name
    const img = new Image(); img.alt = ''; img.src = name; screen.append(img)
    const swap = async () => {
      if (apart) { screen.classList.add('apart'); for (const o of screen.children) o.classList.remove('on'); await new Promise((r) => setTimeout(r, 240)); screen.classList.remove('apart') }
      if (screen.dataset.now !== name) return img.remove(); void img.offsetWidth; img.classList.add('on'); setTimeout(() => { for (const o of [...screen.children]) if (o !== img && screen.dataset.now === name) o.remove() }, 500)
    }
    img.decode().then(swap, () => img.remove())
  }

  /* ---------- the window ---------- */
  let app = null, root = null, tree = null, page = null, at = -1
  const mac = h('<div class="hl-mac" role="img"></div>')
  const shadow = mac.attachShadow({ mode: 'open' })
  const mount = () => {
    app = window.__heroApp
    shadow.append(h(`<style>${inner}</style>`))
    const st = document.createElement('style'); st.textContent = app.css; shadow.prepend(st)
    const clip = h('<div class="hl-clip" inert><div class="hl-root"><div class="hl-body"></div><div class="hl-lights"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div></div></div>')
    shadow.append(clip); root = clip.firstChild; root.style.width = app.w + 'px'; root.style.height = app.h + 'px'
  }
  const fit = () => { if (root && mac.clientWidth) root.style.transform = `scale(${mac.clientWidth / app.w})` }
  const theme = () => { const t = mock.dataset.theme || 'light'; if (root) { root.dataset.theme = t; root.classList.toggle('dark', t === 'dark'); root.style.colorScheme = t } phoneShow(phoneAt) }
  let phoneAt = PHONE[0]
  const find = (path) => path.reduce((n, i) => n.childNodes[i], tree)
  const frag = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content }
  const wide = (el) => el && el.nodeType === 1 && el.animate
  const scrollers = () => [...tree.querySelectorAll('[data-top]')]
  /** The app's markup at step i: from the start, or one step's edits on what is there. */
  const setStep = (i, move, quiet) => {
    const s = app.steps[i], added = []
    const old = move ? new Map([...tree.querySelectorAll('.cr[data-chat]')].map((e) => [e.dataset.chat, e.getBoundingClientRect()])) : null
    const tops = move ? scrollers().map((e) => e.scrollTop) : []
    if (i === 0) { const b = root.querySelector('.hl-body'); b.replaceChildren(frag(app.first)); tree = b.firstChild }
    else for (const [kind, path, a, del, html] of s.ops) {
      const n = find(path)
      if (kind === 'a') { for (const k in a) a[k] === null ? n.removeAttribute(k) : n.setAttribute(k, a[k]) }
      else {
        for (let d = 0; d < del; d++) n.childNodes[a].remove()
        const ref = n.childNodes[a] || null
        for (const x of html) { const f = x ? frag(x) : document.createTextNode(''), els = x ? [...f.childNodes] : []; n.insertBefore(f, ref); added.push(...els) }
      }
    }
    at = i; mock.dataset.step = s.id
    page?.remove(); page = null
    if (s.hole) {
      const [x, y, w, hh] = s.hole
      page = h(`<div class="hl-side-page" style="left:${x}px;top:${y + 39}px;width:${w}px;height:${hh - 39}px;--fit:${((w - 24) / 672).toFixed(4)}">${PDF}</div>`)
      root.append(page)
    }
    scrollers().forEach((e, n) => {
      const to = +e.getAttribute('data-top')
      if (move && tops[n] !== undefined && tops[n] < to) { e.scrollTop = tops[n]; e.scrollTo({ top: to, behavior: 'smooth' }) } else e.scrollTop = to
    })
    if (move) {
      const z = root.getBoundingClientRect().width / app.w || 1
      const moved = new Set()
      for (const e of tree.querySelectorAll('.cr[data-chat]')) {
        const a = old.get(e.dataset.chat), b = e.getBoundingClientRect(); moved.add(e)
        if (a && Math.abs(a.top - b.top) > 1) e.animate([{ transform: `translateY(${(a.top - b.top) / z}px)` }, { transform: 'none' }], { duration: 520, easing: 'cubic-bezier(.22,.8,.24,1)' })
      }
      for (const e of added) if (wide(e) && !moved.has(e) && !e.querySelector('.cr[data-chat]')) e.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 380, easing: 'ease-out' })
    }
    if (quiet) return
    const k = EXAMPLES.findIndex((e) => e.steps.includes(s.id)), other = k !== example
    if (other) { example = k; mac.setAttribute('aria-label', EXAMPLES[k].says) }
    const p = PHONE.includes(s.id) ? s.id : phoneAt
    if (p !== phoneAt || !screen.childElementCount) { phoneAt = p; phoneShow(p, other && !reduce.matches && screen.childElementCount > 0) }
  }

  /* ---------- the story ---------- */
  // How long each step stays, in ms.
  const STAY = { jobs: 3400, asks: 3600, 'tests-pass': 2600, answered: 3000, 'all-done': 3600, receipts: 3400, 'send-ask': 4200, sent: 4200 }
  const PRESS = { 'tests-pass': ['.cr', 'Add an index'], 'send-ask': ['.easy-guard', 'Allow'] }, TAP = 560, FADE = 220
  const EXAMPLES = [
    { steps: ['jobs', 'asks', 'tests-pass', 'answered', 'all-done'], still: 'asks', says: 'Superagent on a Mac. The Conductor hands three jobs to three agents: a failing checkout test, dark mode for settings and a slow search. It shows who is working, asks one question and reports back. The same is on the iPhone.' },
    { steps: ['receipts', 'send-ask', 'sent'], still: 'send-ask', says: 'Superagent on a Mac: one chat. Asked to turn 14 receipts into an expense report, it opens the finished report beside the chat, €1,486.40 in total, and asks before it emails it. The same chat is on the iPhone.' }
  ]
  const names = [...mock.querySelectorAll('.mock-ex button')], fills = names.map((b) => b.querySelector('i'))
  const index = (id) => app.steps.findIndex((s) => s.id === id)
  let example = -1, run = 0, stopped = false, live = false, fill = null
  // Time that stands still while the hero is out of sight, so nothing plays to nobody and the example's bar waits with it.
  const waits = new Set()
  const sleep = (ms) => new Promise((done) => {
    let left = ms, from = 0, id = 0
    const w = { go: () => { from = performance.now(); id = setTimeout(w.end, left) }, hold: () => { clearTimeout(id); left = Math.max(0, left - (performance.now() - from)) }, end: () => { clearTimeout(id); waits.delete(w); done() } }
    waits.add(w); if (live) w.go()
  })
  let seen = false
  const look = () => {
    const now = seen && !document.hidden
    if (now === live) return
    live = now; for (const w of waits) live ? w.go() : w.hold()
    if (fill) live ? fill.play() : fill.pause()
  }
  /** The bar under an example's name: scaled by the compositor, set right at every step. */
  const cost = (id) => STAY[id] + (PRESS[id] ? TAP : 0) + (id === 'send-ask' ? 2 * FADE : FADE / 5)
  const mark = (k) => names.forEach((b, n) => b.setAttribute('aria-pressed', String(n === k)))
  const bar = (id) => {
    const k = EXAMPLES.findIndex((e) => e.steps.includes(id)), all = EXAMPLES[k].steps, at = all.slice(0, all.indexOf(id)).reduce((t, x) => t + cost(x), 0)
    if (!fills[k]) return
    if (!fill || fill.k !== k) {
      fill?.cancel(); mark(k)
      fill = fills[k].animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: all.reduce((t, x) => t + cost(x), 0), fill: 'both' }); fill.k = k
      if (!live) fill.pause()
    }
    if (Math.abs(fill.currentTime - at) > 400 || fill.currentTime < at) fill.currentTime = at
  }
  /** A press where the app has the button, then the step that follows from it. */
  const press = async (el) => {
    if (!el) return
    const r = el.getBoundingClientRect(), o = root.getBoundingClientRect(), z = o.width / app.w || 1
    const t = h(`<span class="hl-touch" style="left:${(r.left + r.width / 2 - o.left) / z}px;top:${(r.top + r.height / 2 - o.top) / z}px"></span>`)
    root.append(t)
    t.animate([{ transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1)', opacity: 1, offset: .3 }, { transform: 'scale(1.5)', opacity: 0 }], { duration: 650, easing: 'ease-out', fill: 'forwards' })
    el.animate([{ transform: 'none' }, { transform: 'scale(.97)' }, { transform: 'none' }], { duration: 300, delay: 120 })
    await sleep(TAP); t.remove()
  }
  const button = ([scope, word]) => [...tree.querySelectorAll(scope + ' button')].find((b) => b.textContent.trim().startsWith(word))
  /** Straight to step i, whatever is on screen: the markup is edits on edits, so it is built up out of sight. */
  const build = (i) => { for (let n = 0; n <= i; n++) setStep(n, false, n < i) }
  /** Another example (the whole window) or a page opening beside the chat: what was there is gone before the new comes. */
  const cross = async (whole, change, ok) => {
    const part = () => (whole ? [tree, page] : [tree.querySelector('.content'), page]).filter(Boolean)
    const out = part().map((e) => e.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE, fill: 'forwards' }))
    await sleep(FADE)
    if (ok()) { change(); part().forEach((e) => e.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320 })) }
    out.forEach((a) => a.cancel())
  }
  /** Plays from step `from` to the end, then round again, until something else is asked for. */
  const play = async (from) => {
    const me = ++run, ok = () => !stopped && me === run
    for (const w of [...waits]) w.end()
    for (let i = from; ok(); i = (i + 1) % app.steps.length) {
      const s = app.steps[i], before = at >= 0 ? app.steps[at] : null, next = at === i - 1
      const whole = !before || EXAMPLES.findIndex((e) => e.steps.includes(s.id)) !== example
      if (at !== i || i !== from) {
        bar(s.id)
        if (whole || !next || !!s.hole !== !!before.hole) await cross(whole || !next, () => (next ? setStep(i, false) : build(i)), ok)
        else setStep(i, true)
      } else bar(s.id)
      if (!ok()) return
      await sleep(STAY[s.id]); if (!ok()) return
      if (PRESS[s.id]) await press(button(PRESS[s.id]))
    }
  }

  /* ---------- start ---------- */
  /** Reduced motion: one still per example; only the current name is marked. */
  const still = (k) => { stopped = true; run++; for (const w of [...waits]) w.end(); fill?.cancel(); fill = null; build(index(EXAMPLES[k].still)); mark(k); fit() }
  const start = () => {
    document.head.append(Object.assign(document.createElement('style'), { textContent: outer }))
    mount(); win.append(mac); win.after(phone); mock.classList.add('live')
    setStep(0, false); theme(); fit()
    new ResizeObserver(fit).observe(mock)
    new MutationObserver(theme).observe(mock, { attributes: true, attributeFilter: ['data-theme'] })
    new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; look() }, { threshold: 0.15 }).observe(mock)
    document.addEventListener('visibilitychange', look)
    names.forEach((b, k) => b.addEventListener('click', () => (reduce.matches ? still(k) : play(index(EXAMPLES[k].steps[0])))))
    reduce.addEventListener('change', () => { if (reduce.matches) still(Math.max(0, example)); else { stopped = false; play(index(EXAMPLES[Math.max(0, example)].steps[0])) } })
    if (reduce.matches) still(0); else play(0)
  }
  if (window.__heroApp) start()
  else document.head.append(Object.assign(document.createElement('script'), { src: base + 'hero-app.js', onload: start }))
})()
