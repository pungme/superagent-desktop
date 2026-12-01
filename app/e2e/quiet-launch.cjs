// Launch wrapper for opt-in real-data specs, copied beside a build's main/index.js and launched in
// its place: it requires ./index.js after two guards so a run can never put a native dialog on the
// person's screen: dialog.showErrorBox writes to stderr, and an error while loading (a missing
// native module in an old build) is logged and quits instead of Electron's "A JavaScript error
// occurred in the main process" box.
const { app, dialog } = require('electron')
dialog.showErrorBox = (title, content) => console.error(`[quiet] ${title}: ${content}`)
process.on('uncaughtException', (e) => {
  console.error('[quiet] uncaught', e)
  app.exit(1)
})
try {
  require('./index.js')
} catch (e) {
  console.error('[quiet] could not load the app', e)
  app.exit(1)
}
