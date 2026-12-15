import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Both the project row's menu and the Conductor card / header menu must offer
// "Move to Workspace" through the ONE shared item (no second move path).
const src = readFileSync(join(__dirname, 'index.ts'), 'utf8')

describe('Move to Workspace in the Conductor menu', () => {
  it('defines the move item once', () => {
    // (the chat menu has its own item for a chat, through moveChatToSpace)
    expect(src.match(/const moveToWorkspaceItem = /g)).toHaveLength(1)
    expect(src.match(/assignSpace\(wsId, sp\.id\)/g)).toHaveLength(1)
  })
  it('the Conductor card menu and the project row menu both use it', () => {
    const card = src.slice(src.indexOf("'conductor:card-menu'"), src.indexOf("'workspace:menu'"))
    expect(card).toContain('moveToWorkspaceItem(wsId)')
    const row = src.slice(src.indexOf("'workspace:menu'"), src.indexOf("'workspace:menu'") + 4000)
    expect(row).toContain('moveToWorkspaceItem(ws.id)')
  })
})
