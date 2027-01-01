/* The hero, alive. The Mac window is the real app: its own markup and styles, taken from a hidden test copy with invented
   projects (docs/hero-app.js, made by app/scripts/landing-hero-capture.mjs) and played step by step in a shadow root, so neither
   page can touch the other's styles. The iPhone shows pictures of the real iPhone app at the same steps (shots/hero-ios-*).
   Five use cases, as a carousel: the window that plays stands in the middle, the one before and the one after look in from the
   sides (pictures of their first step, shots/hero-card-*), and the iPhone stays where it is, only its screen changes.
   The first slide comes with hero-app.js; the others (docs/hero-more.js) and the pictures are fetched after it plays.
   Names, arrows, a click on a neighbour, a swipe and the arrow keys go to another one. By itself it moves on after each story,
   and not while the pointer, the keyboard or a finger is on it: then the same story starts again. It all waits while out of sight.
   Only the page beside the chat is drawn here (the app shows it in a native view, which has no markup).
   Phone widths show the same window large: a part of it at a readable size, and the view glides to what each step is about (SHOTS). Every example opens at the window's own corner.
   Another example pushes the old one out inside the window's frame. The iPhone stands small at its corner. Reduced motion holds each example still; the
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
.hl-phone { position: absolute; z-index: 2; left: max(-12%, calc((100% - 100vw) / 2 + 10px)); bottom: -68px; width: 18.5%; max-width: 211px; aspect-ratio: 600 / 1227; filter: drop-shadow(0 30px 40px rgba(20,20,40,.35)); }
.hl-phone > .fr { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.hl-screen { position: absolute; left: 5.333%; top: 2.5%; width: 89.333%; height: 94.98%; border-radius: 12.4% / 5.72%; overflow: hidden; background: #fff; } .mock[data-theme="dark"] .hl-screen { background: #1e1e20; }
.hl-screen img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: top; opacity: 0; transition: opacity .45s ease; } .hl-screen img.on { opacity: 1; }
/* another example: its screen pushes the old one out, the way the windows move */
.hl-screen img.new { transform: translateX(calc(var(--way) * 100%)); } .hl-screen.push img { opacity: 1; transition: transform .6s cubic-bezier(.32,.72,.16,1); } .hl-screen.push img.on { transform: none; } .hl-screen.push img.old { transform: translateX(calc(var(--way) * -100%)); }
/* the carousel: --d is a window's place, 0 in the middle */
.mock.live { touch-action: pan-y; --gap: 30px; }
.hl-card, .hl-mac { --d: 0; transform: translateX(calc(var(--d) * (93% + var(--gap)))) scale(calc(1 - .14 * max(var(--d), -1 * var(--d)))); transition: transform .8s cubic-bezier(.32,.72,.16,1), opacity .5s ease; }
.hl-card { position: absolute; inset: 0; border-radius: 12px; overflow: hidden; background: #f3f3f5; box-shadow: 0 0 0 1px rgba(0,0,0,.1), 0 30px 60px -30px rgba(30,30,60,.4); opacity: 0; pointer-events: none; }
.mock[data-theme="dark"] .hl-card { background: #17181c; }
.hl-card.side { opacity: .62; pointer-events: auto; cursor: pointer; } .hl-card.mid { opacity: 1; z-index: 1; } .hl-card.off { opacity: 0; transition: none; }
@media (hover: hover) { .hl-card.side:hover { opacity: .9; } }
.hl-card img { display: block; width: 100%; height: 100%; opacity: 0; transition: opacity .3s; } .hl-card img.on { opacity: 1; }
.hl-mac { z-index: 2; pointer-events: none; }
.hl-mac.leave { opacity: 0; transition-delay: 0s, .3s; } .hl-now, .hl-now .hl-card { transition: none !important; }
@media (max-width: 1068px) { .mock.live { --gap: 14px; } }
@media (max-width: 734px) { .mock.live .hl-phone { left: auto; right: var(--ph-r); bottom: 0; width: var(--ph-w); max-width: none; filter: drop-shadow(0 14px 20px rgba(20,20,40,.34)); } .hl-card { display: none; } .hl-mac { transform: none !important; opacity: 1 !important; transition: none; box-shadow: 0 0 0 1px rgba(0,0,0,.1), 0 24px 48px -24px rgba(30,30,60,.45); } }
@media (prefers-reduced-motion: reduce) { .hl-screen img, .hl-card, .hl-mac { transition: none; } }`
  const inner = `
:host { all: initial; }
@media (max-width: 734px) { :host { overflow: hidden; } }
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
  const PHONE = ['jobs', 'asks', 'answered', 'all-done', 'receipts', 'send-ask', 'sent', 'build-work', 'build-asks', 'build-done', 'trip-look', 'trip-asks', 'trip-ready', 'launch-start', 'launch-asks', 'launch-done'] // the steps it has a picture of
  const phone = h('<div class="hl-phone" aria-hidden="true"><div class="hl-screen"></div><img class="fr" src="shots/iphone-frame-600.webp" alt="" width="600" height="1227"></div>')
  const screen = phone.firstElementChild
  /** `way`: another example, whose screen pushes the old one out to that side. Within one example they fade across. */
  const phoneShow = (id, way) => {
    const t = mock.dataset.theme || 'light', name = `shots/hero-ios-${t}-${id}.webp`
    if (screen.dataset.now === name) return
    screen.dataset.now = name
    const img = new Image(); img.alt = ''; img.src = name; screen.append(img)
    const swap = () => {
      if (screen.dataset.now !== name) return img.remove()
      const old = screen.querySelector('img.on')
      screen.classList.remove('push')
      if (way && old && !reduce.matches) { screen.style.setProperty('--way', way); img.classList.add('new'); void img.offsetWidth; screen.classList.add('push'); old.classList.add('old') }
      void img.offsetWidth; img.classList.add('on')
      setTimeout(() => { if (screen.dataset.now !== name) return; for (const o of [...screen.children]) if (o !== img) o.remove(); screen.classList.remove('push'); img.classList.remove('new') }, 640)
    }
    img.decode().then(swap, () => img.remove())
  }

  /* ---------- the window ---------- */
  let app = null, more = null, slides = [], root = null, tree = null, page = null, at = -1
  const mac = h('<div class="hl-mac" role="img"></div>')
  const shadow = mac.attachShadow({ mode: 'open' })
  const mount = () => {
    app = window.__heroApp
    shadow.append(h(`<style>${inner}</style>`))
    const st = document.createElement('style'); st.textContent = app.css; shadow.prepend(st)
    const clip = h('<div class="hl-clip" inert><div class="hl-root"><div class="hl-body"></div><div class="hl-lights"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i></div></div></div>')
    shadow.append(clip); root = clip.firstChild; root.style.width = app.w + 'px'; root.style.height = app.h + 'px'
  }
  /** The part of the window a phone shows, [left, top, width] in the app's own px; anywhere else all of it. `move`: the view glides there. */
  let shot = [0, 0, 440]
  const fit = () => view(false)
  const view = (move) => {
    const w = mac.clientWidth; if (!root || !w) return
    if (!narrow.matches) { root.style.transition = 'none'; root.style.transform = `scale(${w / app.w})`; return }
    const [x, y, across] = shot, z = w / across
    const top = Math.max(0, Math.min(y, app.h - mac.clientHeight / z))
    root.style.transition = move && !reduce.matches ? 'transform .9s cubic-bezier(.45,.05,.2,1)' : 'none'
    root.style.transform = `translate(${(-x * z).toFixed(2)}px, ${(-top * z).toFixed(2)}px) scale(${z.toFixed(5)})`
  }
  const theme = () => { const t = mock.dataset.theme || 'light'; if (root) { root.dataset.theme = t; root.classList.toggle('dark', t === 'dark'); root.style.colorScheme = t } phoneShow(phoneAt) }
  let phoneAt = PHONE[0]
  const find = (path) => path.reduce((n, i) => n.childNodes[i], tree)
  const frag = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content }
  const wide = (el) => el && el.nodeType === 1 && el.animate
  const scrollers = () => [...tree.querySelectorAll('[data-top]')]
  /** What stands beside the chat, over the place the app keeps for it: a page, or the screen of the simulator. */
  const beside = (s, move) => {
    const was = page
    if (was && s.hole && was.shows === s.page && move) return
    page = null
    if (s.hole) {
      const [x, y, w, hh, round] = s.hole, top = round ? 0 : 39
      const inside = s.page === 'report' ? PDF : more.pages[s.page]
      page = h(`<div class="hl-side-page" style="left:${x}px;top:${y + top}px;width:${w}px;height:${hh - top}px;border-radius:${round || 0};--fit:${((w - 24) / 672).toFixed(4)};--k:${(w / (round ? 402 : 640)).toFixed(4)}">${inside}</div>`)
      page.shows = s.page
      root.append(page)
    }
    if (was && page && move) { page.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: 'ease-out' }); setTimeout(() => was.remove(), 420) } else was?.remove()
  }
  /** The app's markup at step i of the slide that plays: from the start, or one step's edits on what is there. */
  const setStep = (i, move, quiet) => {
    const s = slides[example].steps[i], added = []
    const old = move ? new Map([...tree.querySelectorAll('.cr[data-chat]')].map((e) => [e.dataset.chat, e.getBoundingClientRect()])) : null
    const tops = move ? scrollers().map((e) => e.scrollTop) : []
    if (i === 0) { const b = root.querySelector('.hl-body'); b.replaceChildren(frag(slides[example].first)); tree = b.firstChild }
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
    if (!quiet) { shot = SHOTS[s.id][reduce.matches ? SHOTS[s.id].length - 1 : 0] }
    if (!quiet) beside(s, move)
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
    view(move)
    if (PHONE.includes(s.id) && (s.id !== phoneAt || !screen.childElementCount)) { phoneAt = s.id; phoneShow(s.id, false) }
  }

  /* ---------- the story ---------- */
  // How long each step stays, in ms.
  const STAY = { jobs: 3400, asks: 3600, 'tests-pass': 2600, answered: 3000, 'all-done': 3600, receipts: 3400, 'send-ask': 4200, sent: 4200,
    'build-work': 3600, 'build-asks': 4400, 'build-done': 4400, 'trip-look': 3400, 'trip-asks': 4400, 'trip-ready': 4600, 'launch-start': 3800, 'launch-asks': 4400, 'launch-done': 4200 }
  const PRESS = { 'tests-pass': ['.cr', 'Add an index'], 'send-ask': ['.easy-guard', 'Allow'], 'build-asks': ['.easy-choices', 'The customer'], 'trip-asks': ['.easy-choices', 'Hotel Amselhof'], 'launch-asks': ['.easy-choices', 'Your notes'] }
  /* On a phone: what of the window is in view while a step plays, [left, top, width, how long in ms]. The view is 1 : 1.2. A step that
     ends in a press ends on the button. The bottom right corner is the iPhone's: nothing that has to be read goes there. */
  const SHOTS = {
    jobs: [[0, 0, 440, 1900], [326, 66, 471, 3200]], asks: [[832, 118, 345, 3800]], 'tests-pass': [[832, 118, 345, 2200]], answered: [[326, 185, 471, 3200]], 'all-done': [[326, 185, 471, 4200]],
    receipts: [[0, 0, 440, 1600], [738, 30, 452, 2400], [280, 250, 440, 2200]], 'send-ask': [[293, 54, 424, 2600], [734, 220, 452, 3600]], sent: [[734, 200, 452, 3800]],
    'build-work': [[0, 0, 440, 1600], [798, 170, 394, 2800], [296, 96, 500, 2400]], 'build-asks': [[296, 96, 500, 2200], [798, 220, 394, 3800]], 'build-done': [[798, 200, 394, 2800], [296, 96, 500, 3000]],
    'trip-look': [[0, 0, 440, 1600], [734, 190, 452, 2800], [293, 54, 424, 2400]], 'trip-asks': [[293, 54, 424, 2200], [734, 205, 452, 3800]], 'trip-ready': [[293, 54, 424, 3200], [734, 210, 452, 2800]],
    'launch-start': [[0, 0, 440, 1600], [240, 0, 440, 2200], [800, 160, 392, 2600]], 'launch-asks': [[240, 190, 440, 2400], [800, 245, 392, 3800]], 'launch-done': [[800, 280, 392, 3800]]
  }
  const stay = (id) => (narrow.matches ? SHOTS[id].reduce((t, s) => t + s[3], 0) : STAY[id])
  const TAP = 560, FADE = 220, GLIDE = 820
  const EXAMPLES = [
    { key: 'software', steps: ['jobs', 'asks', 'tests-pass', 'answered', 'all-done'], still: 'asks', says: 'Superagent on a Mac. The Conductor hands three jobs to three agents: a failing checkout test, dark mode for settings and a slow search. It shows who is working, asks one question and reports back. The same is on the iPhone.' },
    { key: 'expenses', steps: ['receipts', 'send-ask', 'sent'], still: 'send-ask', says: 'Superagent on a Mac: one chat. Asked to turn 14 receipts into an expense report, it opens the finished report beside the chat, €1,486.40 in total, and asks before it emails it. The same chat is on the iPhone.' },
    { key: 'building', steps: ['build-work', 'build-asks', 'build-done'], still: 'build-asks', says: 'Superagent on a Mac: the agent adds a new step to a courier app, a photo of the parcel at the door. The app runs in the iPhone simulator beside the chat. The agent asks who should get the photo, finishes it and tries it from start to end. The same chat is on the iPhone.' },
    { key: 'trip', steps: ['trip-look', 'trip-asks', 'trip-ready'], still: 'trip-asks', says: 'Superagent on a Mac: the browser beside the chat shows hotels in Vienna. The agent marks three that fit, asks which one, fills in the booking and stops before paying. The same chat is on the iPhone.' },
    { key: 'launch', steps: ['launch-start', 'launch-asks', 'launch-done'], still: 'launch-asks', says: 'Superagent on a Mac: three chats side by side on launch day. One writes the release notes, one drafts answers to reviews, one writes an email and asks which subject line to use. The email chat is on the iPhone.' }
  ]
  const names = [...mock.querySelectorAll('.mock-ex button')], fills = names.map((b) => b.querySelector('i'))
  let example = 0, run = 0, stopped = false, live = false, fill = null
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
    live = now; if (!seen) touched = false; for (const w of waits) live ? w.go() : w.hold()
    if (fill) live ? fill.play() : fill.pause()
  }
  /** The bar under an example's name: scaled by the compositor, set right at every step. */
  const cost = (id) => stay(id) + (PRESS[id] ? TAP : 0) + (id === 'send-ask' ? 2 * FADE : FADE / 5)
  const mark = (k) => names.forEach((b, n) => b.setAttribute('aria-pressed', String(n === k)))
  const bar = (id) => {
    const k = example, all = EXAMPLES[k].steps, at = all.slice(0, all.indexOf(id)).reduce((t, x) => t + cost(x), 0)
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
  /** The story again, or a page opening beside the chat: what was there is gone before the new comes. */
  const cross = async (whole, change, ok) => {
    const part = () => (whole ? [tree, page] : [tree.querySelector('.content'), page]).filter(Boolean)
    const out = part().map((e) => e.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE, fill: 'forwards' }))
    await sleep(FADE)
    if (ok()) { change(); part().forEach((e) => e.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320 })) }
    out.forEach((a) => a.cancel())
  }

  /* ---------- the carousel ---------- */
  const N = EXAMPLES.length, cards = EXAMPLES.map(() => h('<div class="hl-card" aria-hidden="true"></div>'))
  /** How far slide k is from the middle, the short way round: -2 to 2. */
  const far = (k, mid) => ((k - mid + N + 2) % N) - 2
  const place = (mid) => cards.forEach((c, k) => { const d = far(k, mid); c.style.setProperty('--d', d); c.classList.toggle('side', Math.abs(d) === 1); c.classList.toggle('mid', !d) })
  /** A change that must not be seen moving. */
  const now = (el, change) => { el.classList.add('hl-now'); change(); void el.offsetWidth; el.classList.remove('hl-now') }
  const picture = (k) => {
    const t = mock.dataset.theme || 'light', c = cards[k], name = `shots/hero-card-${EXAMPLES[k].key}-${t}`
    if (c.shows === name) return c.ready
    c.shows = name
    const img = new Image(2400, 1500); img.alt = ''; img.decoding = 'async'; img.sizes = '(max-width: 734px) 94vw, 1140px'; img.srcset = `${name}-1200.webp 1200w, ${name}-2400.webp 2400w`; img.src = `${name}-1200.webp`
    return (c.ready = img.decode().then(() => { if (c.shows !== name) return; const old = [...c.children]; c.append(img); void img.offsetWidth; img.classList.add('on'); setTimeout(() => old.forEach((o) => o.remove()), 320) }, () => { if (c.shows === name) c.shows = '' }))
  }
  let wanted = false
  const pictures = () => { if (wanted && !narrow.matches) // a phone shows no neighbours, so it fetches no pictures of them
    for (const d of [0, 1, N - 1, 2, N - 2]) picture((example + d) % N) }
  /** The other slides, once. */
  let loading = null
  const load = () => (loading ??= new Promise((ok, no) => {
    const go = () => { more = window.__heroMore; slides = [...app.slides, ...more.slides]; const st = document.createElement('style'); st.textContent = more.css; shadow.append(st); ok() }
    window.__heroMore ? go() : document.head.append(Object.assign(document.createElement('script'), { src: base + 'hero-more.js', onload: go, onerror: () => { loading = null; no() } }))
  }))
  const held = () => touched || !!mock.querySelector(':focus-visible') || (matchMedia('(hover: hover)').matches && [win, mock.querySelector('.mock-bar'), phone].some((e) => e.matches(':hover')))
  let touched = false
  const name = (k) => { example = k; mark(k); mock.dataset.slide = EXAMPLES[k].key; mac.setAttribute('aria-label', EXAMPLES[k].says) }
  /** To slide k: the windows move, the iPhone stays and changes its screen, then the real window takes the picture's place. */
  const glide = async (k, way, ok) => {
    const soon = (p) => Promise.race([Promise.resolve(p).catch(() => {}), new Promise((r) => setTimeout(r, 1500))])
    try { await load() } catch { return false }
    if (!narrow.matches) await soon(picture(k)); if (!ok()) return false
    const from = example
    fill?.cancel(); fill = null
    // A jump over several slides comes in from the side it lies on, and the ones between stay out of the way.
    const jump = Math.abs(far(k, from)) > 1
    cards.forEach((c, j) => c.classList.toggle('off', jump && j !== k && j !== from))
    if (jump) now(win, () => { cards[k].style.setProperty('--d', way) })
    const first = EXAMPLES[k].steps[0]
    phoneAt = first; phoneShow(first, way)
    if (narrow.matches) return push(k, way, ok)
    name(k); place(k)
    cards[from].style.setProperty('--d', -way)
    mac.style.setProperty('--d', -way); mac.classList.add('leave')
    await sleep(GLIDE); if (!ok()) return false
    build(0); fit()
    now(mac, () => { mac.style.setProperty('--d', 0) }); mac.classList.remove('leave')
    place(k); cards.forEach((c) => c.classList.remove('off')); pictures()
    return true
  }
  /** On a phone: the new example pushes the old one out, inside the window's frame, the way the iPhone's screen does. */
  const push = async (k, way, ok) => {
    const clip = root.parentNode, old = clip.cloneNode(true), tops = scrollers().map((e) => e.scrollTop)
    shadow.querySelectorAll('.hl-old').forEach((e) => e.remove()); old.classList.add('hl-old')
    clip.before(old); old.querySelectorAll('[data-top]').forEach((e, n) => { e.scrollTop = tops[n] })
    name(k); place(k); build(0)
    const go = { duration: 600, easing: 'cubic-bezier(.32,.72,.16,1)', fill: 'both' }
    const ins = [clip.animate([{ transform: `translateX(${way * 100}%)` }, { transform: 'none' }], go), old.animate([{ transform: 'none' }, { transform: `translateX(${way * -100}%)` }], go)]
    await sleep(620); old.remove(); ins.forEach((a) => a.cancel())
    return ok()
  }
  /** Plays slide k from its start, then the next, until something else is asked for. */
  const play = async (k, way) => {
    const me = ++run, ok = () => !stopped && me === run
    for (const w of [...waits]) w.end()
    while (ok()) {
      if (k !== example) { if (!(await glide(k, way, ok))) { if (!ok()) return; k = example } }
      else if (at !== 0) { if (mac.classList.contains('leave')) { build(0); now(mac, () => mac.style.setProperty('--d', 0)); mac.classList.remove('leave'); place(k) } else await cross(true, () => build(0), ok) }
      if (!ok()) return
      name(k)
      const all = slides[k].steps
      for (let i = 0; i < all.length; i++) {
        const s = all[i]; bar(s.id)
        if (i) { if (!!s.hole !== !!all[i - 1].hole) await cross(false, () => setStep(i, false), ok); else setStep(i, true) }
        if (!ok()) return
        if (narrow.matches) for (const [n, to] of SHOTS[s.id].entries()) { if (n) { shot = to; view(true) } await sleep(to[3]); if (!ok()) return }
        else await sleep(STAY[s.id])
        if (!ok()) return
        if (PRESS[s.id]) { await press(button(PRESS[s.id])); if (!ok()) return }
      }
      if (!held()) { k = (k + 1) % N; way = 1 }
    }
  }
  /** Asked for by a name, an arrow, a neighbour, a swipe or a key. */
  const go = (k, way) => (reduce.matches ? still(k) : play(k, way || Math.sign(far(k, example)) || 1))
  const turn = (way) => go((example + way + N) % N, way)

  /* ---------- start ---------- */
  /** Reduced motion: one still per slide; only the current name is marked. */
  const still = async (k) => {
    stopped = true; const me = ++run; for (const w of [...waits]) w.end(); fill?.cancel(); fill = null
    if (k) { try { await load() } catch { return } if (me !== run) return }
    name(k); cards.forEach((c) => c.classList.remove('off')); mac.classList.remove('leave'); mac.style.setProperty('--d', 0); place(k)
    build(slides[k].steps.findIndex((s) => s.id === EXAMPLES[k].still)); fit(); pictures()
  }
  const start = () => {
    document.head.append(Object.assign(document.createElement('style'), { textContent: outer }))
    mount(); slides = app.slides; win.append(...cards, mac); win.after(phone); place(0); name(0); mock.classList.add('live')
    setStep(0, false); theme(); fit()
    // Nothing of the other slides before the page has loaded and the first one plays.
    const rest = () => setTimeout(() => { wanted = true; pictures(); load().catch(() => {}) }, 600)
    document.readyState === 'complete' ? rest() : addEventListener('load', rest)
    new ResizeObserver(fit).observe(mock)
    narrow.addEventListener('change', () => { fit(); pictures(); fill?.cancel(); fill = null; if (!reduce.matches) { at = -1; play(example) } })
    new MutationObserver(() => { theme(); pictures() }).observe(mock, { attributes: true, attributeFilter: ['data-theme'] })
    new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; look() }, { threshold: 0.15 }).observe(mock)
    document.addEventListener('visibilitychange', look)
    names.forEach((b, k) => b.addEventListener('click', () => go(k)))
    cards.forEach((c, k) => c.addEventListener('click', () => go(k)))
    for (const b of mock.querySelectorAll('.mock-go')) b.addEventListener('click', () => turn(+b.dataset.go))
    mock.addEventListener('keydown', (e) => { if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey) { e.preventDefault(); turn(e.key === 'ArrowRight' ? 1 : -1) } })
    let down = null
    mock.addEventListener('touchstart', (e) => { touched = true; down = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null }, { passive: true })
    mock.addEventListener('touchend', (e) => { if (!down) return; const x = e.changedTouches[0].clientX - down[0], y = e.changedTouches[0].clientY - down[1]; down = null; if (Math.abs(x) > 40 && Math.abs(x) > 1.5 * Math.abs(y)) turn(x < 0 ? 1 : -1) }, { passive: true })
    reduce.addEventListener('change', () => { if (reduce.matches) still(example); else { stopped = false; at = -1; play(example) } })
    if (reduce.matches) still(0); else play(0)
  }
  if (window.__heroApp) start()
  else document.head.append(Object.assign(document.createElement('script'), { src: base + 'hero-app.js', onload: start }))
})()
