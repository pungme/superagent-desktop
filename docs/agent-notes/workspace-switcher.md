# The workspace switcher (2026-12-22)

"i dont like the location of the workspace switcher anymore ... top left or something that feels like its a profile
view": from pictures of two spots the person picked "A: top left, like a profile". Before that it was a row of
circles, last at the sidebar's foot; the foot (`.sidebar-dock`) now holds usage and settings only.

- `components/WorkspaceSwitcher.tsx` + `workspace-switcher.css`, first thing in the sidebar under the window buttons:
  30px round icon on the sidebar's icon column (x 18), name, "N projects", chevron. A click opens the menu under it:
  every workspace (radio rows, the list scrolls from about eight), a row's ... or right-click for Rename / Delete, New
  workspace, Rename the current one. Down arrow on the button opens it; arrows, Home, End walk; Escape gives the button focus back.
- Sidebar hidden or folded for a narrow Conductor: `<WorkspaceSwitcher compact />` (App.tsx) is the icon beside the
  show-sidebar arrow, same menu, with the overlay lock because it falls over the desk (browser views). On a Mac that
  strip shares a row with the project toolbar: the strip's width and the toolbar's `margin-left` (main.css, 144px) must
  stay equal, or the drag region swallows clicks.
- Real data: `e2e/workspace-profile-real.spec.ts` (COVE_PERF_DATA, WS_SHOTS), `space-icons-real`, `sidebar-columns-real`.
