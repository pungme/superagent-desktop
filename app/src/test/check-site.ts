import { createServer } from 'http'
import type { AddressInfo } from 'net'

/**
 * A small sign-in page with a "verify you are human" box in it that behaves like the real one: a frame
 * from another host, which gives no answer in a browser under remote control, after which the page says
 * so in its own words. `/login?pass` answers at once; `/contact` has the box but no sign-in.
 * Set COVE_E2E_CHECK_HOST to `checkHost` so the frame counts as the check (google-signin.ts).
 */
export async function checkSite(): Promise<{
  url: string
  checkHost: string
  /** Every page asked for, in order. */
  asked: string[]
  close: () => void
}> {
  const asked: string[] = []
  const server = createServer((req, res) => {
    const path = req.url ?? '/'
    const { port } = server.address() as AddressInfo
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    if (path.startsWith('/turnstile/')) {
      res.end(`<body style="margin:0;font:15px system-ui;padding:20px;background:#fafafa">Verifying…
<script>setTimeout(() => parent.postMessage(location.search === '?pass' ? 'passed' : navigator.webdriver ? 'failed' : 'wait', '*'), 300)</script>`)
      return
    }
    if (path === '/favicon.ico') return void res.end()
    asked.push(path)
    const signIn = !path.startsWith('/contact')
    res.end(`<!doctype html><title>${signIn ? 'Log in' : 'Contact'}</title>
<style>body{font:16px system-ui;max-width:380px;margin:60px auto}input,button{display:block;width:100%;box-sizing:border-box;padding:12px;margin:6px 0 16px;font:inherit}iframe{width:100%;height:65px;border:1px solid #ddd}#no{color:#d33}</style>
<h1>${signIn ? 'Welcome back.' : 'Contact us'}</h1><form onsubmit="return false">
${signIn ? '<label>Email address<input type="email"></label><label>Password<input type="password"></label>' : '<input placeholder="Message">'}
<div id="check"><iframe src="http://localhost:${port}/turnstile/f${path.includes('pass') ? '?pass' : ''}"></iframe></div>
<input type="hidden" name="cf-turnstile-response"><p id="no"></p><button>Continue</button></form>
<script>addEventListener('message', (e) => {
  if (e.data === 'passed') document.querySelector('[name=cf-turnstile-response]').value = 'ok'
  if (e.data !== 'failed') return
  document.getElementById('check').remove()
  document.getElementById('no').textContent = "The security check couldn't be shown. Refresh the page, or try again later."
})</script>`)
  })
  await new Promise<void>((r) => server.listen(0, () => r()))
  const { port } = server.address() as AddressInfo
  return {
    url: `http://127.0.0.1:${port}`,
    checkHost: `localhost:${port}`,
    asked,
    close: () => server.close()
  }
}
