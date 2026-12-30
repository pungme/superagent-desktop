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

Tests: `main/builds.test.ts` (real repositories, a stand-in `gh`), `e2e/builds-real.spec.ts` (COVE_PERF_DATA, BUILDS_REPOS,
BUILDS_SHOTS: real and made-up projects, running, failed, many, narrow, offline, half answered, none).
