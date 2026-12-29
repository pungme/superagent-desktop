const $ = (id) => document.getElementById(id)
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter((k) => k != null && k !== false)); return e }
const button = (cls, text, label, fn) => { const b = el('button', cls, text); b.type = 'button'; if (label) b.setAttribute('aria-label', label); b.onclick = fn; return b }
const calm = matchMedia('(prefers-reduced-motion: reduce)')
const move = (e, frames, o) => { if (e && !calm.matches) e.animate(frames, { duration: 260, easing: 'ease-out', ...o }) }
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
const plural = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many)

// Days are kept as 2026-01-31.
const pad = (n) => String(n).padStart(2, '0')
const iso = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
const today = () => iso(new Date())
const dayOf = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
const shift = (s, n) => { const d = dayOf(s); d.setDate(d.getDate() + n); return iso(d) }
const until = (s) => Math.round((dayOf(s) - dayOf(today())) / 864e5)
const monday = (s) => shift(s, -((dayOf(s).getDay() + 6) % 7))
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && iso(dayOf(s)) === s
const show = (s) => {
  const n = until(s)
  if (n === 0) return 'Today'
  if (n === 1) return 'Tomorrow'
  if (n === -1) return 'Yesterday'
  const far = Math.abs(n) > 300
  return dayOf(s).toLocaleDateString(undefined, { ...(far ? { year: 'numeric' } : { weekday: 'short' }), day: 'numeric', month: 'short' })
}

/** The day at the end of (or in) a line: "tomorrow", "Friday", "in 3 days", "14 March", "2026-03-14". */
const WEEK = {}, MONTHS = {}
for (const lang of ['de', 'fr', 'es', 'en', undefined]) for (const how of ['long', 'short']) {
  const word = (d, o) => new Intl.DateTimeFormat(lang, o).formatToParts(d).find((p) => p.type === 'weekday' || p.type === 'month')?.value.toLowerCase().replace('.', '')
  for (let i = 0; i < 7; i++) { const w = word(new Date(2024, 0, 7 + i), { weekday: how }); if (w?.length > 2) WEEK[w] = i }
  for (let i = 0; i < 12; i++) { const w = word(new Date(2024, i, 5), { month: how, day: 'numeric' }); if (w?.length > 2) MONTHS[w] = i }
}
const longest = (o) => Object.keys(o).sort((a, b) => b.length - a.length).join('|')
function readDay(text) {
  let t = ' ' + text.trim().replace(/\s+/g, ' ') + ' ', m, date = ''
  const cut = () => { t = t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length) }
  const lead = '(?: (?:by|on|due|until|till|before))?', end = '(?=[ .,;)])'
  const next = (d, mo, y) => { const now = new Date(), at = (yy) => new Date(yy, mo, d); if (y) return at(+y < 100 ? 2000 + +y : +y); const a = at(now.getFullYear()); return a - now < -60 * 864e5 ? at(now.getFullYear() + 1) : a }
  const good = (d, day, mo) => (d.getMonth() === mo && d.getDate() === day ? iso(d) : '')
  if ((m = t.match(new RegExp(lead + ' (\\d{4}-\\d{2}-\\d{2})' + end))) && isDay(m[1])) { date = m[1]; cut() }
  else if ((m = t.match(new RegExp(lead + ' (today|tomorrow)' + end, 'i')))) { date = shift(today(), /tomorrow/i.test(m[1]) ? 1 : 0); cut() }
  else if ((m = t.match(new RegExp(lead + ' in (\\d{1,3}|a|one|two|three) (day|week|month)s?' + end, 'i')))) { const n = { a: 1, one: 1, two: 2, three: 3 }[m[1].toLowerCase()] || +m[1]; date = shift(today(), n * { day: 1, week: 7, month: 30 }[m[2].toLowerCase()]); cut() }
  else if ((m = t.match(new RegExp(lead + ' next week' + end, 'i')))) { date = shift(monday(today()), 7); cut() }
  else if ((m = t.match(new RegExp(lead + ` (\\d{1,2})(?:st|nd|rd|th|\\.)? (${longest(MONTHS)})\\.?(?:,? (\\d{4}))?` + end, 'iu')))) { const mo = MONTHS[m[2].toLowerCase()]; date = good(next(+m[1], mo, m[3]), +m[1], mo); if (date) cut() }
  else if ((m = t.match(new RegExp(lead + ` (${longest(MONTHS)})\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?` + end, 'iu')))) { const mo = MONTHS[m[1].toLowerCase()]; date = good(next(+m[2], mo, m[3]), +m[2], mo); if (date) cut() }
  else if ((m = t.match(new RegExp(lead + ` (?:next )?(${longest(WEEK)})` + end, 'iu')))) { const n = (WEEK[m[1].toLowerCase()] - new Date().getDay() + 7) % 7 || 7; date = shift(today(), n); cut() }
  return { date, text: t.replace(/ +([,.;)])/g, '$1').replace(/\s+/g, ' ').replace(/^[\s,;]+|[\s,;]+$/g, '') }
}

// A long word gets smaller first, and then a hyphen: never a loose letter on the next line.
const soft = (t, from = 7) => t.replace(/[\p{L}\p{N}]+/gu, (w) => { const c = [...w]; return c.length < from ? w : c.map((x, i) => (i > 2 && i < c.length - 2 ? '\u00AD' + x : x)).join('') })
const fits = (e, least, text = e.textContent) => { e.dataset.fit = least; e.dataset.text = e.textContent = text; return e }
function fit() {
  for (const e of document.querySelectorAll('[data-fit]')) {
    e.style.fontSize = ''; if (e.textContent !== e.dataset.text) e.textContent = e.dataset.text
    let size = parseFloat(getComputedStyle(e).fontSize)
    const least = size * e.dataset.fit
    while (e.scrollWidth > e.clientWidth && size > least) e.style.fontSize = (size -= .5) + 'px'
    if (e.scrollWidth > e.clientWidth) e.textContent = soft(e.dataset.text)
  }
}
addEventListener('resize', fit)

/** What to say in the chat: pressing a sentence marks it, to be copied. */
const ask = (...lines) => el('div', 'ask', 'Say in the chat:', ...lines.map((l) => el('q', '', l)))

let undo = null, toastTimer
function toast(text, back) {
  let t = $('toast')
  if (!t) { t = el('div', 'toast', el('span'), button('', 'Undo', '', () => { t.hidden = true; undo?.(); undo = null })); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.append(t) }
  undo = back; t.firstChild.textContent = soft(text, 19); t.lastChild.hidden = !back; t.hidden = false
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 8000)
}

/** One form for changing any entry: fields are [key, label, 'line' | 'text' | 'day' | 'number' | { value: words }]. */
function sheet(title, entry, fields, done, remove) {
  const d = el('dialog'), v = { ...entry }, wrong = el('p', 'wrong'), form = el('form', '', el('h2', '', title))
  wrong.hidden = true
  for (const [k, label, kind, must] of fields) {
    if (typeof kind === 'object') {
      const box = el('div', 'pick'); box.setAttribute('role', 'radiogroup'); box.setAttribute('aria-label', label)
      for (const [value, words] of Object.entries(kind)) {
        const b = button('', words, '', () => { v[k] = value; [...box.children].forEach((x) => x.setAttribute('aria-checked', x === b)) })
        b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', (v[k] ?? '') === value); box.append(b)
      }
      form.append(el('label', '', label, box)); continue
    }
    const i = el(kind === 'text' ? 'textarea' : 'input')
    if (kind === 'day') i.type = 'date'
    if (kind === 'number') i.inputMode = 'decimal'
    i.maxLength = kind === 'text' ? 20000 : 300; i.value = v[k] ?? ''; i.dataset.must = must ? label : ''
    i.oninput = () => { v[k] = i.value }
    form.append(el('label', '', label, i))
  }
  form.append(wrong, el('div', 'acts', remove && button('btn plain', 'Remove', '', () => { d.close(); remove() }), el('button', 'btn', 'Done')))
  form.noValidate = true
  form.onsubmit = (e) => {
    e.preventDefault()
    const missing = [...form.querySelectorAll('input, textarea')].find((i) => i.dataset.must && !i.value.trim())
    const why = missing ? missing.dataset.must + ' is missing.' : done(v)
    if (typeof why === 'string') { wrong.hidden = false; wrong.textContent = why; missing?.focus(); return }
    d.close()
  }
  const back = document.activeElement
  d.onclose = () => { d.remove(); if (back?.isConnected) back.focus() }
  d.onclick = (e) => { if (e.target === d) d.close() }
  d.append(form); document.body.append(d); d.showModal()
  move(d, [{ transform: 'translateY(20px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 180 })
}

/**
 * Everything the app keeps: DB.<list> is an array of entries with an id. LISTS says what the lists
 * and their fields are, and which of them an agent may set; anything else it writes is left out.
 */
const DB = {}
for (const k in LISTS) DB[k] = superagent.data.get(k, [])
const save = (...lists) => { for (const k of lists.length ? lists : Object.keys(LISTS)) superagent.data.set(k, DB[k]) }
const CHECK = {
  line: (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, 400) : undefined),
  text: (v) => (typeof v === 'string' ? v.trim().slice(0, 20000) : undefined),
  day: (v) => (v === '' || isDay(v) ? v : undefined),
  number: (v) => (Number.isFinite(+v) && v !== '' && v !== null ? Math.round(+v * 100) / 100 : undefined),
  yes: (v) => (typeof v === 'boolean' ? v : undefined),
  lines: (v) => (Array.isArray(v) ? v.map(CHECK.line).filter(Boolean).slice(0, 60) : undefined)
}

/** Takes in what the agent wrote into from-agent.json, each id once. True when something came. */
async function takeIn() {
  let b
  try { b = await (await fetch('from-agent.json')).json() } catch { return false }
  if (!b?.put || typeof b.put !== 'object') return false
  const id = String(b.id || JSON.stringify(b.put).length), taken = superagent.data.get('taken', [])
  if (taken.includes(id)) return false
  const last = { say: '', added: [], before: [] }
  let out = 0
  for (const list in LISTS) for (const raw of Array.isArray(b.put[list]) ? b.put[list].slice(0, 500) : []) {
    if (!raw || typeof raw !== 'object') { out++; continue }
    const old = DB[list].find((x) => x.id === raw.id), v = {}
    for (const [k, kind] of Object.entries(LISTS[list].agent)) {
      if (!(k in raw)) continue
      const good = Array.isArray(kind) ? (kind.includes(raw[k]) ? raw[k] : undefined) : CHECK[kind](raw[k])
      if (good !== undefined) v[k] = good
    }
    if (old) { last.before.push([list, old.id, Object.fromEntries(Object.keys(v).map((k) => [k, old[k] ?? null])), v]); Object.assign(old, v) }
    else if (LISTS[list].needs.every((k) => v[k] || v[k] === 0)) { const e = { id: CHECK.line(raw.id) || uid(), ...LISTS[list].fresh?.(), ...v }; DB[list].push(e); last.added.push([list, e.id]) }
    else out++
  }
  superagent.data.set('taken', [...taken, id].slice(-80))
  if (!last.added.length && !last.before.length && !out) return false
  last.say = CHECK.line(b.say) || plural(last.added.length + last.before.length, 'thing') + ' came in'
  if (out) last.say += `. ${plural(out, 'entry', 'entries')} left out: something was missing`
  superagent.data.set('last', last); save()
  return true
}
/** Marks what came in last, until the person has said OK. */
const isNew = (e) => !!superagent.data.get('last')?.added.some(([, id]) => id === e.id)
function came(redraw) {
  const last = superagent.data.get('last')
  if (!last) return ''
  const close = () => { superagent.data.remove('last'); redraw() }
  const e = el('div', 'came', el('span', '', 'From your agent: ' + last.say), button('', 'Undo', 'Take out what came in', () => {
    for (const [list, id] of last.added) DB[list] = DB[list].filter((x) => x.id !== id)
    // What the person changed since stays theirs.
    for (const [list, id, was, set] of last.before) { const x = DB[list].find((y) => y.id === id); if (x) for (const k in set) if (JSON.stringify(x[k]) === JSON.stringify(set[k])) { if (was[k] === null) delete x[k]; else x[k] = was[k] } }
    save(); close()
  }), button('', 'OK', '', close))
  e.setAttribute('role', 'status')
  return e
}
/** Draws again and leaves the cursor where it was. */
const again = (draw) => () => { const key = document.activeElement?.dataset.key; draw(); fit(); if (key) document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus() }
let drawnOn = today()
const eachDay = (draw) => { const f = () => { if (drawnOn !== today()) { drawnOn = today(); draw() } }; document.addEventListener('visibilitychange', f); setInterval(f, 30000) }
