# The Builds tab (2026-12-28, "Where will the new shipping view be then? Its not for every user i mean")

A view of the Todo pane with its own icon in the strip (its tab on top went on 2026-12-30): what is out (stable and beta apart), a release that runs with its
steps and time left, a failed one with a link, the changes in no build yet, earlier builds. Read-only on purpose: the go
for a release stays a question in the chat. Agents read the same page with `app_builds`.

- **One rule for who has it**: `buildsShown(page)` in `shared/builds.ts` (a repository that really released or built
  something). The window, the phone and the tool ask only that. A project without it gets no icon, hint or empty page.
- **`main/builds.ts` reads, `shared/builds.ts` decides, `BuildsPanel.tsx` shows.** No local sign (a tag, a release workflow, an Apple project, a
  TestFlight title) = no `gh` call. A repository the person cannot push to is not theirs to ship.
- Kept in kv `builds.<project>`, so the icon is there at once after a restart; ChatDesk asks when a project comes on screen.
  A look is old after 5 min, 30 s while something runs, 2 min after GitHub did not answer or while a run waits to start.
- **Never "Everything is in the last build" without the whole answer.** One call unanswered (releases, runs, Xcode Cloud,
  the new commits of main, or more of those than were read) makes the page `checked: false`: `waitingWord` then says what is
  not known. A repository GitHub has ever answered about (`answered`) keeps that row, or stays without one, until the next
  whole answer; another gets the best guess.
- A queued run "waits to start" and is no build under way; one that newer runs went past is left out.
- Links open only through `buildLink` (https, github.com or appstoreconnect.apple.com); iOS `BuildWords.link` is its copy.
- `app_open_view` with `builds` says "no builds" for a project that ships nothing and opens nothing.
- Nothing here fetches. GitHub is asked for main's tip and the commits this checkout lacks.
- TestFlight: `main/testflight-builds.ts`. Xcode Cloud's result means "built", never "live with testers", and has no number.
- Time left: the middle of the last five runs that really released (a run that found nothing to release is short and
  does not count); nothing is said before there are three.
- A repository deployed by hand (the relay) leaves no trace on GitHub, so it has no row.
- **Phone** (`companion/builds-rpc.ts`, `packages.builds` 1): `builds.projects` says which projects have the page (it looks
  one by one at those not looked at for 8 min, so a project that starts or stops shipping is noticed), `builds.get` gives it. iOS: `BuildsView`, `Connection+Builds.swift`; entered from the
  project's hold menu and the chat's ⋯ menu, beside Contacts. Its words are a copy of `dayWord` / `leftWord` / `waitingWord`: change both.

## Status of each build (2026-12-31, "cant we show status here as well?")

- **Without a key** a row says what GitHub knows: Built, Failed, Released (`rowStatus`). Never more than "Built" for TestFlight.
- **With an App Store Connect key** (role Developer: the smallest with read access to Xcode Cloud, developer.apple.com/help/account/access/roles)
  the row has version, number and status at Apple. `shared/apple-builds.ts` words (states from Apple's OpenAPI file 4.6.1; an unknown one is
  quoted), `main/app-store-connect.ts` reads, `withApple` in builds.ts puts it on the rows (`Build.apple`, `BuildsPage.apple`, both optional: the
  phone gets them, iOS does not draw them yet). `Build.state` stays GitHub's.
- **Matching**: Xcode Cloud run's `sourceCommit` = the row's commit, in the product whose repository is this one. Else the number in the commit
  title, only when exactly one build of the app has it, uploaded after the commit, of the version the title names, and made by no Xcode
  Cloud run. Else "Built, not found at Apple". "Built, status not known" when nobody can say: beyond the 600 newest runs, two builds with the
  number, one uploaded shortly before the commit, or a much later one when the title names no version. Never by day or order.
- **A slow Apple holds up nobody**: GitHub's part is written first (`asking`), Apple's when it comes: 15 s a request, 30 s a look, 8 MB an
  answer, counted unpacked. Hold the timer until the body is read: `AbortSignal.timeout()` can be collected before that. A change of the key
  (`appleKeyChanged`) ends the look under way, and only the look in `reading` may write.
- **No whole answer, no change**: the last statuses stay and the page says from when. Any part unanswered counts as no answer.
- `AppleConnect.tsx` shows the App Store Connect connection form and status source on the Builds page. Its controls are for the person, marked `data-agent-off`; the window receives the key’s name only.
- **The key** (`main/apple-key.ts`): the .p8 is read in main (dialog or a dropped path), the window gets its name only. Kept in `own-keys.vault`
  (`main/own-key-vault.ts`), a file of its own: an older Superagent leaves it alone, and ask_for_key's tools cannot list, name or use it. GET only, one host, no redirect, and a token per request that lives two
  minutes and names that one GET in its `scope`. Shared between projects on request (Apple gives a .p8 out once); the last project deletes it.
- Never tried with a real key: if Apple refuses a good one, look at `scope` in `tokenFor` first.

Tests: `shared/apple-builds.test.ts`, `main/app-store-connect.test.ts`, `main/apple-key.test.ts`, `e2e/builds-status-real.spec.ts` (COVE_PERF_DATA, STATUS_SHOTS).
Older tests: `main/builds.test.ts` (real repositories, a stand-in `gh`), `e2e/builds-real.spec.ts` (COVE_PERF_DATA, BUILDS_REPOS,
BUILDS_SHOTS: real and made-up projects, running, failed, many, narrow, offline, half answered, none).
