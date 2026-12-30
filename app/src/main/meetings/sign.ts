import { app, Menu, nativeImage, powerSaveBlocker, Tray, type BrowserWindow } from 'electron'
import { QUIET } from '../quiet'

/** Only a test copy goes without the signs: in the real app no environment variable takes them away. */
const UNSEEN = !app.isPackaged && (QUIET || !!process.env.COVE_USER_DATA)

/**
 * A recording is seen from everywhere, also with the window behind Zoom or closed to the Dock: the
 * time in the menu bar with Stop under it, and a mark on the Dock icon. The Mac stays awake for it.
 */
let tray: Tray | null = null
let beat: ReturnType<typeof setInterval> | null = null
let awake: number | null = null

function dot(): Electron.NativeImage {
  const n = 32
  const px = Buffer.alloc(n * n * 4)
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const a = Math.max(0, Math.min(1, 10.5 - Math.hypot(x - 15.5, y - 15.5)))
      // BGRA, premultiplied.
      px.writeUInt32LE((Math.round(a * 255) << 24 | Math.round(a * 255) << 16 | Math.round(a * 59) << 8 | Math.round(a * 48)) >>> 0, (y * n + x) * 4)
    }
  return nativeImage.createFromBitmap(px, { width: n, height: n, scaleFactor: 2 })
}

export function signOn(o: { win: BrowserWindow | null; time: () => string; stop: () => void; show: () => void }): void {
  signOff()
  awake = powerSaveBlocker.start('prevent-app-suspension')
  if (UNSEEN) return
  if (process.platform === 'win32') o.win?.setOverlayIcon(dot(), 'Recording a meeting')
  else app.dock?.setBadge('REC')
  try {
    tray = new Tray(dot())
    tray.setToolTip('Superagent is recording a meeting')
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Recording a meeting', enabled: false },
      { label: 'Show it', click: o.show },
      { label: 'Stop and write the minutes', click: o.stop }
    ]))
    const paint = (): void => tray?.setTitle(` ${o.time()}`, { fontType: 'monospacedDigit' })
    paint()
    beat = setInterval(paint, 1000)
  } catch (e) {
    console.error('[meetings] no menu-bar sign', e)
  }
}

export function signOff(win?: BrowserWindow | null): void {
  if (beat) clearInterval(beat)
  beat = null
  tray?.destroy()
  tray = null
  if (awake !== null && powerSaveBlocker.isStarted(awake)) powerSaveBlocker.stop(awake)
  awake = null
  if (process.platform === 'win32') win?.setOverlayIcon(null, '')
  else if (!UNSEEN) app.dock?.setBadge('')
}
