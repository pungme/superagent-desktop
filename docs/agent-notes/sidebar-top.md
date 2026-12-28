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
  Get apps and showApps. When integrating, keep this single header action, replace its words and handler
  with that branch's Get apps action, and preserve its active-page treatment. Its page is outside this change.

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
