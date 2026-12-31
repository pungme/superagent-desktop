/**
 * Every way of typing a login that the address bar holds back, with the login it offers to sign in with (the
 * second and third review, W1, X1, X4). `at` is the site. Null: the site or the name cannot be told, so nothing is
 * offered. Used by omnibox.test.ts and, in the running app, by e2e/address-passwords.spec.ts.
 */
export const HELD_FORMS: [typed: (password: string, at: string) => string, login: ((password: string) => string) | null][] = [
  [(p, at) => `joe:12345/${p}@${at}`, (p) => `joe:12345/${p}`],
  [(p, at) => `joe:80/${p}@${at}`, (p) => `joe:80/${p}`],
  [(p, at) => `10:30/${p}@${at}`, (p) => `10:30/${p}`],
  [(p, at) => `CORP/joe:${p}@${at}`, (p) => `CORP/joe:${p}`],
  [(p, at) => `joe:my ${p}@${at}`, (p) => `joe:my ${p}`],
  [(p, at) => `joe: ${p}@${at}`, (p) => `joe:${p}`],
  [(p, at) => `joe :${p}@${at}`, (p) => `joe:${p}`],
  [(p, at) => `joe:${p} @${at}`, (p) => `joe:${p}`],
  [(p, at) => `joe:${p}@ ${at}`, (p) => `joe:${p}`],
  [(p, at) => `//joe:${p}@${at}`, (p) => `joe:${p}`],
  [(p, at) => `http//joe:${p}@${at}`, (p) => `joe:${p}`],
  [(p, at) => `http ://joe:${p}@${at}`, (p) => `joe:${p}`],
  [(p, at) => `://joe:${p}@${at}`, (p) => `joe:${p}`],
  [(p, at) => `//joe:a#b?${p}@${at}`, (p) => `joe:a#b?${p}`],
  [(p, at) => `joe.smith:12345/${p}@${at}`, (p) => `joe.smith:12345/${p}`],
  [(p, at) => `joe.smith:12/x ${p}@${at}`, (p) => `joe.smith:12/x ${p}`],
  [(p, at) => `joe.smith:my ${p}@${at}`, (p) => `joe.smith:my ${p}`],
  [(p) => `joe:${p}@`, null],
  [(p) => `CORP/joe:${p}@`, null],
  [(p) => `joe.smith:1/${p}@`, null],
  [(p, at) => `see joe:${p}@${at} for it`, null],
  [(p, at) => `joe doe:${p}@${at}`, null],
  [(p, at) => `<http://joe:${p}@${at}>`, null],
  [(p, at) => `url: http://joe:${p}@${at}`, null],
  [(p, at) => `joe:${p}@a.test joe2:${p}@${at}`, null]
]
