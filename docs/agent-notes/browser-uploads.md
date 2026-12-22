# Uploading files in the browser (2026-12-22)

The person: "can agent use file upload properly?" (an agent asked them three times to pick a key file on the
Firebase console; the input there exists only after Upload opens a dialog).

- `browser_upload_file(paths, …)` tries in order: the file window the last press asked for; a file input on the page
  (`input` = its number when there are several); with `index` / `text` / `x,y` of a button or drop area, a press on it
  (answering the file window, or using the input it brings up), then a real drop (CDP `Input.dispatchDragEvent`), only
  if the page takes the dragover, so the file never opens in place of the page.
- **The macOS file window never opens for an agent's press** (`main/file-chooser.ts`, `ChooserWatch`): click, Enter and
  Space hold it (`Page.setInterceptFileChooserDialog`) for 5 s after the press, then the person's own presses get it
  back. The held input is kept by a remote object: pages drop their detached inputs. `showOpenFilePicker` is routed
  through an input for the same 5 s (`state.pickers`). Brave has no `showOpenFilePicker`.
- **Frames from another site**: held too (their own CDP session, attached for those 5 s, no script run in them; human
  checks and Google sign-in frames are left alone). Files go there only when the agent names the site in `frame`,
  which also shows on the approval card. A sandboxed frame with no address is refused.
- The gate is unchanged: the tool is still `gate` in guardrail.ts, on every call.
- Tests: `main/file-chooser.test.ts`, `e2e/upload-file.spec.ts` (built-in and Brave, UPLOAD_SHOTS=<dir>).
