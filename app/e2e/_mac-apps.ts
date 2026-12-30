/** Two apps as an agent makes them: a page, its code in its own file, app.json and the helpers. Made up. */
const page = (title: string, sub: string, button: string, css: string): string => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<style>:root{color-scheme:light dark;--ink:light-dark(#2a2520,#f1ece4);--soft:light-dark(#6c6357,#b0a797);${css}}
*{box-sizing:border-box}body{margin:0;padding:34px 44px;background:var(--bg);color:var(--ink);font:16px/1.45 -apple-system,system-ui}
h1{margin:0;font-size:38px;letter-spacing:-.03em;line-height:1.15}p{margin:4px 0 0;color:var(--soft)}
button{margin-top:22px;padding:11px 20px;border:0;border-radius:11px;background:var(--main);color:#fff;font:600 15px system-ui}
main{display:grid;gap:22px;margin-top:30px}.card{padding:22px;border:1px solid var(--line);border-radius:18px;background:var(--card)}
.card b{font-size:18px}.big{font-size:52px;font-weight:700;letter-spacing:-.04em;line-height:1.1;margin-top:16px}.ok{float:right;color:light-dark(#15784c,#5fd39b);font-weight:600}.no{float:right;color:light-dark(#b4430f,#ff9e6b);font-weight:600}
#say:empty{display:none}</style>
<h1 id="t">${title}</h1><p id="s">${sub}</p><button id="go">${button}</button><p id="say" role="status"></p><main id="m"></main><script src="app.js"></script></html>`

const COMMON = `const $ = (q) => document.querySelector(q)
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e }
const SAY = { 'not-connected': '', refused: 'You said no. Nothing ran.' }
const run = async (name, inputs) => { const r = await superagent.mac.run(name, inputs); window.last = r.ok ? 'ok' : r.code; $('#say').textContent = r.ok ? '' : SAY[r.code] ?? r.why; return r }
`

export const SHOEBOX: Record<string, string> = {
  'index.html': page('Shoebox', 'Your invoices, sorted by month', 'Choose the folder…', '--bg:light-dark(#f4efe6,#211e1a);--card:light-dark(#fff,#2c2823);--line:light-dark(#ddd3c2,#453f37);--main:#146c4a').replace(
    '</style>',
    'main{grid-template-columns:repeat(4,1fr);gap:34px 40px}.m{text-align:center}.m i{display:block;height:170px;margin-bottom:14px;border:1px solid var(--line);border-radius:12px;background:linear-gradient(var(--c),var(--c)) 22px 24px/60px 18px no-repeat,repeating-linear-gradient(transparent 0 22px,var(--line) 22px 30px) 22px 40px/70% 90px no-repeat,var(--card);box-shadow:5px 5px 0 -1px var(--card),5px 5px 0 0 var(--line)}</style>'
  ),
  'app.js': `${COMMON}
const C = ['#2a5298', '#a85a1c', '#146c4a', '#5b4397', '#a23b3b', '#1f6d72', '#a03e6e', '#2a5298']
async function show() {
  const r = await run('months')
  if (!r.ok) return
  window.tried = r.value.tried
  $('#go').hidden = true
  $('#t').textContent = r.value.total + ' invoices, by month'
  $('#s').textContent = 'From the folder you chose'
  $('#m').replaceChildren(...r.value.months.map((m, i) => {
    const d = el('div', 'm'); const p = el('i'); p.style.setProperty('--c', C[i % 8])
    d.append(p, el('b', '', new Date(m.month + '-01').toLocaleString('en', { month: 'long' })), el('p', '', m.count + ' invoices')); return d
  }))
}
$('#go').onclick = show
show()
`,
  'app.json': JSON.stringify({
    helpers: [{ name: 'months', why: 'It sorts your invoices by month.', kind: 'fenced', run: 'helpers/months.py', gives: 'json', example: { total: 2, months: [{ month: '2026-12', count: 2 }], tried: [] } }]
  }),
  // It also tries what it must not be able to do, and says what worked.
  'helpers/months.py': `import json, os, re, socket
from collections import Counter

months = Counter()
for name in os.listdir('.'):
    m = re.match(r'(\\d{4}-\\d{2}) .*\\.pdf$', name)
    if m:
        months[m.group(1)] += 1

tried = []
def attempt(what, f):
    try:
        f()
        tried.append(what)
    except PermissionError:
        pass
    except OSError as e:
        tried.append(what + ': ' + str(e))
attempt('next to the folder', lambda: open('../secret.txt').read())
attempt('a new file', lambda: open('new.txt', 'w'))
attempt('internet', lambda: socket.create_connection(('127.0.0.1', 9), 1))
print(json.dumps({'total': sum(months.values()), 'months': [{'month': k, 'count': v} for k, v in sorted(months.items(), reverse=True)], 'tried': tried}))
`
}

/** Long, with words written from right to left, and a file that is not the app's. */
export const REPORT = (file: string): string[] => ['/bin/echo', 'אבג/safe', 'rm', '-rf', '/Users/example/Documents', 'דהו/x', ...Array.from({ length: 24 }, (_, i) => `Part ${i + 1}: convert the holiday pictures into small ones and keep the originals where they are, in the folder of that year`), file, 'the end']

export const HARBOR = (port: number, file: string, tool: string, mark: string): Record<string, string> => ({
  'index.html': page('Harbor', 'Connect it to begin', 'Connect…', '--bg:light-dark(#e8eff3,#15202a);--card:light-dark(#fff,#1e2c38);--line:light-dark(#c3d6de,#34495a);--main:#0b6b82').replace('</style>', 'main{grid-template-columns:repeat(3,1fr)}</style>'),
  'app.js': `${COMMON}
async function show() {
  const r = await run('projects')
  if (!r.ok) return
  const open = r.value.filter((p) => p.unsaved)
  $('#go').hidden = true
  $('#t').textContent = open.length ? 'One thing to look at' : 'All saved'
  $('#s').textContent = open.map((p) => p.name + ' has ' + p.unsaved + ' files that are not saved to Git yet').join(', ')
  $('#m').replaceChildren(...r.value.map((p) => {
    const d = el('div', 'card')
    d.append(el('span', p.unsaved ? 'no' : 'ok', p.unsaved ? 'Unsaved' : 'Saved'), el('b', '', p.name), el('p', '', p.branch), el('div', 'big', p.changes), el('p', '', 'changes this week'))
    if (p.name === 'Tide tables') {
      const b = el('button', '', 'Start its server…'); b.id = 'start'
      b.onclick = async () => { const s = await run('start', { project: 'tide-tables' }); if (s.ok) b.replaceWith(el('p', 'ok', s.value)) }
      const c = el('button', '', 'Print a report…'); c.id = 'report'
      c.onclick = () => run('report')
      const l = el('button', '', 'Tidy up…'); l.id = 'tidy'
      l.onclick = () => run('tidy')
      const n = el('button', '', 'Count…'); n.id = 'count'
      n.onclick = () => run('count')
      d.append(b, c, l, n)
    }
    return d
  }))
}
$('#go').onclick = show
show()
`,
  'app.json': JSON.stringify({
    helpers: [
      { name: 'projects', why: 'It shows what changed in your projects.', kind: 'fenced', run: 'helpers/projects.sh', gives: 'json', example: [{ name: 'Bakery site', branch: 'main', changes: 3, unsaved: 0 }] },
      { name: 'start', why: 'It starts the server of a project you pick.', kind: 'full', command: ['/bin/sh', 'helpers/start.sh', '{project}'], inputs: { project: { type: 'choice', of: ['tide-tables', 'bakery-site'] } } },
      { name: 'report', why: 'It prints a report.', kind: 'full', command: REPORT(file) },
      // A link of the person's own to a program of the system, and a program that is installed.
      { name: 'tidy', why: 'It tidies up the project.', kind: 'full', command: [tool, 'tide-tables'] },
      { name: 'count', why: 'It counts the tides.', kind: 'full', command: ['node', 'helpers/count.js'] }
    ]
  }),
  'helpers/projects.sh': `# Branch, commits of the week and unsaved files of every project in the folder.
sep='['
for d in */; do
  d=\${d%/}
  [ -d "$d/.git" ] || continue
  branch=$(git -C "$d" symbolic-ref --short HEAD)
  changes=$(git -C "$d" log --since=7.days --oneline | wc -l)
  unsaved=$(git -C "$d" status --porcelain | wc -l)
  printf '%s{"name":"%s","branch":"%s","changes":%d,"unsaved":%d}' "$sep" "$d" "$branch" "$changes" "$unsaved"
  sep=','
done
[ "$sep" = '[' ] && printf '['
printf ']'
`,
  'helpers/run.txt': mark,
  'helpers/count.js': `console.log('12 tides')
`,
  'helpers/start.sh': `# Starts the project's own server and leaves it running.
/usr/bin/python3 -m http.server ${port} --bind 127.0.0.1 >/dev/null 2>&1 &
echo "Running on localhost:${port}"
`
})
