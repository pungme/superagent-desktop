/**
 * What Inbox asks Apple Mail, only reading. Fixed JXA like main/mail-script.ts: the request is JSON in
 * argv, never source. Whole columns are asked for at once (`ref.sender()`): one question to Mail for
 * a thousand mails, where one per mail and field would take minutes.
 */
export const INBOX_SCRIPT = String.raw`
function run(argv) {
  var req = JSON.parse(argv[0]);
  var mail = Application('com.apple.mail');
  function clip(s, n) { return String(s || '').slice(0, n); }
  function ends(s, n) { s = String(s || ''); return s.length <= n ? s : s.slice(0, n * 2 / 3) + '\n' + s.slice(-n / 3); }
  function get(f, or) { try { var v = f(); return v === undefined || v === null ? or : v; } catch (_) { return or; } }
  // Mail can come in between two columns: then they do not fit together, and are asked for again.
  function columns(ref, names) {
    for (var tries = 0; tries < 3; tries++) {
      var c = names.map(function (n) { return ref[n](); });
      if (c.every(function (x) { return x.length === c[0].length; })) return c;
    }
    throw new Error('Mail is busy with new messages. Try again in a moment.');
  }
  function newest(n, date) {
    var at = [];
    for (var i = 0; i < n; i++) at.push(i);
    return at.sort(function (a, b) { return date[b] - date[a]; });
  }
  if (req.op === 'inbox.addresses') {
    var all = [];
    for (var i = 0; i < Math.min(mail.accounts.length, 50); i++) all = all.concat(get(function () { return mail.accounts[i].emailAddresses(); }, []));
    return JSON.stringify({ addresses: all.map(String) });
  }
  if (req.op === 'inbox.list') {
    var c = columns(mail.inbox.messages.whose({ dateReceived: { _greaterThan: new Date(req.since) } }), ['id', 'sender', 'subject', 'dateReceived', 'wasRepliedTo']);
    var order = newest(c[0].length, c[3]).slice(0, req.max);
    return JSON.stringify({ total: c[0].length, mails: order.map(function (i) {
      return { id: c[0][i], sender: clip(c[1][i], 500), subject: clip(c[2][i], 500), at: c[3][i].getTime(), answered: !!c[4][i] };
    }) });
  }
  if (req.op === 'inbox.heard') {
    var h = columns(mail.inbox.messages.whose({ dateReceived: { _greaterThan: new Date(req.since) } }), ['sender', 'dateReceived']);
    var last = {};
    for (var i = 0; i < h[0].length; i++) { var s = clip(h[0][i], 500), t = h[1][i].getTime(); if (!(last[s] >= t)) last[s] = t; }
    return JSON.stringify({ heard: Object.keys(last).map(function (s) { return { sender: s, at: last[s] }; }) });
  }
  if (req.op === 'inbox.mails') {
    return JSON.stringify({ mails: req.ids.map(function (id) {
      var m = mail.inbox.messages.byId(id);
      if (!get(function () { return m.exists(); }, false)) return { id: id, gone: true };
      // What is left out is said, in the text and beside it.
      var body = String(get(function () { return m.content(); }, '') || ''), n = 30000;
      return {
        id: id,
        replyTo: clip(get(function () { return m.replyTo(); }, ''), 1000),
        headers: clip(get(function () { return m.allHeaders(); }, ''), 30000),
        me: get(function () { return m.mailbox().account().emailAddresses().map(String); }, []),
        to: get(function () { return m.toRecipients().slice(0, 30).map(function (r) { return String(r.address()); }); }, []),
        body: body.length <= n ? body : body.slice(0, n * 2 / 3) + '\n[… ' + (body.length - n) + ' characters left out …]\n' + body.slice(-n / 3),
        cut: body.length > n || undefined
      };
    }) });
  }
  if (req.op === 'inbox.sent') {
    var ref = mail.sentMailbox.messages.whose({ dateSent: { _greaterThan: new Date(req.since) } });
    var d = columns(ref, ['id', 'subject', 'dateSent']);
    return JSON.stringify({ sent: newest(d[0].length, d[2]).slice(0, req.max).map(function (i) {
      var m = mail.sentMailbox.messages.byId(d[0][i]);
      return {
        id: d[0][i], subject: clip(d[1][i], 500), at: d[2][i].getTime(),
        to: get(function () { return m.toRecipients().slice(0, 5).map(function (r) { return { name: clip(get(function () { return r.name(); }, ''), 200), address: String(r.address()) }; }); }, []),
        me: clip(get(function () { return m.sender(); }, ''), 500),
        body: ends(get(function () { return m.content(); }, ''), 6000)
      };
    }) });
  }
  throw new Error('Unknown Mail operation.');
}
`
