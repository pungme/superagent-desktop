# 2.1.32-beta.1

- **Fewer tokens, same quality:**
  - After a model fallback, a chat stays on the fallback model for an hour instead of switching back and forth (each switch re-reads the whole chat). Picking a model yourself still switches at once.
  - A Main on Default keeps the model it started on across restarts while it is in use.
  - The Conductor is no longer woken for a heartbeat identical to the last one.
  - Read-only check, review and audit agents start on Sonnet. Anything that edits, merges or releases stays on your model, and a check agent that is later asked to change something switches back to it.
  - A keep-going-until-done chat stops at $200 in a run and asks "continue at this cost?" before it goes on.
- **Typing:** no key is lost when a browser page takes the keyboard mid-sentence.
- **PR auto-fix guard:** catches merge commands hidden in `bash -c`, `eval`, `$( )` or pipes into a shell, and blocks GraphQL merges.
- **Opened agent:** its to-do list shows once (in the Tasks panel). The header keeps a single "4 of 8 done · now" line.
