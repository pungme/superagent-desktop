/** One app of the person's own, and one somebody sent. */
const PAGE = `<!doctype html><title>Notes</title><p id=a></p><script>
const d = superagent.data, show = () => a.textContent = d.keys().map((k) => k + '=' + String(d.get(k)).slice(0, 60)).join()
window.set = (k, v) => { d.set(k, v); show() }
window.count = (d.get('opened') || 0); show()
</script>`
export const ID = 'notesnotes12'
export const THEIRS = 'theirstheirs'
export const HOST_ROWS = [
  { id: ID, name: 'Notes', origin: 'made', page: PAGE, data: { 'd:a': '"1"', 'd:b': '"1"' } },
  { id: THEIRS, name: 'Theirs', origin: 'received', page: '<p>theirs', data: { 'd:secret': '"x"' } }
]
