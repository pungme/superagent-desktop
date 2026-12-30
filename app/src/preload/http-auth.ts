import { ipcRenderer } from 'electron'

// Own isolated view: no bridge, no page scripts, no password in the app renderer.
const CSS = `
:root{color-scheme:light dark;--bg:#fff;--fg:#18181b;--dim:#6b6b73;--line:rgba(0,0,0,.14);--field:#fff;--accent:#4f46e5}
@media(prefers-color-scheme:dark){:root{--bg:#26272d;--fg:#f2f2f4;--dim:#b3b3bd;--line:rgba(255,255,255,.18);--field:#1e1f24;--accent:#a5b4fc}}
*{box-sizing:border-box}body{margin:0;color:var(--fg);font:13px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:rgba(0,0,0,.18);min-height:100vh;display:grid;place-items:center;padding:12px;overflow:auto}
form{width:min(100%,360px);padding:22px;border:1px solid var(--line);border-radius:14px;background:var(--bg);box-shadow:0 12px 40px #0002}h1{font-size:18px;margin:0 0 8px;font-weight:600}p{margin:8px 0;color:var(--dim)}.origin{color:var(--fg);font-weight:600;overflow-wrap:anywhere;user-select:text}.warning{font-size:12px}.error{color:#c34937}label{display:block;margin-top:14px}input{display:block;width:100%;margin-top:5px;border:1px solid var(--line);border-radius:7px;background:var(--field);color:var(--fg);padding:8px 10px;font:inherit}input:focus{outline:2px solid var(--accent);outline-offset:1px}footer{display:flex;justify-content:flex-end;gap:8px;margin-top:20px}button{border:1px solid var(--line);border-radius:7px;background:var(--bg);color:var(--fg);font:inherit;padding:7px 14px}button[type=submit]{background:var(--accent);color:var(--bg);border-color:transparent}button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}@media(max-width:300px){form{padding:14px}body{padding:8px}}
`
window.addEventListener('DOMContentLoaded', () => {
  const style = document.createElement('style')
  style.textContent = CSS
  document.head.append(style)
})
ipcRenderer.on(
  'http-auth:state',
  (
    _event,
    s: { nonce: string; origin: string; proxy: boolean; insecure: boolean; retry: boolean }
  ) => {
    document.body.replaceChildren()
    const form = document.createElement('form')
    form.setAttribute('role', 'dialog')
    form.setAttribute('aria-label', 'Browser sign-in')
    form.setAttribute('aria-modal', 'true')
    const text = (tag: string, value: string, cls = ''): HTMLElement => {
      const el = document.createElement(tag)
      el.textContent = value
      el.className = cls
      form.append(el)
      return el
    }
    text('h1', s.proxy ? 'Sign in to proxy' : 'Sign in')
    text(
      'p',
      s.proxy
        ? 'Your network proxy is asking for a username and password.'
        : 'This site is asking for a username and password.'
    )
    text('p', s.origin, 'origin')
    if (s.insecure)
      text(
        'p',
        s.proxy
          ? 'The proxy connection may not be encrypted. The website’s secure connection does not protect these credentials.'
          : 'This connection is not encrypted. Your credentials could be read by others on the network.',
        'warning'
      )
    if (s.retry) text('p', 'The username or password was not accepted. Try again.', 'error')
    const field = (name: string, type: string): HTMLInputElement => {
      const label = text('label', name)
      const input = document.createElement('input')
      input.type = type
      input.name = type === 'password' ? 'password' : 'username'
      input.autocomplete = 'off'
      input.spellcheck = false
      input.maxLength = type === 'password' ? 1000 : 300
      label.append(input)
      return input
    }
    const username = field('Username', 'text'),
      password = field('Password', 'password')
    const footer = document.createElement('footer'),
      cancel = document.createElement('button'),
      submit = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = 'Cancel'
    submit.type = 'submit'
    submit.textContent = 'Sign in'
    footer.append(cancel, submit)
    form.append(footer)
    document.body.append(form)
    const send = (cancelled: boolean): void => {
      ipcRenderer.send('http-auth:answer', {
        nonce: s.nonce,
        ...(cancelled ? { cancel: true } : { username: username.value, password: password.value })
      })
      password.value = ''
      username.value = ''
      submit.disabled = true
      cancel.disabled = true
    }
    cancel.addEventListener('click', (e) => {
      if (e.isTrusted) send(true)
    })
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      if (e.isTrusted) send(false)
    })
    document.onkeydown = (e) => {
      if (e.isTrusted && e.key === 'Escape') {
        e.preventDefault()
        send(true)
      }
    }
    // Tab stays inside the prompt. Keyboard ownership itself follows the person's click.
    form.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return
      if (e.shiftKey && document.activeElement === username) {
        e.preventDefault()
        submit.focus()
      } else if (!e.shiftKey && document.activeElement === submit) {
        e.preventDefault()
        username.focus()
      }
    })
    username.focus()
  }
)
