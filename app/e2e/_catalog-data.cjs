// Made-up entries for our own apps, as their pages keep them; days are relative to today. Nobody and no company in here is real.
const pad = (n) => String(n).padStart(2, '0')
const d = (n) => { const x = new Date(); x.setDate(x.getDate() + n); return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()) }
module.exports = {
  invoices: {"month": "2026-12", "invoices": [{"id": "i0", "month": "2026-12", "name": "Harbor Hosting", "state": "needs", "settled": false, "note": "Sign in on their site, then press Get it."}, {"id": "i1", "month": "2026-12", "name": "Northwind Cloud", "state": "found", "settled": true, "note": "", "date": "2026-12-02", "amount": 24, "cur": "EUR", "tax": 4.0, "number": "NW-2291", "file": "x.pdf", "doubts": [], "from": "mail"}, {"id": "i2", "month": "2026-12", "name": "Lantern Print", "state": "found", "settled": true, "note": "", "date": "2026-12-05", "amount": 318.5, "cur": "EUR", "tax": 53.08, "number": "8812", "file": "x.pdf", "doubts": [], "from": "mail"}, {"id": "i3", "month": "2026-12", "name": "Tidewater Phone", "state": "found", "settled": true, "note": "", "date": "2026-12-07", "amount": 19.99, "cur": "EUR", "tax": 3.33, "number": "T-55120", "file": "x.pdf", "doubts": [], "from": "mail"}, {"id": "i4", "month": "2026-12", "name": "Maple Office Supply", "state": "found", "settled": true, "note": "", "date": "2026-12-09", "amount": 132, "cur": "EUR", "tax": 22.0, "number": "MO-7741", "file": "x.pdf", "doubts": [], "from": "mail"}, {"id": "i5", "month": "2026-12", "name": "Quarry Coworking", "state": "found", "settled": true, "note": "", "date": "2026-12-12", "amount": 348, "cur": "EUR", "tax": 58.0, "number": "QC-311", "file": "x.pdf", "doubts": [], "from": "mail"}], "months": [{"id": "2026-12", "folder": "~/Documents/Invoices/2026-12", "at": 1798600000000, "phase": "done", "sheet": "Invoices 2026-12.csv", "zip": "Invoices 2026-12.zip"}]},
  meetings: {
    meetings: [
      { id: 'm1', title: 'Checkout redesign, weekly', date: d(0), sorted: true, recap: 'The checkout becomes one page. It stays with 5% of customers until errors are under 1%. Mira redraws the address step by Thursday, because most people missed the company field.', notes: 'With Mira, Jonas, Tom.\nAddress step tested with 6 people. 4 of them missed the company field.\nWe go with one page instead of three steps.\nMira redraws the address step by Thursday.\nJonas checks what Apple Pay costs us at 40k orders a month.\nTom asks if we still need the fax field for the Swiss customers. Nobody knows.\nBeta stays on 5% until the error rate is under 1%.' },
      { id: 'm2', title: 'Budget call with Nordlicht', date: d(-1), sorted: false, notes: 'Hanna wants the quote split in two parts.\nThey can sign part one this month.\nTravel is not included, tell her.' },
      { id: 'm3', title: 'Hiring: second backend role', date: d(-6), sorted: true, notes: 'Three people in the last round. Offer goes to Lea first.' }
    ],
    items: [
      { id: 'i1', meeting: 'm1', kind: 'decision', text: 'Checkout becomes one page, not three steps', quote: 'We go with one page instead of three steps' },
      { id: 'i2', meeting: 'm1', kind: 'todo', text: 'Redraw the address step', who: 'Mira', due: d(2), quote: 'Mira redraws the address step by Thursday', done: false },
      { id: 'i3', meeting: 'm1', kind: 'todo', text: 'Check what Apple Pay costs at 40k orders a month', who: 'Jonas', due: '', quote: 'Jonas checks what Apple Pay costs us at 40k orders a month', done: false },
      { id: 'i4', meeting: 'm1', kind: 'question', text: 'Do we still need the fax field for Switzerland?', quote: 'Tom asks if we still need the fax field for the Swiss customers' },
      { id: 'i5', meeting: 'm1', kind: 'decision', text: 'Beta stays on 5% until errors are under 1%', quote: 'Beta stays on 5% until the error rate is under 1%' },
      { id: 'i6', meeting: 'm3', kind: 'todo', text: 'Send Lea the offer', who: 'Tom', due: d(-1), quote: 'Offer goes to Lea first', done: false },
      { id: 'i7', meeting: 'm3', kind: 'todo', text: 'Tell the other two', who: 'Tom', due: d(5), done: false },
      { id: 'i8', meeting: 'm3', kind: 'todo', text: 'Book the room for the last round', who: 'Mira', due: d(-7), done: true }
    ]
  },
  'follow-ups': {
    people: [
      { id: 'p1', name: 'Hanna Lindqvist', company: 'Nordlicht Studio', about: 'Quote for the booking site sent. She wanted to ask her partner.', next: d(-2), state: 'open', log: [{ date: d(-9), text: 'Hi Hanna,\nhere is the quote we talked about, in two parts. Part one can start in January.\nTom' }], draft: 'Hi Hanna,\n\nlast week I sent you the quote for the booking site. Did you get to look at it with your partner?\n\nIf part one works for you, I would keep the second week of January free. Shall I?\n\nTom' },
      { id: 'p2', name: 'Emre Aksoy', company: 'Kontor 9', about: 'Liked the demo, asks about invoices in Turkish', next: d(0), state: 'open', log: [{ date: d(-5), text: 'Thanks for your time today.' }] },
      { id: 'p3', name: 'Dr. Petra Vogel', company: 'Praxis am Park', about: 'Contract is with her lawyer', next: d(0), state: 'open', log: [], draft: 'Dear Dr. Vogel,\n\nis there anything your lawyer needs from us?' },
      { id: 'p4', name: 'Luis Ferrer', company: 'Ferrer & Hijos', about: 'Decides after the fair', next: d(3), state: 'open', log: [] },
      { id: 'p5', name: 'Agnes Bakker', company: 'Gemeente Zuid', about: 'New budget from February', next: d(5), state: 'open', log: [] },
      { id: 'p6', name: 'Owen Price', company: 'Tidewater', about: 'Renewal in spring', next: d(34), state: 'open', log: [] },
      { id: 'p7', name: 'Mei Tanaka', company: 'Studio Mei', about: 'Signed', next: d(-20), state: 'won', log: [] },
      { id: 'p8', name: 'Carl Otto', company: 'Otto Druck', about: 'Went with someone else', next: d(-30), state: 'closed', log: [] }
    ]
  },
  'weekly-report': {
    jots: [
      { id: 'j1', text: 'One-page checkout is live for 5% of customers', kind: 'done', date: d(-((new Date().getDay() + 6) % 7)) },
      { id: 'j2', text: 'Checkout errors down from 3.1% to 1.4%', kind: 'done', date: d(0) },
      { id: 'j3', text: 'Second backend role: offer sent to Lea', kind: 'done', date: d(0) },
      { id: 'j4', text: 'Apple Pay contract sits with legal since the 18th', kind: 'stuck', date: d(0) },
      { id: 'j5', text: 'Nobody can say if the fax field may go', kind: 'stuck', date: d(0) },
      { id: 'j6', text: 'Checkout to 50% if errors stay under 1%', kind: 'next', date: d(0) },
      { id: 'j7', text: 'Quote for Nordlicht in two parts', kind: 'next', date: d(0) }
    ],
    places: [{ id: 'w1', name: 'checkout', where: '~/code/checkout' }, { id: 'w2', name: 'Offers', where: '~/Documents/Offers' }],
    reports: [
      { id: d(-((new Date().getDay() + 6) % 7)), headline: 'New checkout halves the errors', figures: ['1.4% | checkout errors, from 3.1%', '5% | of customers on the new page', '31 | changes in the checkout project'], lead: 'The one-page checkout went live for 5% of customers, and errors fell from 3.1% to 1.4%. It goes to half of all customers once they stay under 1%. Apple Pay has to wait: the contract has been with legal since the 18th.', done: ['One-page checkout live for 5% of customers', 'Checkout errors down from 3.1% to 1.4%', 'Offer for the second backend role sent to Lea'], stuck: ['Apple Pay: contract with legal since the 18th', 'Fax field for Switzerland: nobody knows if it may go'], next: ['Checkout to 50% if errors stay under 1%', 'Quote for Nordlicht, split in two parts'] }
    ]
  },
  research: {
    picked: 't1',
    topics: [
      { id: 't1', question: 'Should we ship from our own warehouse next year?', answer: 'Not yet. Below about 2,000 parcels a month a partner is cheaper [s-kern], and we send 1,300. Two shops of our size that moved early paid more per parcel in the first year [s-mill].\n\nWhat speaks for it is speed: with our own stock, orders placed before 3 pm leave the same day [s-interview]. Returns would also be back on sale four days sooner [s-returns].\n\nNot known: what our partner charges from March. Their new price list is not out.' },
      { id: 't2', question: 'Which countries first after Austria?', answer: '' }
    ],
    sources: [
      { id: 's-kern', topic: 't1', title: 'What a parcel really costs small shops', where: 'https://www.kern-logistik.example/parcel-costs', date: d(-120), take: 'Own warehouses pay off from about 2,000 parcels a month. Below that, rent and staff outweigh the partner’s fee.', side: 'against', quote: 'The line sits near two thousand parcels a month.' },
      { id: 's-mill', topic: 't1', title: 'Two shops, one year after moving in-house', where: 'https://millandmortar.example/journal/in-house', date: d(-300), take: 'Both paid 18 to 25% more per parcel in year one, mostly for idle staff in quiet months.', side: 'against' },
      { id: 's-interview', topic: 't1', title: 'Call with Jana, who runs a 900 m² warehouse', where: 'notes-jana.txt', date: d(-6), take: 'Same-day dispatch until 3 pm, which their partner never managed.', side: 'for', quote: 'We ship until three. Before, it was eleven.' },
      { id: 's-returns', topic: 't1', title: 'Returns report, third quarter', where: 'returns-q3.pdf', date: d(-60), take: 'Returned goods wait 5.2 days at the partner. In-house shops need about one.', side: 'for' },
      { id: 's-size', topic: 't1', title: 'Our parcels per month, this year', where: 'parcels.csv', date: d(-3), take: '1,300 on average, 2,150 in November.', side: 'background' }
    ]
  },
  bills: {
    cur: 'EUR',
    folders: [{ id: 'f1', name: 'Invoices', where: '~/Documents/Invoices' }],
    finds: [
      { id: 'n1', title: 'Hosting went up', text: 'It was €74.90 until October. Nothing in the invoice says why.', bill: 'b4', year: 180, cur: 'EUR' },
      { id: 'n2', title: 'Studio Kern is late', text: 'Invoice 2214 was due four days ago. It names a fee of €40 from the tenth day.', bill: 'b1' }
    ],
    bills: [
      { id: 'b1', name: 'Studio Kern', amount: 1850, cur: 'EUR', every: 'once', due: d(-4), note: 'Invoice 2214, photos', paid: [] },
      { id: 'b2', name: 'Office rent', amount: 1420, cur: 'EUR', every: 'month', due: d(-30).slice(0, 8) + '01', note: '', paid: [] },
      { id: 'b3', name: 'Figma', amount: 45, cur: 'EUR', every: 'month', due: d(-20), note: '3 seats', paid: [] },
      { id: 'b4', name: 'Hosting', amount: 89.9, cur: 'EUR', every: 'month', due: d(-12), note: '', paid: [] },
      { id: 'b5', name: 'Accountant', amount: 380, cur: 'EUR', every: 'quarter', due: d(12), note: '', paid: [] },
      { id: 'b6', name: 'Liability insurance', amount: 612, cur: 'EUR', every: 'year', due: d(40), note: '', paid: [] },
      { id: 'b7', name: 'Print shop Otto', amount: 264.18, cur: 'EUR', every: 'once', due: d(9), note: 'Invoice 88-301', paid: [] },
      { id: 'b8', name: 'Domain names', amount: 96, cur: 'EUR', every: 'year', due: d(52), note: '7 names', paid: [] },
      { id: 'b9', name: 'Team lunch', amount: 143.5, cur: 'EUR', every: 'once', due: d(-12), note: '', paid: [d(-12)] }
    ]
  },
  'release-notes': {
    project: 'p1',
    projects: [{ id: 'p1', name: 'checkout', folder: '~/code/checkout' }, { id: 'p2', name: 'pocket-api', folder: '~/code/pocket-api' }],
    releases: [
      { id: 'r1', project: 'p1', version: '2.4.0', date: '', intro: 'Paying is one page now, and it remembers people who have been here before.', new: ['Pay on one page instead of three steps', 'Returning customers see their address filled in'], better: ['The total updates while you type a voucher code', 'The page opens about twice as fast on a phone'], fixed: ['The company field no longer disappears after an error', 'Orders to Switzerland show the right tax'] },
      { id: 'r2', project: 'p1', version: '2.3.1', date: d(-16), intro: 'A small one.', fixed: ['Voucher codes with a space at the end work'] },
      { id: 'r3', project: 'p1', version: '2.3.0', date: d(-41), intro: 'Vouchers.', new: ['Voucher codes at checkout'], fixed: ['The back button keeps what you typed'] }
    ]
  },
  'page-watch': {
    pages: [
      { id: 'w1', name: 'Kestrel Bikes, prices', where: 'https://kestrelbikes.example/prices', what: 'Prices and plans' },
      { id: 'w2', name: 'City of Aldern, small shops', where: 'https://aldern.example/shops/rules', what: 'New rules for shop signs' },
      { id: 'w3', name: 'Payment service, terms', where: 'https://paylane.example/terms', what: 'Fees and notice periods' },
      { id: 'w4', name: 'Jobs at Northwind Studio', where: 'https://northwind.example/jobs', what: 'Design jobs' }
    ],
    looks: [
      ...['w1', 'w2', 'w3', 'w4'].flatMap((page, p) => Array.from({ length: 12 }, (_, i) => ({ id: `${page}-${i}`, page, date: d(i - 12), state: i === 0 ? 'first' : (i * 7 + p * 5) % 11 === 3 ? 'small' : p === 3 && i === 8 ? 'off' : 'same', title: 'Wording on the page', ok: true }))),
      { id: 'n1', page: 'w1', date: d(0), state: 'changed', title: 'The city bike is €200 cheaper', was: 'City bike €1,890\nDelivery €49', now: 'City bike €1,690\nDelivery free until 31 January' },
      { id: 'n2', page: 'w3', date: d(0), state: 'small', title: 'Card fees go up in March', was: '1.4% + €0.25 for each card payment', now: '1.6% + €0.25 for each card payment, from 1 March' },
      { id: 'n3', page: 'w2', date: d(0), state: 'same' }, { id: 'n4', page: 'w4', date: d(0), state: 'same' }
    ]
  },
  'morning-brief': {
    topics: [{ id: 't1', name: 'Cargo bikes' }, { id: 't2', name: 'Small shop rules' }, { id: 't3', name: 'Ferry prices' }],
    briefs: [
      { id: d(0), headline: 'Aldern pays for cargo bikes again', opening: 'The city has money for 400 more grants, and the form opens on Monday. Shops get a year longer for the new signs.', quiet: ['Ferry prices'] },
      { id: d(-1), headline: 'A quiet start', opening: 'One thing worth knowing.' }, { id: d(-2), headline: 'Two makers, one battery', opening: '' }
    ],
    stories: [
      { id: 's1', day: d(0), topic: 't1', title: 'Grants of up to €1,000 are back from Monday', take: 'Last year the money was gone in nine days. Businesses can apply for up to three bikes, and need the offer from the shop when they do.', source: 'Aldern Courier', where: 'https://aldern-courier.example/cargo-grants', big: true },
      { id: 's2', day: d(0), topic: 't1', title: 'A recall for two child seats', take: 'The belt can come loose. The maker sends a new one for free.', source: 'Wheel Weekly', where: 'https://wheelweekly.example/recall-seats' },
      { id: 's3', day: d(0), topic: 't2', title: 'New shop signs: a year longer', take: 'The deadline moves to the end of next year. Lit signs still need a permit.', source: 'City of Aldern', where: 'https://aldern.example/news/signs' },
      { id: 's4', day: d(0), topic: 't2', title: 'Receipts on paper only when asked', take: 'From July a shop may send them by mail instead.', source: 'Shopkeeper', where: 'https://shopkeeper.example/receipts' },
      { id: 's5', day: d(-1), topic: 't3', title: 'Winter timetable is out', take: 'Two crossings a day.', where: 'https://blueferry.example/winter' }
    ]
  },
  'site-check': {
    sites: [{ id: 'h1', name: 'kestrelbikes.example', where: 'https://kestrelbikes.example' }],
    checks: [{ id: 'c1', site: 'h1', date: d(0), says: 'Nobody can book a test ride: the form answers with an error. Two smaller things can wait.' }],
    pages: ['Home', 'Bikes', 'City bike', 'Cargo bike', 'Folding bike', 'Prices', 'Test ride', 'Repairs', 'Opening hours', 'About us', 'Team', 'Jobs', 'News', 'Winter tips', 'Contact', 'Imprint', 'Privacy', 'Delivery'].map((name, i) => ({ id: 'p' + i, site: 'h1', name, state: i === 6 ? 'broken' : i === 10 || i === 13 ? 'poor' : i === 17 ? 'unread' : 'ok', says: i === 6 ? 'the form answers with error 500' : i === 10 ? 'two pictures are missing' : i === 13 ? 'a link leads nowhere' : '' })),
    finds: [
      { id: 'f1', site: 'h1', state: 'broken', title: 'The test ride page shows an error', what: 'Where the form should be, a visitor reads “Internal Server Error”.', fix: 'The page answers with status 500 since yesterday. Look at what was changed on the booking form then.', where: 'kestrelbikes.example/test-ride', found: d(-1), gone: '' },
      { id: 'f2', site: 'h1', state: 'poor', title: 'Two team pictures are missing', what: 'Empty frames for Ola and Marek.', fix: 'The files ola.jpg and marek.jpg are not on the server.', where: 'kestrelbikes.example/team', found: d(-3), gone: '' },
      { id: 'f3', site: 'h1', state: 'poor', title: 'A link in Winter tips leads nowhere', what: '“Our tyre guide” opens “Page not found”.', fix: 'The guide moved to /guides/tyres.', where: 'kestrelbikes.example/news/winter-tips', found: d(0), gone: '' },
      { id: 'f4', site: 'h1', state: 'broken', title: 'Opening hours did not load on phones', found: d(-9), gone: d(-6) }
    ]
  },
  'bug-triage': {
    places: [{ id: 'q1', name: 'support-inbox.csv', where: '~/Downloads/support-inbox.csv' }, { id: 'q2', name: 'Issues of pocket-app', where: 'https://code.example/pocket-app/issues' }],
    bugs: [
      { id: 'b1', title: 'The app forgets the basket when a call comes in', why: 'People lose a full basket and most do not start again. Every report is from version 4.2 on a phone.', weight: 'now', guess: 'The basket is saved when the screen closes, not when it goes to the background: BasketStore, changed in 4.2.' },
      { id: 'b2', title: 'Paying with a saved card fails the first time', why: 'The second try works.', weight: 'now' },
      { id: 'b3', title: 'Search does not find words with accents', why: '', weight: 'soon' },
      { id: 'b4', title: 'Dark mode: grey text on grey', why: '', weight: 'later' }
    ],
    reports: [
      ...['Got a call, came back, basket empty. Again.', 'I had eleven things in there and all gone after a phone call', 'Why does it forget everything when I switch apps?', 'Basket is empty after I answered the phone', 'Lost my order twice today', 'After the update my basket disappears'].map((quote, i) => ({ id: 'r' + i, bug: 'b1', quote, who: ['Ines', 'Tom W.', 'Farah', 'Jo', 'Pavel', 'Mei'][i], where: i % 2 ? 'Issue ' + (212 + i) : 'Support', date: d(-i) })),
      ...['b2', 'b2', 'b2', 'b2', 'b3', 'b3', 'b3', 'b4'].map((bug, i) => ({ id: 'x' + i, bug, quote: 'It does not work', date: d(-i) }))
    ]
  },
  paperwork: {
    folders: [{ id: 'o1', name: 'Letters', where: '~/Documents/Letters' }, { id: 'o2', name: 'Contracts', where: '~/Documents/Contracts' }],
    papers: [
      { id: 'a1', name: 'Phone contract', kind: 'Contract', from: 'Telmo', date: d(-700), gist: 'Runs two years, then renews for one more.', fact: '€39 a month', file: '~/Documents/Contracts/telmo.pdf', act: d(9), todo: 'Cancel it, or it runs another year' },
      { id: 'a2', name: 'Letter about the heating', kind: 'Letter', from: 'Harbour Homes', date: d(-12), gist: 'They read the meters and need somebody at home.', fact: '', file: '~/Documents/Letters/heating.pdf', act: d(3), todo: 'Say when somebody is at home' },
      { id: 'a3', name: 'Tax notice', kind: 'Tax', from: 'Tax office Aldern', date: d(-20), gist: 'Extra payment for last year. Objections within a month.', fact: '€412.60', file: '~/Documents/Letters/tax-notice.pdf', act: d(18), todo: 'Pay it, or object in writing' },
      { id: 'a4', name: 'Home insurance', kind: 'Insurance', from: 'Aster', date: d(-200), gist: 'Water damage is covered, bikes outside are not.', fact: 'Covers €45,000', file: '~/Documents/Contracts/aster.pdf', act: d(95), todo: 'Compare it before it renews' },
      { id: 'a5', name: 'Rental agreement', kind: 'Contract', from: 'Harbour Homes', date: d(-1100), gist: 'Three months’ notice, pets allowed.', fact: '€980 a month', file: '~/Documents/Contracts/rent.pdf' },
      { id: 'a6', name: 'Warranty, washing machine', kind: 'Warranty', from: 'Lund', date: d(-300), gist: 'Keep the receipt with it.', fact: 'Until ' + d(430).slice(0, 4), file: '~/Documents/Letters/lund.pdf' }
    ]
  }
}
