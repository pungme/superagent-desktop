# Get my invoices (the ready app)

"Collect this month's invoices for my accountant." One press, with a month and a folder. It later replaces Bills.

**Who does what.** The agent only steers (`invoices_*` tools, `main/invoices.ts`). Main reads the mails and papers,
files them and writes the rows; the agent never sets an amount, a name or a row (`apps_hand_in` with `put` is refused).

- **Mail:** `mailBetween` / `mailSource` (`main/mail.ts`) are for main only, not tools. Apple Mail is sandboxed and cannot
  save into the person's folder, so the raw mail is unpacked by us (`main/invoice-mime.ts`). From three months before
  (only to learn who bills) to the 25th of the month after (`main/invoice-mail.ts`). The date on the paper decides the month.
- **Reading:** PDFKit and Vision in a process without internet that sees only one empty folder (`main/invoice-read.ts`), then
  a model with no tools. `settle` (`shared/invoice-facts.ts`) takes nothing that is not letter by letter on the paper;
  two totals mean no amount and a doubt.
- **Files:** only real PDF, picture, XML or CSV by their content; our names; never over a file (`main/invoice-files.ts`).
  The table and zip are replaced only while they are still exactly what we wrote.
- **Sites:** one page of its own, with the built-in browser's sign-ins. `pressRefusal` / `openRefusal` (`shared/invoices.ts`)
  hold every press and address: nothing that pays, ends, changes, agrees or sends a form. The spot is read in an isolated
  world right before the press. `KEEP_OUT` and `saysKeepOut` are the sites that forbid programs.
- **Downloads:** `claimDownload` (`main/page-file.ts`) runs first in the one `will-download` listener (`wirePdfSaveBack`,
  `main/browser.ts`), only for pages made `ownPage`. The browser's own downloads (branch `browser-parity`) come after it:
  one path, not two. What a page pushes by itself is refused.
- **The lock:** `invoicesBeforeTool` (`main/invoices-guard.ts`) in the Claude and Antigravity hooks and in `scrubOutputs`
  (`main/mcp.ts`): no shell, no other web, no mail tools, no file outside the app's folder. Codex has no such hook, so the start refuses it.
- **State** in kv: `invoices.job|rows|senders|accountant|sheet|folder:<app id>` (`main/invoices-job.ts`). What the person
  corrected (`mine`) or left out (`out`) lives in the page's data, is read back from it and is never written over.

**Limits.** Mac and Apple Mail only; Claude or Antigravity; the built-in browser only; a button inside another site's frame
is not pressed; a site's terms are only seen when the open page says them; no "on the 1st of each month"
(`shared/app-schedule.ts` has no monthly time); a page cannot open a file, so the first page is shown as a picture.

**Tests:** `shared/invoice*.test.ts`, `main/invoice-*.test.ts`, `e2e/invoices.spec.ts` (made-up mailbox `COVE_E2E_MAIL`,
`main/mail-made-up.ts`; a hostile local site; `INVOICES_SHOTS=<dir>`). Never tried there: real Mail, a real agent, real sites.
