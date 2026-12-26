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
- The Default workspace wears **this device's own app icon** (2026-12-23, "The default icon should change the color if user
  change the color in settings"; "Also ios should change"): the choice in Settings > General > App icon, never the accent.
  On the Mac `appIconPicture` in the store (a 96px `iconThumb`, null = the original): `applySavedIcon` sets it at start,
  Settings on every change, `iconOf` puts it over main's `SUPERAGENT_MARK`. The Mac keeps sending the original to phones; a
  phone draws its own icon. Real data: `e2e/workspace-app-icon-real.spec.ts` (COVE_PERF_DATA, WS_SHOTS).

## A new chat belongs to the workspace it was started in (2026-12-26)

"when new normal chat in a different workspace, it create a new chat in another workspace". A chat with no project
(`__desktop_chat__`) carries its own `chats.spaceId`, and main used to fill in whatever workspace the Mac showed when the row
was written: wrong for a phone showing another one (every time), and for a switch while the chat was being made.

- Whoever makes one says where: `createChat(ws, cwd, incognito, spaceId)`, IPC `chat:create`, the phone's `chat.create`
  `{spaceId}` (answered with `spaceId`; none back = an older Mac, and the phone moves the chat). Unknown or missing: the Mac's own.
- In the window read it with `spaceOnScreen()` BEFORE the first await: the workspace just picked (`switchSpace`), even while the
  one before is still drawn. Switch through `switchSpace`, never `cove.spacesSwitch` directly.
  Making a workspace is a switch too: `createSpace` (state.ts) chooses its id at the click, so it is known before main answers.
- Words typed on the start screen go to the chat made for them (`lib/send-first.ts`): its own composer when it is on screen,
  else main (`chat:send-first`, only into a chat with nothing in it), else that chat's draft. Never a broadcast without a chatId.
- `newChat` answers late: when another workspace is on screen by then, its list and open chat are left alone.
- `e2e/new-chat-workspace-real.spec.ts` (COVE_PERF_DATA, NCW_SHOTS): 8 orders of New chat and switching with slowed IPC, and a phone.
