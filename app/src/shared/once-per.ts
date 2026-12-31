/**
 * `fn(x)` worked out once per object. Transcript items, messages and rows are never changed in
 * place (a change makes a new object), so what is worked out from one stays true for as long as it
 * is there. A long chat is thousands of them and the list is read again at every streamed word.
 */
export function oncePer<K extends object, V>(fn: (x: K) => V): (x: K) => V {
  const kept = new WeakMap<K, { v: V }>()
  return (x) => {
    let hit = kept.get(x)
    if (!hit) kept.set(x, (hit = { v: fn(x) }))
    return hit.v
  }
}
