/* The hero, alive. The Mac window is the real app: its own markup and styles, taken from a hidden test copy with invented
   projects (docs/hero-app.js, made by app/scripts/landing-hero-capture.mjs) and played step by step in a shadow root, so neither
   page can touch the other's styles. The iPhone shows pictures of the real iPhone app at the same steps (shots/hero-ios-*).
   The story: the Conductor hands three developer jobs to agents, asks one question and reports back. Then another project, "Home":
   the same Conductor opens an expense report and a dinner plan beside its chat, and comes back to itself after each.
   Only the page beside the chat is drawn here (the app shows it in a native view, which has no markup).
   Phone widths show the iPhone app instead of a window too small to read. Reduced motion holds the Conductor still; the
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
.hl-screen img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: top; opacity: 0; transition: opacity .45s ease; } .hl-screen img.on { opacity: 1; }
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


/* the dinner app */
.hl-app { --ink:#1d1d1f; --mut:#86868b; --line:#e5e5ea; --soft:#f4f4f6; position: absolute; inset: 0; padding: 24px 24px 0; background: #fff; color: var(--ink); } .dark .hl-app { --ink:#f2f2f7; --mut:#8e8e93; --line:#38383c; --soft:#2a2a2d; background: #1e1e20; }
.hl-app h3 { margin: 0 0 16px; font: 700 34px/1.1 -apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, sans-serif; letter-spacing: -.025em; } .hl-app h3 small { display: inline-block; margin-left: 8px; font: 400 14px/1.2 -apple-system, system-ui, sans-serif; letter-spacing: 0; color: var(--mut); }
.hl-ton { position: relative; height: 142px; border-radius: 18px; background: #1a1a1c; color: #fff; overflow: hidden; padding: 16px 18px; display: flex; flex-direction: column; } .dark .hl-ton { background: #0e0e0f; }
.hl-ton small, .hl-ton em { font-style: normal; font-size: 13px; color: #a1a1a6; } .hl-ton b { font-size: 24px; line-height: 27px; letter-spacing: -.02em; margin-top: auto; width: 130px; } .hl-ton em { margin-top: 4px; }
.hl-ton svg { position: absolute; right: -46px; top: -20px; width: 188px; height: 188px; }
.hl-days { margin: 8px 0 16px; } .hl-days div { position: relative; display: grid; grid-template-columns: 46px 1fr auto; align-items: center; height: 36px; padding: 0 4px; border-bottom: 1px solid var(--line); font-size: 15px; font-weight: 600; } .hl-days div:last-child { border: 0; }
.hl-days span, .hl-days em { font-style: normal; font-weight: 400; font-size: 13px; color: var(--mut); }
.hl-shop { background: var(--soft); border-radius: 18px; padding: 15px 18px 10px; } .hl-shop h4 { display: flex; justify-content: space-between; align-items: baseline; margin: 0 0 4px; font-size: 16px; font-weight: 650; } .hl-shop h4 small { font-size: 13px; font-weight: 400; color: var(--mut); font-variant-numeric: tabular-nums; }
.hl-shop > div { display: grid; grid-template-columns: 1fr 1fr; column-gap: 14px; }
.hl-it { display: flex; align-items: center; gap: 10px; height: 34px; font-size: 14px; white-space: nowrap; transition: color .3s; } .hl-it i { flex: none; width: 19px; height: 19px; border-radius: 10px; border: 1.6px solid #b5b5ba; display: grid; place-items: center; color: transparent; transition: background-color .25s, border-color .25s; } .hl-it i svg { width: 10px; height: 10px; stroke-width: 2.4; }
.hl-it.on { color: var(--mut); text-decoration: line-through; } .hl-it.on i { background: var(--ink); border-color: var(--ink); color: var(--soft); }`

  const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild }
  const svg = (d, vb = 16) => `<svg viewBox="0 0 ${vb} ${vb}">${d}</svg>`
  const TICK = svg('<path d="M3 8.5l3.4 3.3L13 4.6"/>')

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
  /* a bowl of spaghetti from above, in greys: noodles are arcs laid at even turns */
  const noodles = Array.from({ length: 46 }, (_, i) => {
    const a = i * 2.39996, r = 10 + (i * 37 % 40), x = 100 + Math.cos(a) * r * .55, y = 100 + Math.sin(a) * r * .55, R = 16 + (i * 29 % 30)
    const p = (t) => `${(x + Math.cos(t) * R).toFixed(1)} ${(y + Math.sin(t) * R * .86).toFixed(1)}`
    return `<path d="M${p(a)}A${R} ${(R * .86).toFixed(1)} 0 1 1 ${p(a + 4.4)}" stroke="${['#f4f4f5', '#dcdcdf', '#c4c4c9', '#ececee'][i % 4]}"/>`
  }).join('')
  const leaf = (x, y, r) => `<g transform="translate(${x} ${y}) rotate(${r})" stroke-width="1"><path d="M0-15C9-9 10 5 0 15-10 5-9-9 0-15z" fill="#3a3a3e" stroke="#1d1d1f"/><path d="M0-12V12" stroke="#8a8a90"/></g>`
  const lemon = (x, y) => `<g transform="translate(${x} ${y})" stroke="#77777d" stroke-width="1.2"><circle r="13" fill="#fafafa"/><circle r="10" fill="#d9d9dd" stroke="none"/><path d="M0-10V10M-8.7-5 8.7 5M-8.7 5 8.7-5" stroke="#fafafa" stroke-width="1.6"/></g>`
  const BOWL = `<svg viewBox="0 0 200 200"><circle cx="100" cy="100" r="94" fill="#f7f7f8" stroke="none"/><circle cx="100" cy="100" r="76" fill="#d2d2d7" stroke="none"/><circle cx="100" cy="100" r="72" fill="#a9a9af" stroke="none"/><g stroke-width="4.6">${noodles}</g>${lemon(72, 82)}${lemon(88, 128)}${leaf(112, 88, 35)}${leaf(126, 98, 100)}${leaf(110, 104, -30)}</svg>`
  const day = (d) => `<div><span>${d[0]}</span>${d[1]}<em>${d[2]} min</em></div>`
  const dinners = (fish) => `<div class="hl-app"><h3>Dinners <small>this week, for four</small></h3>
      <div class="hl-ton">${BOWL}<small>Tonight</small><b>Lemon spaghetti</b><em>25 min</em></div>
      <div class="hl-days">${[['Tue', 'Chicken tray bake', 45], ['Wed', 'Lentil soup', 30], fish ? ['Thu', 'Baked salmon', 25] : ['Thu', 'Mushroom risotto', 35], ['Fri', 'Homemade pizza', 40], ['Sat', 'Bean tacos', 30], ['Sun', 'Roast vegetables', 50]].map(day).join('')}</div>
      <div class="hl-shop"><h4>Shopping <small>${fish ? '0 of 12' : '3 of 12'}</small></h4><div>${['Spaghetti', 'Lemons', 'Basil', 'Chicken', 'Red lentils', fish ? 'Salmon' : 'Mushrooms', 'Pizza dough', 'Mozzarella', 'Black beans', 'Tortillas', 'Peppers', 'Carrots'].map((t, i) => `<div class="hl-it${!fish && i < 3 ? ' on' : ''}"><i>${TICK}</i><span>${t}</span></div>`).join('')}</div></div></div>`

  /* ---------- the iPhone ---------- */
  const PHONE = ['jobs', 'asks', 'answered', 'all-done', 'home', 'report', 'home-sent', 'dinners', 'home-done'] // the steps it has a picture of
  const phone = h('<div class="hl-phone" aria-hidden="true"><div class="hl-screen"></div><img class="fr" src="shots/iphone-frame-600.webp" alt="" width="600" height="1227"></div>')
  const screen = phone.firstElementChild
  const phoneShow = (id) => {
    const t = mock.dataset.theme || 'light', name = `shots/hero-ios-${t}-${id}.webp`
    if (screen.dataset.now === name) return
    screen.dataset.now = name
    const img = new Image(); img.alt = ''; img.src = name; screen.append(img)
    const swap = () => { if (screen.dataset.now !== name) return img.remove(); void img.offsetWidth; img.classList.add('on'); setTimeout(() => { for (const o of [...screen.children]) if (o !== img && screen.dataset.now === name) o.remove() }, 500) }
    img.decode().then(swap, () => img.remove())
  }

  /* ---------- the window ---------- */
  let app = null, root = null, tree = null, page = null, at = -1
  const mac = h('<div class="hl-mac" role="img"></div>')
  mac.setAttribute('aria-label', 'Superagent on a Mac. The Conductor hands three jobs to three agents: a failing checkout test, dark mode for settings and a slow search. It shows who is working, asks one question and reports back. In another project it opens an expense report and a dinner plan beside the chat. The same is on the iPhone.')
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
  const setStep = (i, move) => {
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
      page = h(`<div class="hl-side-page" style="left:${x}px;top:${y + 39}px;width:${w}px;height:${hh - 39}px;--fit:${((w - 24) / 672).toFixed(4)}">${s.page === 'report' ? PDF : dinners(s.id !== 'dinners-changed')}</div>`)
      if (s.id === 'dinners-change') { page.querySelectorAll('.hl-it').forEach((e, n) => n < 3 && e.classList.add('on')); page.querySelector('.hl-shop small').textContent = '3 of 12' }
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
    const p = PHONE.includes(s.id) ? s.id : phoneAt
    if (p !== phoneAt || !screen.childElementCount) { phoneAt = p; phoneShow(p) }
  }

  /* ---------- the story ---------- */
  let stopped = false, visible = false
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const ok = () => !stopped
  /** A press where the app has the button, then the step that follows from it. */
  const press = async (el) => {
    if (!el) return
    const r = el.getBoundingClientRect(), o = root.getBoundingClientRect(), z = o.width / app.w || 1
    const t = h(`<span class="hl-touch" style="left:${(r.left + r.width / 2 - o.left) / z}px;top:${(r.top + r.height / 2 - o.top) / z}px"></span>`)
    root.append(t)
    t.animate([{ transform: 'scale(.4)', opacity: 0 }, { transform: 'scale(1)', opacity: 1, offset: .3 }, { transform: 'scale(1.5)', opacity: 0 }], { duration: 650, easing: 'ease-out', fill: 'forwards' })
    el.animate([{ transform: 'none' }, { transform: 'scale(.97)' }, { transform: 'none' }], { duration: 300, delay: 120 })
    await sleep(560); t.remove()
  }
  const button = (scope, word) => [...tree.querySelectorAll(scope + ' button')].find((b) => b.textContent.trim().startsWith(word))
  const type = async (text) => {
    const box = tree.querySelector('textarea'); if (!box) return
    const send = tree.querySelector('.easy-send'); send?.removeAttribute('disabled')
    for (let i = 1; i <= text.length && ok(); i++) { box.value = text.slice(0, i); await sleep(text[i - 1] === ' ' ? 40 : 24) }
    await sleep(350); box.value = ''; send?.setAttribute('disabled', '')
  }
  /** Another project, or a page opening beside the chat: the desk changes as a whole, so it fades across. */
  const cross = async (i) => {
    const part = () => [tree.querySelector('.content'), page].filter(Boolean)
    await Promise.all(part().map((e) => e.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: 'forwards' }).finished)); if (!ok()) return
    setStep(i, false); tree.querySelector('.content').getAnimations().forEach((a) => a.cancel())
    part().forEach((e) => e.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320 }))
  }
  // How long each step stays, in ms.
  const STAY = { jobs: 3400, asks: 3600, 'tests-pass': 2600, answered: 3000, 'all-done': 3600, home: 3000, report: 3600, 'home-sent': 3400, dinners: 1400, 'dinners-change': 1500, 'dinners-changed': 2800, 'home-done': 4000 }
  const play = async () => {
    for (let i = 0; i < app.steps.length; i++) {
      const s = app.steps[i], before = app.steps[i - 1]
      if (i === 0 ? at !== 0 : !!s.hole !== !!before.hole || s.id === 'home') await cross(i)
      else if (i) setStep(i, true)
      if (!ok()) return
      await sleep(STAY[s.id]); if (!ok()) return
      if (s.id === 'tests-pass') await press(button('.cr', 'Add an index'))
      if (s.id === 'report') await press(button('.cr', 'Allow'))
      if (s.id === 'dinners') {
        const items = page.querySelectorAll('.hl-it'), count = page.querySelector('.hl-shop small')
        for (let n = 0; n < 3; n++) { press(items[n].firstElementChild); await sleep(180); items[n].classList.add('on'); count.textContent = `${n + 1} of 12`; await sleep(420); if (!ok()) return }
        await sleep(500); await type('No fish on Thursday, please.')
      }
      if (!ok()) return
    }
  }
  const loop = async () => {
    while (!stopped) {
      if (!visible || document.hidden) { await sleep(300); continue }
      await play()
    }
  }

  /* ---------- start ---------- */
  const still = () => { stopped = true; for (let i = 0; i < 2; i++) setStep(i, false); fit() }
  const start = () => {
    document.head.append(Object.assign(document.createElement('style'), { textContent: outer }))
    mount(); win.append(mac); win.after(phone); mock.classList.add('live')
    setStep(0, false); theme(); fit()
    new ResizeObserver(fit).observe(mock)
    new MutationObserver(theme).observe(mock, { attributes: true, attributeFilter: ['data-theme'] })
    new IntersectionObserver((es) => { visible = es[es.length - 1].isIntersecting }, { threshold: 0.15 }).observe(mock)
    reduce.addEventListener('change', () => { if (reduce.matches && !stopped) still() })
    if (reduce.matches) still(); else loop()
  }
  if (window.__heroApp) start()
  else document.head.append(Object.assign(document.createElement('script'), { src: base + 'hero-app.js', onload: start }))
})()
