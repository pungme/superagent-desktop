# A project's name and icon (2026-12-11, "why cant superagent do it")

A Conductor told the person it had "no tool" to rename a project or change its badge. Now one path does it for
everyone: `main/project-look.ts` (`changeProjectLook` / `undoProjectLook`, no Electron, unit-tested), the rules and
words in `shared/project-look.ts`, Electron wiring in `main/project-look-ipc.ts` (`setProjectLook`, `announceLook`).

- **Display only.** `workspaces.name` and kv `icon:<id>`; the folder on disk and git are never touched. A name `null`
  goes back to the folder's (`folderName(path)`), an icon `null` back to the detected one. The look before each
  change is kept in kv `projectLook.prev:<id>` for a one-step Undo (Undo again redoes). `icon:` and `projectLook.`
  are main-owned (`shared/kv-owned.ts`).
- **By hand**: the project row's right-click and hover ⋯ (`.sidebar-item-more`), the Conductor card's menu and the
  Conductor header menu → **Name and Icon…** → `ProjectLookSheet.tsx` (+ `project-look.css`): name, "Use the folder's
  name", icon as Picture (Choose… or drop a png/jpg/svg/gif/webp/heic/icns; the window draws it to a ≤256px PNG,
  main's `imageFileToPng` for what it cannot), Emoji or Letters on a colour (`drawBadgePng`), or Folder's own; Undo
  last change. Double-click rename and the phone's `workspace.rename` go through the same path.
- **Agents**: `app_rename_project`, `app_set_project_icon` (image path | emoji | letters + color | reset),
  `app_undo_project_look` in `app-tools.ts`, for every chat including Main. Main has no canvas, so an emoji or letters
  badge is drawn by a window running `drawBadgePng`'s own source (`renderBadge`). A tool change puts one quiet line in
  the calling chat ("Renamed supercrew to opencrew"). APP_PROMPT and `JUDGEMENT_PROMPT` say to do it, never to send
  the person to the sidebar, never "no tool".
- **Everywhere at once**: `project:look-changed` → `projectLookChanged` (hooks/useProjectIcon.ts) updates every tile
  (a reset forgets the kept icon and reads the folder again); the Conductor card reads the name from the tree. The
  phone: each workspace carries `iconRev` (`listTree`, a short hash of the override) and the Mac pushes a `tree` frame
  (`pushTree`); iOS keys `ProjectIconCache` on `iconRev` (`ProjectLookTests`). Older phones ignore the frame and
  catch up at their next connect.
- Tests: `shared/project-look.test.ts`, `main/project-look.test.ts`; real data `e2e/project-look-real.spec.ts`
  (COVE_PERF_DATA = a clone, LOOK_PROJECT=supercrew, LOOK_SHOTS: the tools over MCP from Main's chat, the sheet:
  letters, a dropped picture, Undo, back to the folder's own; light and dark).
