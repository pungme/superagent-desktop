# Get my invoices (the ready app)

"Collect this month's invoices for my accountant." One press, with a month and a folder. It later replaces Bills.

**Who does what.** The agent only steers (`invoices_*` tools, `main/invoices.ts`). Main reads the mails and papers,
files them and writes the rows; the agent never sets an amount, a name or a row (`apps_hand_in` with `put` is refused).

- **Mail:** `mailBetween` / `mailSource` (`main/mail.ts`) are for main only, not tools. Apple Mail is sandboxed and cannot
  save into the person's folder, so the raw mail is unpacked by us (`main/invoice-mime.ts`). From three months before
  (only to learn who bills) to the 25th of the month after (`main/invoice-mail.ts`). The date on the paper decides the month.
- **Reading:** PDFKit and Vision in a process without internet that sees only one empty folder (`main/invoice-read.ts`), then
  a model with no tools. `settle` (`shared/invoice-facts.ts`) takes nothing that is not letter by letter on the paper;
  two totals mean no amount and a doubt. Vision takes up to 40 s on a busy Mac and sometimes gives up: `again` makes it ready again before each new try and never
  takes a failed reading for an empty or damaged paper.
- **The run** (`main/invoice-run.ts`): each press of the person gives a run with only the powers it asked for (`powersOf` in
  `invoices-job.ts`). In memory only; Stop, the end of the turn, `invoices_finish`, a failed start, a changed folder and a
  restart revoke it. Every tool takes a `Grip`: wrap each wait in `g.wait`, and `g.check()` right before a write.
- **The folder** (`main/invoice-place.ts`): known by inode and birth time, reached through `/.vol/<dev>/<inode>` where the disk
  can, looked at before and after each piece of work (`inPlace`). Changed: `FolderChanged` ends the run, nothing is written.
- **Files:** only real PDF, picture, XML or CSV by their content; our names; never over a file (`main/invoice-files.ts`).
  A CSV is parsed whole, at each separator a spreadsheet might use; over `TABLE` it is refused. No quote in it is believed:
  whatever follows any separator or line end is looked at as a cell of its own. A table that starts with ID is refused (SYLK).
- **Whose paper** (`fitOf`, `whose` in `shared/invoices.ts`): the issuer has to have the company's name, in whole words. Nearly
  the name: taken with a doubt (`of: 'name'`). Only mentioned, or two fit: a saved file is left and listed (`months.aside`), unless its
  file name says the company; a paper from the company's own site is taken with the doubt. Every saved paper that is not taken is listed.
- **Table and zip** (`main/invoice-zip.ts`, in `invoice-zip-worker.ts`): each paper is hashed again as it goes in, the table
  is made from what went in, a lost or changed one becomes "Missing". Names in the zip are always ours, with the ending of what the file is (`zipName`), also for a file the person
  saved under another name; the table lists the names in the zip. 250 MB / 400 files; over that a table, no zip, no draft.
- **Sites** (`main/own-page.ts`): it only loads addresses. No click, no field, no saved login. While a page is held,
  `requestRefusal` (`shared/invoices.ts`) is asked for every request: only GET/HEAD/OPTIONS, no socket, the page itself only on
  the company's site, also at each redirect. A held page can start no worker (`worker-src 'none'`, on every answer: also a frame, `<object>` or `<embed>`). A service worker the site left in this browser on an
  earlier ordinary visit is the person's: it is not removed, and may send by itself, also after Stop. `followRefusal` picks the links. The word lists there only narrow
  it; they are not what protects. The rest is the person's ("Get it yourself"): saved into the month's folder, "Look again" takes it in.
- **Downloads:** `fetchFile` is our own GET with the browser's sign-ins, each hop on the company's site; the paper has to name
  the company. It is no page download, so `page-downloads.ts` never sees it. What a held page pushes is refused
  (`refuseDownload`, first in `wirePdfSaveBack`; `wireDownloads` skips a prevented event). A pane let go is ordinary again.
- **Rule A, every mail ends somewhere** (`shared/invoice-mails.ts`): each mail of the month that looks like an invoice mail is an
  `OpenMail` from the start and stays one until its paper is filed or its number is here (`leftOver`). What is left is named with
  day, subject and why, on the page, in the table and in the draft. "All … are here" and "Nothing is missing" are only said when none is
  left and no limit cut the pass (`cutOf`). Unknown words or a paper nobody could read keep a mail open: in doubt, name it.
  "I have it" / "Not an invoice" settle that one mail (`mails` in the page's data, `ok` is the person's). Kept in kv `invoices.mails`.
- **Rule B, one check of the issuer** (`nameDoubt` in `shared/invoices.ts`, called in `fileInvoice` and nowhere else): mail, site,
  saved file and a file that came back all go through `fileInvoice`. A forwarded paper is booked under its issuer (`passesOn`).
  Only the person removes a doubt, and `said` ties their word to that one paper (`paper`): another paper on the line starts anew.
  **Doubts** say what they are about (`openDoubts`): each goes with its own field, or with "I checked it".
- **Saved files:** every one not taken is listed by name (`takeIn`), also links, folders and pictures we cannot read.
- **The lock:** `invoicesBeforeTool` (`main/invoices-guard.ts`) in the Claude and Antigravity hooks and in `scrubOutputs`
  (`main/mcp.ts`): no shell, no other web, no mail tools, no file outside the app's folder. Codex has no such hook, so the start refuses it.
- **State** in kv: `invoices.job|rows|mails|senders|accountant|sheet|folder:<app id>` (`main/invoices-job.ts`). What the person
  corrected (`mine`) or left out (`out`) lives in the page's data, is read back from it and is never written over.

**Limits.** Mac and Apple Mail only; Claude or Antigravity; the built-in browser only; a site that changes something on a plain
GET, or a file kept on another host (a CDN), cannot be told apart or fetched; WebRTC is not covered by `requestRefusal`; Stop cannot take back a draft Mail was already asked for (`noteDraft` puts it on its own month); a site's terms are only seen when the open page says them; no "on the 1st of each month"
(`shared/app-schedule.ts` has no monthly time); a page cannot open a file, so the first page is shown as a picture.

**Tests:** `shared/invoice*.test.ts`, `main/invoice-*.test.ts`, `e2e/invoices.spec.ts` (made-up mailbox `COVE_E2E_MAIL`,
`main/mail-made-up.ts`; a hostile local site; `INVOICES_SHOTS=<dir>`). Never tried there: real Mail, a real agent, real sites.
