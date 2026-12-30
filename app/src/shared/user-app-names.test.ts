import { describe, expect, it } from 'vitest'
import { reservedName } from './user-apps'

describe('names an app cannot have', () => {
  it.each(['Superagent', 'superagent', 'SUPER AGENT', 'S u p e r a g e n t', 'Super-Agent Check', 'Superagent’s app', 'Ѕuреrаgеnt', 'ѕυρеrаgеոt', 'Superаgent', 'Ｓｕｐｅｒａｇｅｎｔ', '𝐒𝐮𝐩𝐞𝐫𝐚𝐠𝐞𝐧𝐭', 'Süperagént', '5uper4gent', 'ꜱᴜᴘᴇʀᴀɢᴇɴᴛ',
    'Apple', 'Apple Support', 'Αpple', 'АррӏЕ', 'App1e', 'Claude', 'C l a u d e', 'CIaude', 'Сlаudе', 'Claude Code', 'Anthropic', 'macOS', 'System Settings', 'Codex'])('%s', (n) => expect(reservedName(n)).toBe(true))
  it.each(['Shoebox', 'Harbor', 'Invoices 2026', 'Pineapple', 'Applesauce recipes', 'Claudette', 'Travel agent', 'Super list', 'Дневник', 'Σημειώσεις', 'שלום', '家計簿', 'Einkäufe', 'Top 5', 'Settings', 'Agenda'])('%s is fine', (n) => expect(reservedName(n)).toBe(false))
})
