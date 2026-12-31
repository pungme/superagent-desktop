// Preloaded into Electron (`-r`, before the app) by the specs that measure frames: every window is
// drawn offscreen, into memory. There is no window on the Mac's screen at all, not even a transparent
// one, and the page still lays out, paints and takes the wheel at a steady rate. An app build needs
// nothing for it, so an old build is measured the same way.
//
// What it cannot show: when macOS itself puts a frame on the glass, and a trackpad's own momentum.
const Module = require('module')
const real = require('electron')

const RATE = Number(process.env.COVE_E2E_FRAME_RATE || 60)
// The name matters: Electron finds its windows by it (BrowserWindow.getAllWindows).
class BrowserWindow extends real.BrowserWindow {
  constructor(opts = {}) {
    // Glass and hidden title bars belong to a window on the screen.
    const { vibrancy: _v, visualEffectState: _s, titleBarStyle: _t, trafficLightPosition: _p, ...rest } = opts
    super({
      ...rest,
      show: false,
      webPreferences: { ...rest.webPreferences, offscreen: true, backgroundThrottling: false }
    })
    this.webContents.setFrameRate(RATE)
  }
  show() {}
  showInactive() {}
}
const shown = Object.create(real, { BrowserWindow: { value: BrowserWindow, enumerable: true } })
const load = Module._load
Module._load = function (request, ...rest) {
  return request === 'electron' ? shown : load.call(this, request, ...rest)
}
