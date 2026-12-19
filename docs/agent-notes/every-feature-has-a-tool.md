# Every feature has a tool (2026-12-17, "every function in superagent should be able to have tool call or mcp")

Audit and gap list: `.superagent/tool-coverage/GAPS.md`. `main/app-tools-more.ts` (registered from `registerAppTools`)
adds app_archive_chat, app_archived, app_favorite_chat, app_duplicate_chat, app_move_chat, app_workspaces,
app_workspace, app_archive_project, app_board_remove, contacts_remove, app_skills, app_about, app_set_setting;
app_open_view gained today / routines / archived and a Settings `section`.

- **One code path**: a tool calls the function the window's IPC handler or menu calls. Logic that lived inline in
  index.ts / store.ts moved out for it: `chat-actions.ts` (duplicateAndShow, moveChatToSpaceAndTell,
  moveChatToProject, archiveProjectChecked), store's `spacesChanged` / `removeCardAndTell` / `announceBoard`,
  disk-sweep's `setAutoClean`. The theme goes to the window (`app:set-theme`) and through state.ts `setTheme`.
- **Guards kept**: deleting (a workspace, board items, contacts) asks through `requestApproval`; a conversation never
  archives / moves itself; a Conductor's Main or agent is refused by archive / move / duplicate (`conductorRole`: the
  window offers none of these for them). `SEALED_SETTINGS` (computer use, accounts, Auto-allow, self-answer, logins,
  phone, connections) are refused with where the person changes them. No tool for the Terminal pane.
- Projects are found in EVERY workspace (`allProjects` in dot-projects.ts) for tools that do not change the screen
  (these, and app_board*/rename/icon).
- **Batch 2** (`main/app-tools-manage.ts`): app_group (list / create / rename / color / collapse / move / file a project /
  delete asks), app_add_project (asks; `refusedProjectFolder` refuses `/`, home, system and Library folders),
  app_delete_project (asks; `chat-actions.ts removeProject` stops the agents, drops the browser panes, the folder on disk is
  untouched), app_routine_edit (`updateRoutineAndTell`), app_split (`app:split` to the window's `openBeside`), app_mark_chat
  (`chat:mark`), app_clean_disk. app_set_setting gained accent, links_open_in, keep_clis_updated (the window writes them:
  `app:set-accent` / `app:set-pref`, an allowlist in App.tsx). `agent_browser`, `lid_awake`, `beta_updates` are sealed too.
  app_open_project / app_new_chat / app_open_view find projects in every workspace and switch to it (`revealSpaceOf`).
  Shared with the window now: store's `createGroupFirst`, `moveWorkspaceToGroup`, `moveGroupTo`.
- Real data: `e2e/app-tools-more-real.spec.ts` (COVE_PERF_DATA a clone, TOOLS_SHOTS, TOOLS_PROJECT; quiet run). It does NOT run
  app_clean_disk: on a copy it would still sweep this Mac's real build folders.
  `e2e/app-tools.spec.ts` fails 10 tests in a quiet run on origin/main too (they need a visible window).
