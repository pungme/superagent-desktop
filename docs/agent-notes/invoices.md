# Get my invoices (a ready agent; people read "agent", the code says app)

"Collect this month's invoices for my accountant." One press, with a month and a folder. It later replaces Bills.

**Who does what.** The agent only steers (`invoices_*` tools, `main/invoices.ts`). Main reads the mails and papers,
files them and writes the rows; the agent never sets an amount, a name or a row (`apps_hand_in` with `put` is refused).

- **Mail:** `mailBetween` / `mailSource` (`main/mail.ts`) are for main only, not tools. Apple Mail is sandboxed and cannot
  save into the person's folder, so the raw mail is unpacked by us (`main/invoice-mime.ts`). From three months before
  (only to learn who bills) to the 25th of the month after (`main/invoice-mail.ts`); opened from seven days before the month, since the invoice of the 1st is often mailed ahead. The date on the paper decides the month.
- **Reading:** PDFKit and Vision in a process without internet that sees only one empty folder (`main/invoice-read.ts`), then
  a model with no tools. `settle` (`shared/invoice-facts.ts`) takes nothing that is not letter by letter on the paper;
  two totals mean no amount and a doubt. Vision takes up to 40 s on a busy Mac and sometimes gives up: `again` makes it
  ready again before each new try, two minutes for one paper, and then says 'failed', which is never told as damaged or empty.
- **The run** (`main/invoice-run.ts`): each press of the person gives a run with only the powers it asked for (`powersOf` in
  `invoices-job.ts`). In memory only; Stop, the end of the turn, `invoices_finish`, a failed start, a changed folder and a
  restart revoke it. Every tool takes a `Grip`: wrap each wait in `g.wait`, and `g.check()` right before a write.
- **The start** (`registerInvoiceSteps` in `invoices-job.ts`, over `user-app-steps.ts`): `ready` checks and gives the run, `over` takes it back when the
  start did not happen, `offer` is the month and folder on the button. Months come from `shared/months.ts`.
- **The month of a press** is the one on the page: a page saves a moment after a change, so `startUserApp` first has it send and written (`savedNow` in
  `user-app-view.ts`). No answer in 1.5 s: it does not start and says so, rather than draft the month shown before (dd3).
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
- **The browser's own sign-in window** (`http-auth-guard.ts`) shuts agents out of a chat's pages, and these tools do not pass its gate in mcp.ts:
  `shutOut` asks before and after every look and file. **A page signed in to there stays shut for as long as it lives, blank or not**, so
  `leave` throws it away (`retireClosedPage`) and waits until the browser forgot the sign-in, also after Stop; before, every later company
  was refused (#881). **Whose page shut the chat out is asked of the page (`visitOf`: the very page, still there and held), never of the company
  asked for now** (#882): the agent's own goes and its company is marked `locked`, then the next one opens in the same call; one of the person's stays and is
  named (`busy`). `locked` never says "sign in, then press Get it": the site stays closed to the chat (`isClosedSite`). The wait is at most 15 s
  (`LEAVE_MS`), then the row says `closing`; nothing is opened before that page is gone. **Limit, on purpose:** a browser that NEVER says
  it forgot keeps this chat's later jobs shut until Superagent restarts (each call ends at once, in words). The guard is not released and the
  work is not dropped on a timeout. When it ends late, all opens again by itself; other chats browse on meanwhile. What `invoices_download`
  fetched is thrown away when its page went, asked after each wait. A held page is never
  swapped for a new one (`pageFor`), which would not be held. Electron has one `onBeforeRequest` listener per session, so that guard and
  the hold both go through `page-requests.ts`: **never call `onBeforeRequest` on the browser's session yourself**.
- **Downloads:** `fetchFile` is our own GET with the browser's sign-ins, each hop on the company's site; the paper has to name
  the company. It is no page download, so `page-downloads.ts` never sees it. What a held page pushes is refused
  (`refuseDownload`, first in `wirePdfSaveBack`; `wireDownloads` skips a prevented event). A pane let go is ordinary again.
- **How everything ends** (`shared/invoice-mails.ts`, the one place; do not settle anything elsewhere): every looked-at mail and
  every paper is filed, named as open, or put aside by the person's own press. Settling by itself needs proof; a doubt is named.
  - **One rule for two papers that look alike: certain, or ask** (`place`, asked by `fileInvoice`, the only way in; no special case per
    finding). Certain = the same bytes; the same number, sum and own invoice date (sent again); or number and sum with exactly one of them a
    receipt. Never with an address in doubt. Then one counts, the invoice before its receipt (`goesFirst`), also over the six months around
    (`linesAround`). Any other pair with one number and sum: the line that is here stays as it is, the new one is not counted and asked about
    (`beside.sure` false: "Count it too" / "It is the same"), the month is not whole, and the agent and the draft say so. In one month the
    paper with an address doubt is always the one that is asked about, whichever was read first; another month never changes because of it.
    Same number with another sum, or a later receipt or reminder of that sum with no invoice number ('maybe'): both count, with a question.
  - `restsOn` asks it anew each time: when the counted one is gone, the other counts again; left out by the person, it is asked about.
    `stepBack` changes the other month, and so does `putRow` when a line another month leans on goes or returns: `changed`, its table is old.
  - **What a paper calls itself** (`nameOf`, `shared/invoice-kind.ts`) is the one answer behind the sign of its sum and the trust in its day, asked only
    in `settle`, so mailed, saved and fetched papers are alike.
    - First every line is looked at without the company's name, "Document type:", a page number and spaced letters (`bareOf`). A whole title line of
      money back is taken off, minus or not; a correction only with its printed minus.
    - Before anything else counts, one test asks every line of the paper for money back (`speaksOfBack`): `STRONG` words anywhere, `WEAK` ones only as a
      short line of the top. No hit: a row that is not the whole sum or takes something off, 0.00, what only could happen (`COULD`, `RULES`), `NOT_BACK`.
      A hit = no `amount` but `Facts.either`, "Not counted yet", and the page's two buttons. An invoice with a minus: the same.
      Asked before those: a sentence that says it happened (`HAPPENED`) or that the money goes to who reads it (`TO_YOU`: "Sie erhalten … zurück", "we will
      pay … to your account"). Only a condition BEFORE it (`IF`) stops that, never a "may take 5 days" behind it.
    - **Who gets the money** (`payeeOf`, `withPayee`, in `readPaper`): the model that reads the facts also answers `gets`: company, reader or unclear. Only
      an exact "company" lets a sum count; anything else, and no answer, makes it `Facts.either`. It never sets a sign or a sum and never ends a question of
      the rules, so a paper that steers it gets what the rules say. Do not lengthen the phrase lists for a new wording: that is what this is for.
      No model at all = every paper waits (`unasked`); the next look that gets an answer settles it (`nowRead`).
      Two papers with the same number, day and sum of which nobody could read one (`unread`) never settle each other: the second is filed beside the
      first with `beside.unread`, its file is in the folder and the zip, and both lines ask. Only files with the same words (`wordsOf`: all but a line
      "Copy" or "Page 1") are one without a question; an XML has no such mark (`Paper.fields`), as only some fields of it are read.
      What such papers are to each other is never patched case by case. Five rules, held in one place (`groupOf`, `arrange` and `mayBeOne`, pure, above them in
      `shared/invoice-mails.ts`); `workOut` only fetches the papers and writes down what comes out:
      1. A settled pair is never taken apart: the resting one only follows its line.
      2. A group is made of links (`beside`, the same file) and of what the papers say, over every month there is, never of the month looked at. A receipt
         that names no invoice is no link, or one price a month would tie a whole year together.
      3. What the person said stays: that paper is a line with their word. One they dated into another month keeps what the paper says in `Rec.own`, and is
         compared by that; `facts` has their day and sum.
      4. What is not certain asks, and nothing outside the group is touched. A note about another paper has its line in `by`, so it goes when it is no
         longer true.
      5. Two that may be one invoice never both count without an open question about those two, or the person's answer about those two. `mayBeOne` says which
         may be (by `Rec.own` and the paper's own month, `homeOf`), `askAbout` keeps it in `Rec.twins` of the later filed one, by the mark of the paper, at
         every look and also while one is left out. Whether it is asked is worked out when it is shown (`twinDoubts` in the job, `asks` on the page): while
         both count and `two` (pairs of marks, `pairOf`) does not have it. So leaving out, taking back and dating only hide or show a question. "It is the
         same" is kept as `beside <mark>`, "Count it too" as `both` and that pair in `two`. The other month says "Still open in …" (`askedIn`).
      - **Two addresses.** The pair question is asked across addresses too (`mayBeCompany`: a name, its start, or the word of a site), at once, before anyone says
        "This address is theirs". It only asks: what makes one paper take another's place is still `sameCompany`, which two sites never pass (CC1).
      - **A receipt that names its invoice asks only about that one.** Once an invoice with that number came, `ofAnother` in `askAbout` keeps such a receipt or
        reminder from being asked about papers with another number: six equal months are 6 questions, not 15. Without a number, or before its invoice is
        here, it asks as before; when the invoice comes, its receipts are looked at again (dd1).
      - **The day said last wins** (`Page.dayAt`): an older line is taken up again only when no later word on the day was said (dd2).
      - **One file, one month** (`countOnce`, after every filing and every lost file): of a file's lines the one dated last (`Rec.turn`) speaks for it, the others
        rest beside that one and never beside another paper. A lost file that was dated into the month is fetched again in the same look (`fetchMoved`) (cc2).
      - **Never all aside.** Lines that point at each other in a ring: one counts, an invoice before its receipt (`restsOn`, the page has the same rule) (cc3).
      - **Table and letter** are `main/invoice-sheet.ts`, pure: every sum and open point of the page, `askedIn` too (cc1). The random test reads both.
         `both` never applies to the paper's own other line: one file counts in one month. Dated back, it gets a new line and the old ones rest.
      It runs when one was filed or read and only where one is unread or the person said something; everything else is `place`, once.
      `invoice-orders.test.ts` goes through every order of two and three papers, `invoice-random.test.ts` (with the page's real functions, `__fixtures__/invoices/page.ts`)
      through made-up mailboxes of a year and more
      with looks and answers in any order (SEED, MAILBOXES for others). Change these rules only with both; a case they lack goes in there first.
      A receipt they called money spent stays the line; its invoice rests, says "Its receipt is in …" and is in its month's zip (`forZip`).
      Known: a stamp or a picture page in a PDF that has text is not seen, so two that differ only there are one.
      The fence of the question is new each time.
      Known: only papers from the mail are read again. One the person saved, or one fetched from a site, keeps asking after the model is back; its two
      buttons settle it.
      Known, and no reason for more wordings: ordinary lines that ask ("You will get 10 EUR back on your next order", goods "worth 300 EUR" sent back),
      and money back the rules miss when the model wrongly says "company" ("300,- EUR", whole sums in PLN, SEK or AUD, "We are sending the funds back").
    - Only then does a name nobody knows count as money spent, with `Facts.remark` 'name' (a quiet line, "I checked it" ends it). 'reminder' is a letter
      that asks again (`REMINDS`, `DUNS`): said on the line and in the table, and its invoice goes before it like before a receipt.
    - A paper that may be money back never pushes its invoice aside, nor the other way (`samePaper`: 'twin').
    - Papers to try a change on: `shared/invoice-papers.fixture.ts`. Write new ones BEFORE changing the rule. Known: a company called "Storno …" is asked about.
  - **A labelled day is certain** only when it is clearly its own: the label stands alone or among labels with their values (`LABELS_BEFORE`,
    `LABELS_AFTER`), the title is a plain one, no other invoice number is named, and no other printed day in another month could be its own
    (`couldBeOwn`: all but those a word right before calls another day; the line above only when it is a label, `LABEL_ABOVE`). Where the day is of the
    month the mail came in, the month is right whatever the label is of, so an unclear label alone is not asked about there.
    In doubt the paper is filed in the month it came, and `Facts.maybe` names it in the other month too (`OpenMail.papers`); the answer on its line settles both.
  - **A day the person corrects into another month** moves the paper there at that month's next look (`fetchMoved`, from the old month's folder);
    its old line says where it is and counts no more.
  - Measured on #830's papers: 2 questions in an ordinary month of 24 mails; of 900 readings of ordinary papers 30 get a new question about the day (3%), 39 have a date that can be read two ways, none ask about the sum.
  - A hint about a like paper goes when that paper is left out (`Doubt.by`, `near` on the page).
  - Known and left: "It is the same", then "Leave out" on the counted one: the expense counts nowhere. Both are the person's presses, the page says so.
  - **The month of a paper** is proven only by its own invoice date (`Facts.dated`). Any other day (due, ordered, paid) has the doubt "Check the day"
    when filed. Mailed in another month, before or after, such a paper is never filed, but named (`OpenMail.after`: not for the accountant, never
    Missing). "Rechnung … vom" is its own date only as a whole line, with no other day but due ones and no Storno, Gutschrift or abzgl. Unless it is here already (`monthOf`).
  - `endsOf` (mails): open until filed; until a line stands for that very mail (`Rec.mail`, set by `standFor`; a left-out line keeps only the
    mail it had); or
    until the person settles it ("I have it" / "Not an invoice"). Named on the page, in the table and the draft; while one is, the month never says "Nothing is open."
  - No mail ends without a word on the page: word lists (`FRESH`, `PAST`) only choose between "open" and a quiet line.
  - Quiet lines (`months.quiet`): of another month by its own invoice date (`Facts.dated`; a due or order day is no proof), speaks of one that is
    here (`isHere`), an advert, a mail of the next month that names none while the company has one here.
- **The issuer** (`nameDoubt`, `addressDoubt` in `shared/invoices.ts`, asked by `place` for mail, site, saved and returned files): the name on the paper,
  and the address it was mailed from (`Rec.via`) against the sites known by that name. `remember` never replaces a known site, and
  `strangeSite` keeps the app from opening one that only a mail gave under a known name. A paper from an address that is not known for its name gets a line of its own (`Rec.strange`), so the company stays missing.
  "This address is theirs" (`learnTheirs`, `Sender.theirs`) settles one site for one name for good; never for gmail or a billing service. A forwarded paper goes under its issuer (`passesOn`). Only the person removes a
  doubt: `said`, `outFor` tie `mine`/`seen`/`out` to that one paper. Doubts say what they are about (`openDoubts`).
- **The headline is a count and a sum, never a promise** (`tallyWords`, the page, the draft, the agent's answer): "10 invoices found, €60.00", then what is
  missing or to check. Never "All … are here": nobody can know that. With nothing open one quiet line says "Nothing is open."; a stopped look says
  that it stopped, and the bar says "You stopped it." (`start.over`), not "Done". What the person is told to press is cut from the accountant's draft. A mail's id starts with the month of the look (`2026-12:`): the same mail can be open in two months.
- **Which mails:** only those whose subject or sender speaks of an invoice (`mayBill`; `NAMED` is the one word list, for papers too). The page says so.
- **Saved files:** every one not taken is listed by name (`takeIn`), also links, folders and pictures we cannot read.
- **The lock:** `invoicesBeforeTool` (`main/invoices-guard.ts`) in the Claude and Antigravity hooks and in `scrubOutputs`
  (`main/mcp.ts`): no shell, no other web, no mail tools, no file outside the app's folder. Codex has no such hook, so the start refuses it.
- **State** in kv: `invoices.job|rows|mails|senders|accountant|sheet|folder:<app id>` (`main/invoices-job.ts`). What the person
  corrected (`mine`) or left out (`out`) lives in the page's data, is read back from it and is never written over.

**Limits.** Mac and Apple Mail only; Claude or Antigravity; the built-in browser only; a site that changes something on a plain
GET, or a file kept on another host (a CDN), cannot be told apart or fetched; WebRTC is not covered by `requestRefusal`; Stop cannot take back a draft Mail was already asked for (`noteDraft` puts it on its own month); a site's terms are only seen when the open page says them; no "on the 1st of each month"
(`shared/app-schedule.ts` has no monthly time); a page cannot open a file, so the first page is shown as a picture.

**Tests:** `shared/invoice*.test.ts`, `main/invoice-*.test.ts`, `e2e/invoices.spec.ts` (made-up mailbox `COVE_E2E_MAILBOX`,
`main/mail-made-up.ts`; a hostile local site; `INVOICES_SHOTS=<dir>`). Never tried there: real Mail, a real agent, real sites.
