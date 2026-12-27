# Uploading files in the browser (2026-12-22)

The person: "can agent use file upload properly?" (an agent asked them three times to pick a key file on the
Firebase console; the input there exists only after Upload opens a dialog).

- `browser_upload_file(paths, …)` (`uploadFiles` in `automation.ts`, page side in `page-scripts.ts`) tries in order: the file window the last press asked for; a file input on the page
  (`input` = its number when there are several); with `index` / `text` / `x,y` of a button or drop area, a press on it
  (answering the file window, or using the input it brings up), then a real drop (CDP `Input.dispatchDragEvent`), only
  if the page takes the dragover, so the file never opens in place of the page.
- **The macOS file window never opens for an agent's press** (`main/file-chooser.ts`, `ChooserWatch`): click, Enter and
  Space hold it (`Page.setInterceptFileChooserDialog`) for 5 s after the press, then the person's own presses get it
  back. The held input is kept by a remote object: pages drop their detached inputs. `showOpenFilePicker` is routed
  through an input for the same 5 s (`state.pickers`). Brave has no `showOpenFilePicker`.
- **Frames from another site**: held too (their own CDP session, attached for those 5 s; human
  checks and Google sign-in frames are left alone). Files go there only when the agent names the site in `frame`,
  which also shows on the approval card. A sandboxed frame with no address is refused.
- The gate is unchanged: the tool is still `gate` in guardrail.ts, on every call.
- Tests: `main/file-chooser.test.ts`, `e2e/upload-file.spec.ts` (built-in and Brave, UPLOAD_SHOTS=<dir>).

## After the security review (2026-12-22, `main/upload-approval.ts`)

- **The card is written from the page, not from the arguments** (`uploadCard`): host, button or field, real files (links
  and ".." worked out), the true count in the first line. `describeApproval` reads that first line; `whole` keeps it from being cut
  in a narrow Conductor column. A yes is kept for that very call and the tool refuses when the site, the button or a
  file is another one by then, or when the card could not see the page or the button.
- **`frame` is a host name and the only place the file may go**: refused when the file would go to the page itself.
- **Drops**: `ChooserWatch.siteAt` asks the browser whose document is under the point, before the press, before the
  drag and right before letting go; after it, the document that should have the files must have seen the drop.
  `dropEffect` reads 'none' in the built-in pane when a page never set it: do not judge by it.
- **A person's press is never held**: every press the agent did not announce (`expect` in `asAgent`) is the person's, ends the
  holding and keeps it off for 5 s (`PERSON_MS`); a request caught anyway is reopened for them. Built-in: `onPaneInput`
  (keyboard-owner.ts), phone taps included. Brave: a listener in an isolated script world, only while holding.
  New synthetic input must go through `asAgent`, or it counts as the person's. An upload waits for those 5 s.
- A `<button>` / link that asks for no file stops there: never dropped on. Payments, orders and official forms stay
  the person's to send (tool text, prompt).
- Tests: `upload-approval.test.ts`, e2e `upload-file.spec.ts`, `upload-person-press.spec.ts` (real Brave),
  `upload-card-real.spec.ts` (COVE_PERF_DATA, AA_SHOTS). `COVE_E2E_OUT=<folder>` runs upload-file on another build.
- **The words go by the tool the gate held, never by the text** (`describeApproval(preview, toolName, root)` in
  shared/approval-words.ts, 2026-12-22). A shell command can spell "Upload a file to …" with its harmful part padded out of
  sight. Upload, key, mail, draft, edit and web wording each need their own tool; a shell tool or no known tool shows the
  whole text as a command. Every caller passes the hook's `toolName` (chat card, strip, agent's card, Today, the dot,
  notifications, phone). Tests: approval-words.test.ts, the spoof in `upload-card-real.spec.ts`.
