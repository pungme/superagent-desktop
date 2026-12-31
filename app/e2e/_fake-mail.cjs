/**
 * A made-up Apple Mail for tests: stands in for osascript (COVE_E2E_MAIL) and runs Superagent's own
 * JXA programs against objects shaped like Mail's, over a mailbox in a JSON file (FAKE_MAILBOX).
 * The person's Mail is never touched.
 *   { accounts: [{id, name, emails}], inbox: [{id, sender, subject, at, body, headers?, replyTo?, answered?, account?}],
 *     sent: [{id, to: [{name, address}], subject, at, body}], drafts: [], fail?: 'permission' | 'busy', slow?: ms }
 */
const fs = require('node:fs')
const vm = require('node:vm')

/** Mail's idea of a list: a filter first, then whole columns or single messages by their number. */
function messages(list, wrap) {
  const all = list.map(wrap)
  const ref = (items) => {
    const r = { length: items.length, byId: (id) => items.find((m) => m.id() === id) ?? { exists: () => false }, whose: (f) => ref(items.filter((m) => fits(m, f))) }
    items.forEach((m, i) => (r[i] = m))
    for (const k of ['id', 'sender', 'subject', 'dateReceived', 'dateSent', 'wasRepliedTo']) r[k] = () => items.map((m) => m[k]())
    return r
  }
  return ref(all)
}
const fits = (m, f) => Object.entries(f).every(([k, v]) => (v && v._greaterThan ? m[k]() > v._greaterThan : m[k]() === v))

function mailApp(box) {
  const accounts = box.accounts.map((a) => ({ id: () => a.id, name: () => a.name, emailAddresses: () => a.emails }))
  const accountOf = (id) => accounts.find((a) => a.id() === id) ?? accounts[0]
  const recipients = (to) => to.map((p) => ({ name: () => p.name || null, address: () => p.address }))
  const incoming = (m) => ({
    id: () => m.id, exists: () => true, sender: () => m.sender, subject: () => m.subject, dateReceived: () => new Date(m.at), wasRepliedTo: () => !!m.answered,
    replyTo: () => m.replyTo ?? m.sender, allHeaders: () => m.headers ?? '', content: () => m.body, mailbox: () => ({ account: () => accountOf(m.account) }),
    toRecipients: () => recipients([{ address: accountOf(m.account).emailAddresses()[0] }])
  })
  const outgoing = (m) => ({
    id: () => m.id, exists: () => true, sender: () => m.sender ?? accounts[0].emailAddresses()[0], subject: () => m.subject, dateSent: () => new Date(m.at ?? Date.now()),
    toRecipients: () => recipients(m.to), content: () => m.body, mailbox: () => ({ name: () => 'Drafts', account: () => accounts.find((a) => a.emailAddresses().some((e) => (m.sender ?? '').includes(e))) ?? accounts[0] })
  })
  return {
    accounts: Object.assign([...accounts], { byId: accountOf }),
    inbox: { messages: messages(box.inbox, incoming) },
    sentMailbox: { messages: messages(box.sent, outgoing) },
    draftsMailbox: { messages: messages(box.drafts, outgoing) },
    signatures: { byName: () => ({ exists: () => false }) }
  }
}
const runScript = (source, request, box) => vm.runInNewContext(`${source}\nrun(argv)`, { Application: () => mailApp(box), argv: [JSON.stringify(request)] })

function main() {
  const file = process.env.FAKE_MAILBOX
  const box = JSON.parse(fs.readFileSync(file, 'utf8'))
  const args = process.argv.slice(2)
  const log = (what) => fs.appendFileSync(`${file}.log`, `${JSON.stringify(what)}\n`)
  const fail = (text) => (process.stderr.write(text), process.exit(1))
  if (box.fail === 'permission') fail('execution error: Not authorized to send Apple events to Mail. (-1743)')
  if (args[0] === '-l') {
    const request = JSON.parse(args[4])
    log({ op: request.op })
    if (box.fail === 'busy' && request.op !== 'connect') fail('execution error: Mail got an error: Application isn’t running. (-600)')
    const out = runScript(args[3], request, box)
    return setTimeout(() => process.stdout.write(out), box.slow ?? 0)
  }
  const [, , op, subject, body, , to, , , , from] = args
  const m = { id: 90_000 + box.drafts.length + box.sent.length, sender: from, subject, body, at: Date.now(), to: to.split('\n').map((address) => ({ name: '', address })) }
  ;(op === 'send' ? box.sent : box.drafts).push(m)
  fs.writeFileSync(file, JSON.stringify(box))
  log({ op, to, from, subject, body })
  process.stdout.write(op === 'send' ? '{"sent":true,"attachments":0,"strayWindowsClosed":0}' : '{"saved":true,"sent":false,"attachments":0,"strayWindowsClosed":0}')
}
module.exports = { main, runScript }
