import { BrowserWindow, screen } from 'electron'
import type { PauseUi } from './review-pause'

/**
 * The countdown's own small window: always on top, never takes the keyboard,
 * on the display where the pointer is. Plain HTML, no preload, no script
 * access to the app: its two buttons navigate to a made-up address that main
 * intercepts.
 */

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

export function pauseHtml(what: string, ms: number): string {
  return `<!doctype html><meta charset="utf-8"><style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1d1d1f;--mut:#6e6e73;--line:rgba(0,0,0,.12);--btn:#f2f2f4;--go:#0a84ff;--bar:#ff9f0a}
@media (prefers-color-scheme:dark){:root{--bg:#2a2a2c;--fg:#f5f5f7;--mut:#a1a1a6;--line:rgba(255,255,255,.16);--btn:#3a3a3d}}
html,body{margin:0;height:100%;background:transparent;font:13px -apple-system,system-ui,sans-serif;color:var(--fg);-webkit-user-select:none;overflow:hidden}
.card{position:absolute;inset:6px;background:var(--bg);border:1px solid var(--line);border-radius:14px;box-shadow:0 8px 28px rgba(0,0,0,.28);padding:11px 14px 0;box-sizing:border-box;overflow:hidden}
.top{display:flex;gap:10px;align-items:center}
.t{flex:1;min-width:0}.h{font-weight:600}.w{color:var(--mut);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;margin-top:2px;line-height:1.3}
a{display:inline-block;text-decoration:none;color:var(--fg);background:var(--btn);border:1px solid var(--line);border-radius:8px;padding:5px 11px;font-weight:500}
a.go{background:var(--go);color:#fff;border-color:transparent}
.bar{position:absolute;left:0;bottom:0;height:3px;background:var(--bar);width:100%;transform-origin:left;animation:b ${ms}ms linear forwards}
@keyframes b{to{transform:scaleX(0)}}
</style><div class=card><div class=top><div class=t><div class=h>Going ahead in <span id=n>${Math.ceil(ms / 1000)}</span>s</div><div class=w title="${esc(what)}">${esc(what)}</div></div>
<a href="cove-pause://cancel">Cancel</a><a class=go href="cove-pause://now">Do now</a></div><div class=bar></div></div>
<script>var e=Date.now()+${ms},n=document.getElementById('n');setInterval(function(){n.textContent=Math.max(0,Math.ceil((e-Date.now())/1000))},200)</script>`
}

export function createPauseWindow(onAnswer: (id: string, c: 'cancel' | 'now') => void): PauseUi {
  const wins = new Map<string, BrowserWindow>()
  return {
    show({ id, what, ms }) {
      const pt = screen.getCursorScreenPoint()
      const wa = screen.getDisplayNearestPoint(pt).workArea
      const w = 440
      const win = new BrowserWindow({
        width: w,
        height: 106,
        x: Math.round(wa.x + (wa.width - w) / 2),
        y: wa.y + 8,
        frame: false,
        transparent: true,
        resizable: false,
        movable: false,
        focusable: false,
        skipTaskbar: true,
        hasShadow: false,
        alwaysOnTop: true,
        show: false,
        type: 'panel',
        webPreferences: { sandbox: true, contextIsolation: true, javascript: true }
      })
      win.setAlwaysOnTop(true, 'screen-saver')
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
      win.webContents.on('will-navigate', (e, url) => {
        e.preventDefault()
        if (url === 'cove-pause://cancel') onAnswer(id, 'cancel')
        else if (url === 'cove-pause://now') onAnswer(id, 'now')
      })
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      wins.set(id, win)
      void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(pauseHtml(what, ms))}`)
      win.once('ready-to-show', () => win.showInactive())
    },
    hide(id) {
      const win = wins.get(id)
      wins.delete(id)
      if (win && !win.isDestroyed()) win.destroy()
    }
  }
}
