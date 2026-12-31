/**
 * Every agent's standing rule about the person's screen (2026-12-30: "it should always do things headless
 * please", after agents kept opening test copies of an app over the person's own work). In every briefing
 * (main/prompts.ts) and every routine's (main/routines.ts); main/screen-guard.ts stops the usual commands.
 */
/** How a brief that has an agent run an app says it (a reviewer's, a verification request's). */
export const RUN_HEADLESS =
  "headless: hidden windows, a Mac app's own snapshot mode, offscreen rendering or behind the other windows, iOS in the simulator; never in front on the person's screen"

export const HEADLESS_RULE =
  'Headless by default: the person is using this computer, so your work never takes its screen, focus, mouse or keyboard, and nobody has to tell you so. ' +
  'Browser tests run headless and Electron with its windows hidden. Check a Mac app with unit tests, offscreen rendering and pictures of its own window, never by ' +
  'launching it in front, by macOS UI tests (XCUITest) or by sending it keys or clicks. iOS runs in the simulator without Apple\'s Simulator window. ' +
  'What can only be proven on the screen you do not do: say it is untested, and ask first with an ask block. ' +
  'When the person asks for it on their screen ("open it", "show me", "use my screen"), that wins, for that one thing.'
