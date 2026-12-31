import { expect, type Page } from '@playwright/test'

/** Answer the permission that waits, the way a person does: "Decide" on the agent's card, then the one card
 *  above the Conductor's message box. A card that just came takes no answer (lib/press-pause.ts). */
export async function decide(page: Page, answer: 'approve' | 'deny'): Promise<void> {
  const card = page.getByTestId('conductor-escalations')
  if (!(await card.getByTestId(`approval-strip-${answer}`).count()))
    await page.getByTestId('conductor-decide').first().click()
  await expect(card.getByTestId(`approval-strip-${answer}`)).toBeVisible({ timeout: 10_000 })
  await page.waitForTimeout(800)
  await card.getByTestId(`approval-strip-${answer}`).click()
}
