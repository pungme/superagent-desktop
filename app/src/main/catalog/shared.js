// Off in a copy that is sent to somebody: its next agent cannot fill it.
const AGENT = true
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
  if (!isDay(s)) return ''
  const n = until(s)
  if (n === 0) return 'Today'
  if (n === 1) return 'Tomorrow'
  if (n === -1) return 'Yesterday'
  const far = Math.abs(n) > 300
  return dayOf(s).toLocaleDateString(undefined, { ...(far ? { year: 'numeric' } : { weekday: 'short' }), day: 'numeric', month: 'short' })
}

/**
 * The day in a line: "tomorrow", "on Friday", "in 3 days", "14 March", "2026-03-14". In English and
 * the person's own language. `text` is the line without it, but only where the words can be nothing
 * else: Sam, Dom, Mar, Sun, Jan and Friday are names too, and a name is never cut. Then the day
 * is read (or not) and the line stays whole; `rest` is what it would be without.
 */
const WEEK = {}, SHORT = {}, MONTHS = {}
for (const lang of ['en', undefined]) for (const how of ['long', 'short']) {
  const word = (d, o) => new Intl.DateTimeFormat(lang, o).formatToParts(d).find((p) => p.type === 'weekday' || p.type === 'month')?.value.toLowerCase().replace('.', '')
  for (let i = 0; i < 7; i++) { const w = word(new Date(2024, 0, 7 + i), { weekday: how }); if (w?.length > 2 || (w && how === 'long')) (how === 'long' ? WEEK : SHORT)[w] = i }
  for (let i = 0; i < 12; i++) { const w = word(new Date(2024, i, 5), { month: how, day: 'numeric' }); if (w?.length > 2) MONTHS[w] = i }
}
const longest = (o) => Object.keys(o).sort((a, b) => b.length - a.length).join('|')
const LEAD = '(?:(by|on|due|until|till|before) )?', STOP = '(?=[ .,;)]|$)'
const DAYS = [
  [/(\d{4}-\d{2}-\d{2})/, (m) => (isDay(m[1]) ? m[1] : '')],
  [/(today|tomorrow)/, (m) => shift(today(), /tomorrow/i.test(m[1]) ? 1 : 0)],
  [/in (\d{1,3}|a|one|two|three) (day|week|month)s?/, (m) => shift(today(), ({ a: 1, one: 1, two: 2, three: 3 }[m[1].toLowerCase()] || +m[1]) * { day: 1, week: 7, month: 30 }[m[2].toLowerCase()])],
  [/next week/, () => shift(monday(today()), 7)],
  [new RegExp(`(\\d{1,2})(?:st|nd|rd|th|\\.)? (${longest(MONTHS)})\\.?(?:,? (\\d{4}))?`), (m) => dated(+m[1], MONTHS[m[2].toLowerCase()], m[3])],
  [new RegExp(`(${longest(MONTHS)})\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?`), (m) => dated(+m[2], MONTHS[m[1].toLowerCase()], m[3]), 'month'],
  [new RegExp(`(?:next )?(${longest(WEEK)})`), (m) => coming(WEEK[m[1].toLowerCase()]), 'week'],
  [new RegExp(`(${longest(SHORT)})`), (m) => coming(SHORT[m[1].toLowerCase()]), 'short']
].map(([r, f, kind]) => [new RegExp(`(?<=^|[ ,;(])${LEAD}${r.source}${STOP}`, 'giu'), f, kind])
const coming = (d) => shift(today(), (d - new Date().getDay() + 7) % 7 || 7)
/** The year that brings it nearest: up to two months back, or ten ahead. */
function dated(d, mo, year) {
  const now = new Date(), at = (y) => { const x = new Date(y, mo, d); return x.getMonth() === mo && x.getDate() === d ? x : null }
  const y = now.getFullYear(), far = (x) => (x - now) / 864e5
  const x = year ? at(+year) : [y - 1, y, y + 1].map(at).find((x) => x && far(x) > -61 && far(x) <= 305)
  return x ? iso(x) : ''
}
function readDay(text) {
  const t = text.trim().replace(/\s+/g, ' '), tidy = (s) => s.replace(/ +([,.;)])/g, '$1').replace(/,\s*,/g, ',').replace(/\s+/g, ' ').replace(/^[\s,;]+|[\s,;]+$/g, '')
  for (const [re, day, kind] of DAYS) for (const m of t.matchAll(re)) {
    const lead = m[1], words = [m[0], ...m.slice(2)], before = t.slice(0, m.index), after = t.slice(m.index + m[0].length)
    const last = !after || /^[.,;)]/.test(after), named = /^ \p{Lu}/u.test(after)
    // "…, Friday": a part of its own. "Addams, Wednesday" is a person.
    const alone = /[,;] ?$/.test(before) && last && /\S\s+\S/.test(before)
    let cut = !named
    if (kind === 'week') { if (!((lead && last) || alone || !after)) continue; cut = !!lead || alone }
    else if (kind === 'short') { if (!lead || !last) continue; cut = false }
    else if (kind === 'month') { if (!last && !lead) continue; cut = !!lead || alone || !before }
    else if (/^(today|tomorrow)$/i.test(words[1]) && /^\p{Lu}/u.test(words[1])) cut = !!lead || alone || (!before && !named)
    const date = day(words)
    if (!date) continue
    const rest = tidy(before + ' ' + after)
    return { date, text: cut ? rest : t, rest }
  }
  return { date: '', text: tidy(t), rest: tidy(t) }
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
const ask = (...lines) => { const e = el('div', 'ask', 'Say in the chat:', ...lines.map((l) => el('q', '', l))); e.hidden = !AGENT; return e }

/** The first job, when there is nothing yet. */
const firstJob = (...lines) => { const e = ask(...lines); e.classList.add('first'); return e }
/** A day inside a sentence. */
const low = (d) => show(d).replace(/^(Today|Yesterday|Tomorrow)$/, (w) => w.toLowerCase())
/** Doing it by hand: the agent does the filling, so this is there and folded away. Made once, so it stays open and keeps what is half typed. */
const byHand = (label, ...kids) => el('details', 'byhand', el('summary', '', label), ...kids)
/** One field to add an entry by hand; `make` gives the entry, or nothing. */
function handAdd(label, list, hint, make) {
  const i = el('input'), f = el('form', 'hand', i, el('button', 'btn', 'Add'))
  i.maxLength = 400; i.placeholder = hint; i.setAttribute('aria-label', label); i.dataset.key = 'hand-' + list
  f.onsubmit = (e) => { e.preventDefault(); const x = i.value.trim() && make(i.value.trim()); if (!x) return i.focus(); DB[list].push({ id: uid(), ...x }); save(list); i.value = ''; redraw(); i.focus() }
  return byHand(label, f)
}
/** Change or remove any entry, with Undo. `with` are the lists whose entries go with it, by the field that names it. */
function edit(list, title, x, fields, also = {}) {
  sheet(title, x, fields, (v) => { Object.assign(x, v); save(list); redraw() }, () => {
    const was = { [list]: DB[list] }
    DB[list] = DB[list].filter((y) => y !== x)
    for (const [l, k] of Object.entries(also)) { was[l] = DB[l]; DB[l] = DB[l].filter((y) => y[k] !== x.id) }
    const now = Object.fromEntries(Object.keys(was).map((l) => [l, DB[l]]))
    save(...Object.keys(was)); redraw()
    // What came in since stays.
    toast('Removed: ' + (x.name || x.title), () => { for (const l in was) DB[l] = [...was[l], ...DB[l].filter((y) => !now[l].includes(y) && !was[l].includes(y))]; save(...Object.keys(was)); redraw() })
  })
}
/** What the agent reads for this app, as buttons. */
const reads = (list, words, title, fields, also) => (DB[list].length ? el('div', 'reads', words, ...DB[list].map((x) => { const b = button('', x.name, 'Change ' + x.name, () => edit(list, title, x, fields, also)); b.dataset.key = list + x.id; return b })) : '')
/**
 * What the person put away: seen, done. It holds for the words (`keys`) it was pressed for, so what the agent
 * changes since comes back, and taking that hand-in out again puts it away again.
 */
function putAway(list, flag, keys) {
  const as = (x) => JSON.stringify(keys.map((k) => x[k] ?? '')), of = flag + 'For'
  for (const x of DB[list]) if (x[flag] && x[of] === undefined) x[of] = as(x)
  return {
    is: (x) => !!x[flag] && x[of] === as(x),
    /** The answer takes it back. */
    set: (x, v = true) => { const was = [x[flag], x[of]]; x[flag] = v; x[of] = as(x); save(list); redraw(); return () => { [x[flag], x[of]] = was; save(list); redraw() } },
    clear: (x) => { delete x[flag]; delete x[of]; save(list); redraw() }
  }
}
/** A long list is cut only with a button that shows the rest. */
const unfolded = new Set()
const upTo = (key, list, n) => (unfolded.has(key) ? list : list.slice(0, n))
const showRest = (key, list, n) => { if (list.length <= n || unfolded.has(key)) return ''; const b = button('link', `Show ${list.length - n} more`, '', () => { unfolded.add(key); redraw() }); b.dataset.key = 'rest-' + key; return el('p', 'rest', b) }
/** "~/work/shop/" is called shop; an address is called by its site. */
const nameOf = (where) => (/^(https?:\/\/|www\.)/i.test(where) || !/[\\/]/.test(where) ? where.replace(/^(https?:\/\/)?(www\.)?/i, '').replace(/\/$/, '') : where.replace(/[\\/]+$/, '').split(/[\\/]/).pop()) || where

let undo = null, toastTimer
function toast(text, back) {
  let t = $('toast')
  if (!t) { t = el('div', 'toast', el('span'), button('', 'Undo', '', () => { t.hidden = true; undo?.(); undo = null })); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.append(t) }
  undo = back; t.firstChild.textContent = soft(text, 19); t.lastChild.hidden = !back; t.hidden = false
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 8000)
}

/** The entry as it is by now, with the fields the person changed in the sheet. */
const mixed = (entry, v, mine) => ({ ...entry, ...Object.fromEntries([...mine].map((k) => [k, v[k]])) })
/** One form for changing any entry; what comes in for it meanwhile stays, unless the person changed that field: fields are [key, label, 'line' | 'text' | 'day' | 'number' | { value: words }]. */
function sheet(title, entry, fields, done, remove) {
  const d = el('dialog'), v = { ...entry }, mine = new Set(), wrong = el('p', 'wrong'), form = el('form', '', el('h2', '', title))
  wrong.hidden = true
  for (const [k, label, kind, must] of fields) {
    if (typeof kind === 'object') {
      const box = el('div', 'pick'); box.setAttribute('role', 'radiogroup'); box.setAttribute('aria-label', label)
      for (const [value, words] of Object.entries(kind)) {
        const b = button('', words, '', () => { v[k] = value; mine.add(k); [...box.children].forEach((x) => x.setAttribute('aria-checked', x === b)) })
        b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', (v[k] ?? '') === value); box.append(b)
      }
      form.append(el('label', '', label, box)); continue
    }
    const i = el(kind === 'text' ? 'textarea' : 'input')
    if (kind === 'day') i.type = 'date'
    if (kind === 'number') i.inputMode = 'decimal'
    i.maxLength = kind === 'text' ? 20000 : 300; i.value = v[k] ?? ''; i.dataset.must = must ? label : ''
    i.oninput = () => { v[k] = i.value; mine.add(k) }
    form.append(el('label', '', label, i))
  }
  form.append(wrong, el('div', 'acts', remove && button('btn plain', 'Remove', '', () => { d.close(); remove() }), el('button', 'btn', 'Done')))
  form.noValidate = true
  form.onsubmit = (e) => {
    e.preventDefault()
    const missing = [...form.querySelectorAll('input, textarea')].find((i) => i.dataset.must && !i.value.trim())
    const why = missing ? missing.dataset.must + ' is missing.' : done(mixed(entry, v, mine))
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
const SIGNS = { '€': 'EUR', euro: 'EUR', euros: 'EUR', $: 'USD', us$: 'USD', '£': 'GBP', '¥': 'JPY', a$: 'AUD', au$: 'AUD', c$: 'CAD', ca$: 'CAD', nz$: 'NZD', hk$: 'HKD', s$: 'SGD', r$: 'BRL', '₹': 'INR', '₺': 'TRY', '₩': 'KRW', '₴': 'UAH', '₪': 'ILS', zł: 'PLN', kč: 'CZK' }
const CODES = new Set(Intl.supportedValuesOf('currency'))
/** A real currency's three letters, from a code or a sign. Anything else is '': never a guess. */
const curName = (v) => { const s = String(v ?? '').trim(), code = SIGNS[s.toLowerCase()] || s.toUpperCase(); return CODES.has(code) ? code : '' }
const CHECK = {
  line: (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, 400) : undefined),
  text: (v) => (typeof v === 'string' ? v.trim().slice(0, 20000) : undefined),
  // What the person gave to keep: whole, or not at all.
  paste: (v) => (typeof v === 'string' && v.length <= 200000 ? v.replace(/\r/g, '').trim() : undefined),
  day: (v) => (isDay(v) ? v : undefined),
  'day or none': (v) => (v === '' || isDay(v) ? v : undefined),
  number: (v) => ((typeof v === 'number' || typeof v === 'string') && String(v).trim() && Number.isFinite(+v) ? Math.round(+v * 100) / 100 : undefined),
  currency: (v) => curName(v) || undefined,
  yes: (v) => (typeof v === 'boolean' ? v : undefined),
  lines: (v) => (Array.isArray(v) ? v.map(CHECK.line).filter(Boolean).slice(0, 60) : undefined)
}

/**
 * Puts one hand-in into DB. `out`: what the app cannot use or could not show, and why. `odd`: what
 * came in without a field nobody could read. LISTS says it: `agent` fields and kinds, `once` for those only a new
 * entry may bring, `needs`,
 * `whole` (one of these unreadable: not the entry), `id` and `ok` for a list with rules of its own.
 */
function putIn(put) {
  const rec = { added: [], before: [] }, out = [], odd = []
  for (const list of Object.keys(put)) if (!Object.hasOwn(LISTS, list)) out.push(`there is no list "${list.slice(0, 40)}"`)
  for (const list in LISTS) for (const raw of Array.isArray(put[list]) ? put[list] : []) {
    const L = LISTS[list]
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { out.push(`${list}: not an entry`); continue }
    const name = CHECK.line(raw.name ?? raw.title ?? raw.text ?? raw.headline ?? raw.question ?? raw.id)?.slice(0, 60) || 'an entry in ' + list
    const id = L.id ? L.id(raw.id) : CHECK.line(raw.id) || uid()
    if (!id) { out.push(`${name}: ${L.idIs}`); continue }
    const old = DB[list].find((x) => String(x.id) === id), v = {}, bad = []
    for (const [k, kind] of Object.entries(old ? L.agent : { ...L.agent, ...L.once })) {
      if (raw[k] === undefined || raw[k] === null) continue
      const good = Array.isArray(kind) ? (kind.includes(raw[k]) ? raw[k] : undefined) : CHECK[kind](raw[k])
      if (good === undefined || (good === '' && L.needs.includes(k))) bad.push(k); else v[k] = good
    }
    const missing = old ? [] : L.needs.filter((k) => !(k in v)), broken = bad.filter((k) => L.whole?.includes(k))
    if (missing.length || broken.length) { out.push(`${name}: ${[...new Set([...missing, ...broken])].join(', ')} missing or not readable`); continue }
    if (!Object.keys(v).length) { out.push(`${name}: nothing in it to use`); continue }
    const e = old ? { ...old, ...v } : { ...L.fresh?.(), ...v, id }, why = L.ok?.(e)
    if (why) { out.push(`${name}: ${why}`); continue }
    const unknown = Object.keys(raw).filter((k) => k !== 'id' && !(k in L.agent) && !(k in (L.once ?? {})))
    if (unknown.length) odd.push(`${name}: ${unknown.map((k) => k.slice(0, 40)).slice(0, 8).join(', ')} left out, not something you can set here`)
    if (bad.length) odd.push(`${name} came in, but without ${bad.join(', ')} (not readable)`)
    if (old) { rec.before.push([list, id, Object.fromEntries(Object.keys(v).map((k) => [k, old[k] ?? null])), v]); Object.assign(old, v) }
    else { DB[list].push(e); rec.added.push([list, id]) }
  }
  if (typeof onPut === 'function') onPut(rec)
  return { rec, out, odd }
}
/** Takes it out again. What the person changed since stays theirs. */
function takeOut(rec) {
  for (const [list, id] of rec.added) DB[list] = DB[list].filter((x) => String(x.id) !== id)
  for (const [list, id, was, set] of [...rec.before].reverse()) {
    const x = DB[list].find((y) => String(y.id) === id)
    if (x) for (const k in set) if (JSON.stringify(x[k]) === JSON.stringify(set[k])) { if (was[k] === null) delete x[k]; else x[k] = was[k] }
  }
}

/**
 * from-agent.json: every hand-in main has not seen arrive (main/user-app-hand.ts). The page takes
 * each in once, in order, where it stands. Only the very text the person is typing right now is put
 * `aside`, kept with the entries, and comes in when they stop or leave; the entry's other fields and
 * everything else pass, so nothing old ever lands on something newer.
 * An entry counts as taken only once it is kept.
 */
const CHECKING = location.search === '?check', wait = (ms) => new Promise((r) => setTimeout(r, ms))
let full = false, composing = false, pressing = false, arriving = false, more = false, drawing = false, later = 0
/** Whether the app has the keyboard, not the chat beside it: main knows and says so. A focused field alone means nothing. */
let keys = false
/** The field the person last typed in, and when. Two minutes without a key and they are elsewhere. */
let typedIn = '', typedAt = 0
addEventListener('compositionstart', () => (composing = true), true)
addEventListener('compositionend', () => (composing = false), true)
addEventListener('pointerdown', () => (pressing = true), true)
for (const e of ['pointerup', 'pointercancel', 'dragend', 'blur']) addEventListener(e, () => setTimeout(() => (pressing = false), 50), true)
addEventListener('input', (e) => { typedIn = e.target.dataset?.key || ''; typedAt = Date.now() }, true)
addEventListener('focusout', () => { if (!drawing && document.hasFocus()) typedIn = '' }, true)
/** The field being typed in, also when nobody has said yet who has the keyboard. */
const writingIn = () => (typedIn && document.activeElement?.dataset.key === typedIn && Date.now() - typedAt < 120000 ? typedIn : '')
const typing = () => (keys ? writingIn() : '')
/** What is written over where it stands is only kept on leaving it: keeps it now, before the page turns. */
function keepHalf() { if (document.activeElement?.isContentEditable && typedIn) { document.activeElement.onblur?.(); typedIn = '' } }
/** The person is writing: what comes in must not turn the page under them. */
const midWriting = () => !!document.querySelector('dialog[open]') || (keys && !!document.activeElement?.matches('input, textarea, [contenteditable]')) || [...document.querySelectorAll('input, textarea')].some((e) => e.dataset.key !== 'draft' && e.value.trim())
async function handedIn() {
  let q
  try { q = await (await fetch('from-agent.json')).json() } catch { return [] }
  return (Array.isArray(q) ? q : [q]).filter((b) => b && typeof b === 'object' && b.id && b.put && typeof b.put === 'object')
}
const taken = () => superagent.data.get('taken', []).map(String), asides = () => superagent.data.get('aside', [])
/** What can come in now, and what is for the text being typed: a page's `hold` names that one field. */
function split(put) {
  const now = {}, held = {}
  for (const list of Object.keys(put)) {
    if (!Array.isArray(put[list])) { now[list] = put[list]; continue }
    for (const raw of put[list]) {
      const k = raw && typeof raw === 'object' && typeof hold === 'function' && hold(list, raw)
      if (!k || raw[k] === undefined || raw[k] === null) { (now[list] ??= []).push(raw); continue }
      const { [k]: text, ...rest } = raw;
      (held[list] ??= []).push({ id: raw.id, [k]: text })
      if (Object.keys(rest).some((f) => f in LISTS[list].agent)) (now[list] ??= []).push(rest)
    }
  }
  return { now, held }
}
/** The text of this entry is finished with: what still waits for it is out of date. The answer brings it back. */
function dropHeld(list, id) {
  const gone = [], left = []
  for (const b of asides()) {
    const all = b.put[list] || [], mine = all.filter((x) => String(x.id) === id), { [list]: _, ...put } = b.put
    if (mine.length) gone.push({ ...b, put: { [list]: mine } })
    if (all.length > mine.length) put[list] = all.filter((x) => !mine.includes(x))
    if (Object.keys(put).length) left.push({ ...b, put })
  }
  if (gone.length) superagent.data.set('aside', left)
  return () => { if (gone.length) { superagent.data.set('aside', [...gone, ...asides()]); arrive() } }
}
const WAITS = 'Your agent’s new text for this waits while you type. It comes in when you stop, or go to the chat.'
/** Nothing waits any more: the note that says so goes. */
function waitOver() { const t = $('toast'); if (t?.firstChild.textContent === soft(WAITS, 19)) t.hidden = true }
/** Keeps one hand-in with the entries, all of it or nothing. `aside`: what then still waits. */
function keep(b, waiting, aside) {
  const { now, held } = split(b.put), waits = Object.keys(held).length > 0, some = Object.keys(now).length > 0
  // What is being written over in the report is saved first, so that Undo has it.
  if (some && !typing()) keepHalf()
  const busy = midWriting(), { rec, out } = some ? putIn(now) : { rec: { added: [], before: [] }, out: [] }, was = ['came', 'aside'].map((k) => [k, superagent.data.get(k)])
  let say = CHECK.line(b.say) || plural(rec.added.length + rec.before.length, 'thing') + ' came in'
  if (out.length) say += `. ${plural(out.length, 'entry', 'entries')} left out: something was missing`
  try {
    if (some) { save(); superagent.data.set('came', [...cameIn(), { say, ...rec }].slice(-30)) }
    superagent.data.set('aside', waits ? [...aside, { id: String(b.id), say: some ? 'the text you were typing in' : b.say, put: held }] : aside)
    const all = [...new Set([...taken(), String(b.id)])]
    superagent.data.set('taken', all.filter((x, i) => waiting.includes(x) || i >= all.length - 80))
  } catch {
    takeOut(rec); save(); for (const [k, v] of was) if (v === undefined) superagent.data.remove(k); else superagent.data.set(k, v)
    full = true; return false
  }
  if (some) { if (typeof onCame === 'function') onCame(rec, busy); redraw() }
  if (waits && !(aside.length || b.again)) toast(WAITS)
  if (!asides().length) waitOver()
  return true
}
/** What came in and has no OK yet, oldest first. Undo takes back the newest alone: never with it the letter somebody wrote to a person who came in before. */
const cameIn = () => superagent.data.get('came', [])
function undoCame() {
  const all = cameIn(), rec = all.pop()
  if (rec) { takeOut(rec); save(); superagent.data.set('came', all) }
  redraw()
}
/** Those put aside, again: some may still have to wait. */
function settle() {
  const ids = taken(), rest = asides()
  for (let n = rest.length; n > 0; n--) {
    const [b] = rest.splice(0, 1)
    if (Object.keys(split(b.put).now).length) { if (!keep({ ...b, again: true }, ids, rest)) return; rest.splice(0, rest.length, ...asides()) }
    else rest.push(b)
  }
}
async function arrive() {
  if (CHECKING) return
  if (arriving) { more = true; return }
  arriving = true; clearTimeout(later)
  try {
    do {
      more = false
      const was = full
      full = false
      const q = await handedIn(), ids = q.map((b) => String(b.id))
      while (keys && (composing || pressing)) await wait(200)
      settle()
      for (const b of q) if (!full && !taken().includes(String(b.id))) keep(b, ids, asides())
      if (was !== full) redraw()
    } while (more)
  } finally { arriving = false }
  if (asides().length && !full) later = setTimeout(arrive, 800)
}
/** For the agent's tool, on a copy: how much of a hand-in this app can use, and why not the rest. */
async function trial(b) {
  for (const x of await handedIn()) if (!taken().includes(String(x.id))) putIn(x.put)
  const { rec, out, odd } = putIn(b.put); redraw()
  return { took: rec.added.length + rec.before.length, out: [...out, ...odd] }
}
addEventListener('sa-files', (e) => { e.preventDefault(); keys = e.detail === true; arrive() })
addEventListener('error', (e) => { if (/app is full/.test(e.message)) toast('This app is full (5 MB), so that was not kept. Remove something first.') })
arrive()

/** Marks what came in last, until the person has said OK. */
const isNew = (e) => cameIn().some((c) => c.added.some(([, id]) => id === e.id))
function came(redraw) {
  if (full) { const e = el('div', 'came', el('span', '', 'Your agent’s work does not fit: this app is full (5 MB). Remove something, then press Try again.'), button('', 'Try again', '', () => arrive())); e.setAttribute('role', 'status'); return e }
  const all = cameIn(), last = all.at(-1)
  if (!last) return ''
  const e = el('div', 'came', el('span', '', 'From your agent: ' + last.say + (all.length > 1 ? ` (and ${all.length - 1} before)` : '') + (asides().length ? '. One waits while you type there' : '')), button('', 'Undo', 'Take out: ' + last.say, undoCame), button('', 'OK', '', () => { superagent.data.remove('came'); redraw() }))
  e.setAttribute('role', 'status')
  return e
}
/** Draws again and leaves the cursor, what is marked and what is half written where it was. */
const again = (draw) => () => {
  const a = document.activeElement, key = a?.dataset.key, y = scrollY, own = key && a.isContentEditable
  const at = key && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd, a.scrollTop] : null, half = own && typedIn === key ? a.innerText : null, caret = own ? getSelection().focusOffset : 0
  drawing = true
  try {
    draw(); fit()
    const b = key && document.querySelector(`[data-key="${CSS.escape(key)}"]`)
    if (!b) return
    if (half !== null) b.textContent = half
    if (b !== document.activeElement) b.focus({ preventScroll: true })
    if (at && at[0] !== null && b.setSelectionRange) { b.setSelectionRange(at[0], at[1]); b.scrollTop = at[2] }
    if (own && b.firstChild) getSelection().collapse(b.firstChild, Math.min(caret, b.firstChild.length ?? 0))
    if (scrollY !== y) scrollTo(0, y)
  } finally { drawing = false }
}
let drawnOn = today()
const eachDay = (draw) => { const f = () => { if (drawnOn !== today() && !writingIn()) { keepHalf(); drawnOn = today(); draw() } }; document.addEventListener('visibilitychange', f); setInterval(f, 30000) }
