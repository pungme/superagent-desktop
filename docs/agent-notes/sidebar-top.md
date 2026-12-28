# Sidebar top redesign (2026-12-28)

The person asked to redesign the workspace/Today/Routines/Recents/Apps/Conductor area, keeping the
profile-style switcher, its 30px icon and all actions. The project rows, dock and desk are out of scope.

- `app/src/renderer/src/components/Sidebar.tsx`: Today and Routines share a labelled navigation row;
  their active page is exposed with aria-current. Recents and Conductor opt into sidebar-top-section.
  The Conductor toggle names the needs-you count even when the narrow badge shows only its number.
- `app/src/renderer/src/components/AppsSection.tsx`: one always-visible, labelled New app action in
  the section header replaces the duplicate header plus / bottom New app row. It stays available
  with no apps or a folded list. Existing test id and creation handler stay the same.
- `app/src/renderer/src/components/sidebar-top.css`: scoped styles; paired page buttons, lighter
  collection headings and separators, consistent spacing, keyboard focus rings. At minimum width,
  buttons tighten their padding to keep icons and names together. No workspace sizing changes.
- #703 / make-change-own-branch-my70kl7g was read, not imported. It changes both Apps entry points to
  Get apps and showApps. Leave room for its separate Get apps… row under Apps: this layout has no fixed
  section height, and the compatibility fixture checks that row at 200px without overlapping Conductor.
  Keep New app creation distinct when integrating the Get apps entry. Its page is outside this change.

Opt-in real-data test: `app/e2e/sidebar-top-real.spec.ts`, COVE_PERF_DATA from data_copy and TOP_SHOTS
pointing to the project's .superagent/sidebar-top. It clones the stores, uses _user-apps.ts's fake
agents/HOME/quiet launch with mock-keychain/basic password-store, and mocks only local IPC summaries.
It checks 200/220/324/460px, light/dark, 0/3 apps, Recents folded/open, 0/3/12 needing you, long workspace
name, one/several workspaces, accessible names, keyboard navigation and a Windows CSS layout.
Real project/pinned rows and unread chats remain in the copy. TOP_DRAFT=1 is for the unmodified baseline
build and loads compact.css/paired.css/grouped.css from TOP_SHOTS for the alternative mockups.

The hidden renderer capture has a fixed sidebar backdrop instead of macOS vibrancy and omits the native
traffic lights. The switcher is checked below the reserved titlebar region. This is not a native Windows
run or a VoiceOver session. The renderer is English-only; there are no translated sidebar resources.

## Follow-up before independent review

- The disclosure-to-needs badge gap is at least 8px (now a column-gap, see the review fixes below).
- The first dark screenshot's Routines selection was real: the test had opened Routines before its
  reload and `cove.overlay` restored it. Baseline screenshots now explicitly clear that saved overlay.
  The spec captures Today, Routines, reload-restored versions, neither, and Settings, asserting both
  the rendered page and class/aria-current/computed button backgrounds in both themes.
- Settings can cover either page without resetting overlay. `app/src/renderer/src/App.tsx` now passes
  pagesCovered to Sidebar so neither page claims to be selected while Settings is visible.
- New evidence is in .superagent/sidebar-top/review-fixes-20261228; earlier pictures stay intact.

## After the independent review of dd306413

- At 200px the badge ran under the plus (a click on its edge started another Conductor) while the
  heading's scrollWidth reported no overflow. Mark, title, caret and folded count are now one unit
  (`.sidebar-conductor-line`); the badge sits beside it or wraps under the title when there is no room.
  It always says "N need you" (the number-only narrow badge is gone). Do not put the badge back on a
  line that cannot wrap: "128 need you" does not fit beside the title in a narrow sidebar.
- Apps never cuts its label; at a sidebar of 220px or less the action reads "New" (`.sac-rest` hidden),
  its accessible name stays "New app".
- AppsSection takes `covered` (pagesCovered): no app is marked while Settings covers the desk.
- The spec's `headingProblems` compares every pair of rectangles and asks elementFromPoint which button
  is at each piece's edges: 200/220/324px, 0/3/12/128 needing you, 18 apps, folded and open, both themes.

## Apps is one row (2026-12-28, later the same day)

The Apps section, its New app action and `.sac-rest` are gone: `AppsRow.tsx` is the third button of the nav, across
the full width under Today and Routines, or in line with them from 380px (a sidebar of about 400px). See user-apps.md.
