# First run: the start surface and the Conductor's introduction (2026-12-01)

- **Start surface** (`components/StartScreen.tsx` + `start-screen.css`): shown whenever no project is on screen
  (a new person, or none open; App renders it beside the hidden workspaces, never instead of them, so their
  agents keep running). A big "Ask anything…" box (Return sends into a new chat in Chats via `cove:new-chat`,
  Shift+Return a new line), four example chips that fill the box, "Pick a folder to work on" (adds the project
  WITHOUT opening it, `addFolderProject` in `lib/start-surface.ts`, then lists it and "Open it"), and the
  Conductor card (landing line, three lines, a silent loop) with Start Conductor for the picked / chosen project
  (or Open the Conductor when it has one; Pick a folder to start with none).
- **Setting up** has a Conductor step after the choices (`OnboardingConductor.tsx`, "Step 3 of 4", shown once,
  `cove.conductorIntroduced`): Start a Conductor for <project> / Pick a folder to start / Later, and where to
  find it later. A start chosen there is kept in `cove.pendingConductor` and App opens the Start Conductor
  sheet once the app is on screen. Anything can open the sheet with `askStartConductor(ws)` (`cove:start-conductor`).
- **Existing users**: the sidebar's Conductor section with no Conductor (`ConductorEmpty` in Sidebar.tsx) shows
  one card (what it is + Start Conductor) until dismissed or a Conductor starts, then one "+ Start Conductor"
  line (`cove.conductorHint` {shownAt, dismissedAt}). Start uses the project on screen, else the only one, else
  a short list, else picks a folder first. ⌘K "Start Conductor" per project without one.
- The loop (`assets/onboarding/conductor-loop.webm`, 285 KB, still `conductor-still.jpg`) is cut from the landing
  film's real-app stills (agents list: ten agents starting, one asking); reduced motion gets the still.
  The iPhone's Welcome screen has a matching card (`conductorNote` in RootView.swift).
- e2e: `start-screen.spec.ts`, `onboarding-choices.spec.ts`; pictures `first-run-shots.spec.ts` (FIRST_SHOTS,
  FIRST_TAG, COVE_APP_OUT); real data `onboarding-conductor-real.spec.ts` (COVE_PERF_DATA, REALINTRO_SHOTS: with
  Conductors no hint; the same stores with Conductors cleared in the clone: hint, sheet, ⌘K, dismiss).
