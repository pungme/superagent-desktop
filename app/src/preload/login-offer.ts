import { ipcRenderer } from 'electron'

/**
 * The offer at a sign-in field, drawn by Superagent in a small view of its own
 * above the page (main/login-hand.ts): not part of the page, so the page cannot
 * read, cover or press it, and an agent's browser tools, which only ever act on
 * the page, cannot either. It knows user names, never a password. The document is
 * an empty data: page with no script of its own; everything is built here.
 */

interface State {
  nonce: string
  mode: 'key' | 'list'
  site: string
  inside: string | null
  rows: { id: string; username: string; name: string }[]
  note: string | null
}

const KEY =
  '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="7" cy="10" r="3.5"/><path d="M10.5 10h7M15 10v2.5M17.5 10v2"/></svg>'

const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#18181b;--dim:#6b6b73;--line:rgba(0,0,0,.12);--hover:#f1f1f4;--accent:#4f46e5}
@media(prefers-color-scheme:dark){:root{--bg:#26272d;--fg:#f2f2f4;--dim:#a2a3ab;--line:rgba(255,255,255,.14);--hover:rgba(255,255,255,.08);--accent:#a5b4fc}}
*{box-sizing:border-box;margin:0}
html,body{background:transparent;overflow:hidden;font:13px/1.35 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--fg);-webkit-user-select:none;cursor:default}
button{font:inherit;color:inherit;background:none;border:0;text-align:left}
svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;display:block}
.key{width:28px;height:28px;border-radius:8px;border:1px solid var(--line);background:var(--bg);display:grid;place-items:center;color:var(--dim)}
.key:hover{color:var(--fg)}
.box{background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:5px}
.site{display:flex;gap:4px;align-items:baseline;padding:5px 8px 6px;font-size:11.5px;color:var(--dim);min-width:0}
.site b{color:var(--fg);font-weight:600;overflow-wrap:anywhere}
.rows{max-height:220px;overflow-y:auto}
.row{display:flex;align-items:center;gap:9px;width:100%;padding:6px 8px;border-radius:7px}
.row:hover,.row:focus-visible,.link:hover{background:var(--hover);outline:none}
.row i{flex:none;width:26px;height:26px;border-radius:7px;display:grid;place-items:center;background:var(--hover);color:var(--dim)}
.row span{min-width:0;display:block}
.row strong,.row em{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.row strong{font-weight:550}
.row em{font-style:normal;font-size:11.5px;color:var(--dim)}
.why{padding:2px 8px 8px;color:var(--dim);font-size:12px}
.foot{display:flex;gap:2px;border-top:1px solid var(--line);margin-top:4px;padding-top:4px}
.link{padding:5px 8px;border-radius:7px;font-size:12px;color:var(--accent)}
.link:focus-visible{outline:2px solid var(--accent)}
`

function el(tag: string, cls: string, text?: string): HTMLElement {
  const n = document.createElement(tag)
  if (cls) n.className = cls
  if (text !== undefined) n.textContent = text
  return n
}

let state: State | null = null
const send = (what: string, id?: string): void => {
  if (state) ipcRenderer.send('login-offer:do', { nonce: state.nonce, what, id })
}
/** A button that takes only a real press. */
function press(n: HTMLElement, what: string, id?: string): HTMLElement {
  n.addEventListener('click', (e) => {
    if (e.isTrusted) send(what, id)
  })
  return n
}

/** The list's own height at the view's width now: said again when the view was resized, as it
 *  is first drawn while the view still has the key's size. */
function measure(): void {
  const box = document.querySelector('.box')
  if (!state || !box || innerWidth < 200) return
  const height = Math.ceil(box.getBoundingClientRect().height)
  ipcRenderer.send('login-offer:size', { nonce: state.nonce, height })
}

function draw(s: State): void {
  state = s
  const root = document.body
  root.replaceChildren()
  if (s.mode === 'key') {
    const k = el('button', 'key')
    k.innerHTML = KEY
    k.title = s.rows.length ? 'Fill a saved login' : 'Save a login for this site'
    k.setAttribute('aria-label', k.title)
    k.dataset.testid = 'login-key'
    root.append(press(k, 'open'))
    return
  }
  const box = el('div', 'box')
  box.dataset.testid = 'login-list'
  box.setAttribute('role', 'dialog')
  box.setAttribute('aria-label', `Saved logins for ${s.site}`)
  const site = el('div', 'site')
  site.append(
    el('span', '', s.rows.length ? 'Sign in to' : 'No saved login for'),
    el('b', '', s.site)
  )
  box.append(site)
  if (s.note) box.append(el('div', 'why', s.note))
  else if (!s.rows.length)
    box.append(el('div', 'why', 'Sign in and Superagent offers to save it, or add it now.'))
  const rows = el('div', 'rows')
  for (const r of s.rows) {
    const b = el('button', 'row')
    b.dataset.testid = 'login-choice'
    const icon = el('i', '')
    icon.innerHTML = KEY
    const words = el('span', '')
    words.append(el('strong', '', r.username || r.name))
    if (r.username && r.name !== r.username && r.name !== s.site) words.append(el('em', '', r.name))
    b.append(icon, words)
    rows.append(press(b, 'pick', r.id))
  }
  if (s.rows.length) box.append(rows)
  if (s.inside && s.rows.length) box.append(el('div', 'why', `Shown inside ${s.inside}`))
  const foot = el('div', 'foot')
  const add = press(el('button', 'link', s.rows.length ? 'Add another…' : 'Add login…'), 'add')
  add.dataset.testid = 'login-add'
  foot.append(add)
  if (s.rows.length) foot.append(press(el('button', 'link', 'Manage'), 'manage'))
  box.append(foot)
  root.append(box)
  measure()
}

window.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style')
  style.textContent = CSS
  document.head.append(style)
  ipcRenderer.on('login-offer:state', (_e, s: State) => draw(s))
  ipcRenderer.on('login-offer:focus', () =>
    document.querySelector<HTMLElement>('.row, .link')?.focus()
  )
  window.addEventListener('resize', measure)
  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted) return
    if (e.key === 'Escape') return send('close')
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = [...document.querySelectorAll<HTMLElement>('.row, .link')]
    const i = all.indexOf(document.activeElement as HTMLElement)
    all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length]?.focus()
  })
  ipcRenderer.send('login-offer:ready')
})
