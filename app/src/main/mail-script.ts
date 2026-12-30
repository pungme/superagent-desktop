/** Fixed JXA program. User input is JSON data in argv, never executable source. */
export const MAIL_SCRIPT = String.raw`
function run(argv) {
  var req = JSON.parse(argv[0]);
  var mail = Application('com.apple.mail');
  function clip(s, n) { return String(s || '').slice(0, n); }
  function account(id) {
    var a = mail.accounts.byId(id);
    if (!a.exists()) throw new Error('Account no longer exists. Run mail_accounts again.');
    return a;
  }
  function box(id, path) {
    var b = account(id);
    for (var i = 0; i < path.length; i++) b = b.mailboxes.byName(path[i]);
    if (!b.exists()) throw new Error('Mailbox no longer exists. Run mail_accounts again.');
    return b;
  }
  function locator(m) {
    var b = m.mailbox(), path = [], aid = b.account().id();
    for (var i = 0; i < 20 && b; i++) {
      path.unshift(b.name());
      try { b = b.container(); if (!b || !b.exists()) break; } catch (_) { break; }
    }
    // Mail's synthetic account container is not part of the mailbox path.
    // Verify the message too: a real folder can have the account's name.
    var id = m.id();
    function containsMessage(p) {
      try { return box(aid, p).messages.byId(id).exists(); } catch (_) { return false; }
    }
    if (!containsMessage(path)) {
      if (path.length > 1 && path[0] === account(aid).name()) path.shift();
      if (!containsMessage(path)) throw new Error('Message moved or removed. Search again.');
    }
    return { accountId: aid, mailboxPath: path, messageId: id };
  }

  function summary(m) {
    return { locator: locator(m), subject: clip(m.subject(), 1000), sender: clip(m.sender(), 1000),
      date: m.dateReceived().toISOString(), unread: !m.readStatus() };
  }
  if (req.op === 'connect') return JSON.stringify({ accountCount: mail.accounts.length });
  if (req.op === 'accounts') {
    var result = [], remaining = 500, truncated = false;
    function paths(parent, prefix, out) {
      if (prefix.length >= 20) { truncated = true; return; }
      var boxes = parent.mailboxes;
      for (var i = 0; i < boxes.length; i++) {
        if (--remaining < 0) { truncated = true; return; }
        var b = boxes[i], p = prefix.concat([b.name()]);
        out.push(p); paths(b, p, out);
      }
    }
    // Gmail lists "Sent Mail" directly under the account, yet finds it only under
    // "[Gmail]". Name each top-level mailbox by its real container chain, as
    // mail_search resolves it (the same walk locator() makes for a found message).
    function realPath(aid, accName, b) {
      var chain = [];
      try {
        var c = b;
        for (var k = 0; k < 20 && c; k++) {
          chain.unshift(c.name());
          try { c = c.container(); if (!c || !c.exists()) break; } catch (_) { break; }
        }
      } catch (_) { return [b.name()]; }
      if (chain.length > 1 && chain[0] === accName) chain.shift();
      try { if (box(aid, chain).exists()) return chain; } catch (_) {}
      return [b.name()];
    }
    for (var i = 0; i < Math.min(mail.accounts.length, 50); i++) {
      var a = mail.accounts[i], p = [];
      var aid = a.id(), accName = a.name();
      var top = a.mailboxes;
      for (var j = 0; j < top.length; j++) {
        if (--remaining < 0) { truncated = true; break; }
        var tb = top[j], tp = realPath(aid, accName, tb);
        p.push(tp); paths(tb, tp, p);
      }
      result.push({ id: a.id(), name: clip(a.name(), 1000), emails: a.emailAddresses(), mailboxPaths: p });
    }
    return JSON.stringify({ accounts: result, truncated: truncated || mail.accounts.length > 50 });
  }
  if (req.op === 'search') {
    var b = req.accountId ? box(req.accountId, req.mailboxPath) : mail.inbox;
    var conditions = [];
    if (req.query) conditions.push({ _or: [{ subject: { _contains: req.query } }, { sender: { _contains: req.query } }] });
    if (req.unreadOnly) conditions.push({ readStatus: false });
    var messages = conditions.length ? b.messages.whose(conditions.length === 1 ? conditions[0] : { _and: conditions }) : b.messages;
    var total = messages.length, end = Math.min(total, req.offset + req.limit), found = [];
    // Resolve filtered results by ID before reading fields: otherwise Mail
    // repeats the full whose query for every property in the summary.
    for (var i = req.offset; i < end; i++) found.push(summary(b.messages.byId(messages[i].id())));
    return JSON.stringify({ messages: found, nextOffset: end < total ? end : null,
      scope: req.accountId ? req.mailboxPath : 'All inboxes', order: 'Mail mailbox order' });
  }
  if (req.op === 'read') {
    var m = box(req.accountId, req.mailboxPath).messages.byId(req.messageId);
    if (!m.exists()) throw new Error('Message moved or removed. Search again.');
    var result = summary(m), body = String(m.content());
    result.body = body.slice(0, req.maxChars);
    result.truncated = body.length > req.maxChars;
    return JSON.stringify(result);
  }
  // For "Get my invoices" (main/invoice-mail.ts), never offered to an agent. Subjects and senders between
  // two days, from every mailbox but sent, drafts, junk and trash, inboxes first, until its time is up.
  if (req.op === 'between') {
    var until = Date.now() + req.budgetMs, all = [], cut = false, left = 400;
    var skip = /^(sent|drafts?|junk|spam|trash|bin|outbox|deleted|notes|gesendet|entw|papierkorb|gel.scht|werbung|envoy|brouillons|corbeille|ind.sirables|enviad|borrador|papelera|inviat|bozz|cestino|verzonden|concept|prullenbak|ongewenst|elk.ld|piszkozat|kuka|lev.lszem)/i;
    var inboxes = [], others = [];
    function collect(aid, parent, prefix) {
      if (prefix.length >= 8) { if (parent.mailboxes.length) cut = true; return; }
      var bs = parent.mailboxes;
      for (var i = 0; i < bs.length; i++) {
        if (--left < 0) { cut = true; return; }
        var n = bs[i].name(), p = prefix.concat([n]);
        if (skip.test(n)) continue;
        (/^(inbox|posteingang|bo.te de r.ception|bandeja de entrada|postvak in|be.rkez)/i.test(n) ? inboxes : others).push({ aid: aid, path: p, box: bs[i] });
        collect(aid, bs[i], p);
      }
    }
    if (mail.accounts.length > 50) cut = true;
    for (var a = 0; a < Math.min(mail.accounts.length, 50); a++) {
      if (!mail.accounts[a].enabled()) continue;
      collect(mail.accounts[a].id(), mail.accounts[a], []);
    }
    var boxes = inboxes.concat(others);
    for (var k = 0; k < boxes.length; k++) {
      if (Date.now() > until) { cut = true; break; }
      try {
        var sel = boxes[k].box.messages.whose({ _and: [{ dateReceived: { _greaterThan: new Date(req.from) } }, { dateReceived: { _lessThan: new Date(req.to) } }] });
        var ids = sel.id();
        if (!ids.length) continue;
        var subs = sel.subject(), froms = sel.sender(), days = sel.dateReceived(), rfc = sel.messageId();
        // Mail arrived between two of these questions: the lists no longer belong together.
        if ([subs, froms, days, rfc].some(function (l) { return l.length !== ids.length; })) { cut = true; continue; }
        if (all.length + ids.length > 6000) cut = true;
        for (var j = 0; j < ids.length && all.length < 6000; j++)
          all.push({ accountId: boxes[k].aid, mailboxPath: boxes[k].path, messageId: ids[j], subject: clip(subs[j], 300), sender: clip(froms[j], 300), date: days[j].toISOString(), rfc: clip(rfc[j], 300) });
      } catch (_) { cut = true; }
    }
    return JSON.stringify({ messages: all, cut: cut });
  }
  // One mail as it came, with what is attached. Reads only: Mail saves nothing and marks nothing.
  if (req.op === 'source') {
    var sm = box(req.accountId, req.mailboxPath).messages.byId(req.messageId);
    if (!sm.exists()) throw new Error('Message moved or removed. Search again.');
    if (sm.messageSize() > 45e6) return JSON.stringify({ source: '', tooBig: true, files: 0 });
    return JSON.stringify({ source: String(sm.source() || ''), files: sm.mailAttachments.length });
  }
  if (req.op === 'findDrafts') {
    // Read back from the global Drafts mailbox (every account's): the proof for mail_draft.
    var d = mail.draftsMailbox.messages.whose({ subject: req.subject });
    var n = Math.min(d.length, 30), drafts = [];
    for (var i = 0; i < n; i++) {
      var dm = d[i];
      var mb = dm.mailbox(), acc = mb.account(), recips = [];
      var rs = dm.toRecipients();
      for (var j = 0; j < rs.length; j++) recips.push(String(rs[j].address()).toLowerCase());
      drafts.push({ id: dm.id(), subject: clip(dm.subject(), 1000), sender: clip(dm.sender(), 1000), to: recips,
        mailbox: clip(mb.name(), 200), account: clip(acc.name(), 200), accountEmails: acc.emailAddresses(),
        content: clip(dm.content(), 20000) });
    }
    var sig = null;
    if (req.signature) {
      var sg = mail.signatures.byName(req.signature);
      sig = sg.exists() ? clip(sg.content(), 5000) : null;
    }
    return JSON.stringify({ drafts: drafts, signature: sig });
  }
  throw new Error('Unknown Mail operation.');
}
`

/**
 * Fixed AppleScript that writes a message, for drafts and sends. AppleScript
 * rather than JXA because only AppleScript's Mail dictionary attaches a file
 * and sets an HTML body: the JXA forms fail with "Can't get object". Input
 * arrives as argv strings, never as source: op, subject, plain body, HTML
 * body, newline-separated to, cc, bcc and attachment paths, and the from address. A signature is not applied here: Mail adds one only when a compose window loads, so mail.ts appends the signature's text to the body. The HTML is
 * set before the attachments, which setting it would otherwise replace.
 * A draft is created invisible and saved: no compose window ever opens.
 */
export const COMPOSE_SCRIPT = String.raw`
on splitLines(t)
	if t is "" then return {}
	set AppleScript's text item delimiters to linefeed
	set out to text items of t
	set AppleScript's text item delimiters to ""
	return out
end splitLines
on run argv
	set op to item 1 of argv
	set subj to item 2 of argv
	set plainBody to item 3 of argv
	set htmlBody to item 4 of argv
	set toList to my splitLines(item 5 of argv)
	set ccList to my splitLines(item 6 of argv)
	set bccList to my splitLines(item 7 of argv)
	set filePaths to my splitLines(item 8 of argv)
	set fromAddr to item 9 of argv
	tell application "Mail"
		-- Checked before any message exists, so a bad request leaves nothing behind.
		if fromAddr is not "" then
			set found to false
			set valid to ""
			repeat with acc in accounts
				set eaList to email addresses of acc
				repeat with i from 1 to (count of eaList)
					set ea to (item i of eaList) as text
					set valid to valid & ea & ", "
					if ea is fromAddr then set found to true
				end repeat
			end repeat
			if not found then error "No Mail account has the address " & fromAddr & ". Valid From addresses: " & valid number 9001
		end if
		set windowsBefore to id of every window
		-- Never visible: a visible message opens a compose window on the person's screen.
		set m to make new outgoing message with properties {subject:subj, content:plainBody, visible:false}
		if fromAddr is not "" then set sender of m to fromAddr
		repeat with a in toList
			make new to recipient at end of to recipients of m with properties {address:(a as text)}
		end repeat
		repeat with a in ccList
			make new cc recipient at end of cc recipients of m with properties {address:(a as text)}
		end repeat
		repeat with a in bccList
			make new bcc recipient at end of bcc recipients of m with properties {address:(a as text)}
		end repeat
		if htmlBody is not "" then set html content of m to htmlBody
		repeat with f in filePaths
			tell content of m to make new attachment with properties {file name:((POSIX file (f as text)) as alias)} at after last paragraph
		end repeat
		-- Attachments are added asynchronously.
		if (count of filePaths) > 0 then delay 2
		if op is "send" then
			if not (send m) then error "Mail did not send the message." number 9003
		else
			save m
		end if
		-- Close only a compose window this call opened (found by id), never another.
		set strays to 0
		set windowsAfter to id of every window
		repeat with wid in windowsAfter
			if windowsBefore does not contain (wid as integer) then
				try
					close (first window whose id is (wid as integer)) saving no
					set strays to strays + 1
				end try
			end if
		end repeat
		if op is "send" then return "{\"sent\":true,\"attachments\":" & (count of filePaths) & ",\"strayWindowsClosed\":" & strays & "}"
		return "{\"saved\":true,\"sent\":false,\"attachments\":" & (count of filePaths) & ",\"strayWindowsClosed\":" & strays & "}"
	end tell
end run
`
