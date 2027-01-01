import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        // index: boot.ts, the first code of main (quiet errors for agent and test runs), which
        // loads app: the app. sim-input-worker: the simulator's input, in a process
        // of its own so a finger on it never waits behind main.
        input: {
          index: resolve('src/main/boot.ts'),
          app: resolve('src/main/index.ts'),
          'transcript-worker': resolve('src/main/transcript-worker.ts'),
          'store-read-worker': resolve('src/main/store-read-worker.ts'),
          'git-read-worker': resolve('src/main/git-read-worker.ts'),
          'invoice-zip-worker': resolve('src/main/invoice-zip-worker.ts'),
          'stall-watch-worker': resolve('src/main/stall-watch-worker.ts'),
          'sim-input-worker': resolve('src/main/sim-input-worker.ts')
        },
        // ws is a runtime dependency (shipped in node_modules); its optional native
        // accelerators must not be resolved at bundle time.
        external: ['ws', 'bufferutil', 'utf-8-validate']
      }
    }
  },
  preload: {
    build: {
      rollupOptions: {
        // index: the app window's bridge. pane: the browser pane's own, tiny
        // preload (the Firefox identity on Google's sign-in pages). user-app: all that a
        // page of an app made here gets (its own data).
        input: {
          index: resolve('src/preload/index.ts'),
          // login-offer: the saved-login offer above a page (main/login-hand.ts).
          pane: resolve('src/preload/pane.ts'),
          'login-offer': resolve('src/preload/login-offer.ts'),
          'http-auth': resolve('src/preload/http-auth.ts'),
          'user-app': resolve('src/preload/user-app.ts')
        }
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react()],
    // Dictation's Whisper runs in a module worker (lib/asr.worker.ts), which
    // loads the speech library in pieces.
    worker: { format: 'es' }
  }
})
