import { expect, type Page } from '@playwright/test'

/**
 * Computed-style guard: a Conductor surface whose CSS did not apply (an unclosed @media in main.css
 * swallowed every rule after it in beta.78) shows Chromium's default grey buttons, a square
 * search box and unstyled rows. Run this on any screen that shows the agents list.
 */
export async function expectConductorStyled(
  page: Page,
  where: string,
  opts: { mini?: boolean } = {}
): Promise<void> {
  const r = await page.evaluate(() => {
    const cs = (sel: string): CSSStyleDeclaration | null => {
      const el = document.querySelector(sel)
      return el ? getComputedStyle(el) : null
    }
    const act = cs('.cr-act')
    const row = cs('.cr')
    const icon = cs('.cr .cr-icon')
    const search = cs('.cd-search')
    const pill = cs('.cd-pill')
    return {
      act: act && {
        bg: act.backgroundColor,
        border: act.borderTopWidth,
        height: act.height,
        radius: act.borderTopLeftRadius
      },
      row: row && {
        position: row.position,
        radius: row.borderTopLeftRadius,
        border: row.borderTopWidth,
        shadow: row.boxShadow
      },
      icon: icon && { display: icon.display, radius: icon.borderTopLeftRadius },
      search: search && { radius: search.borderTopLeftRadius, width: search.width },
      pill: pill && { display: pill.display, radius: pill.borderTopLeftRadius }
    }
  })
  const msg = (what: string): string => `${where}: ${what} has default (unstyled) look`
  // Chromium's default <button> is rgb(239, 239, 239) with a 2px outset border and square-ish corners.
  // The compact column has no action buttons; its cards, tiles and pills are still checked.
  if (!opts.mini) {
    expect(r.act, msg('.cr-act')).not.toBeNull()
    expect(r.act!.bg, msg('.cr-act background')).not.toBe('rgb(239, 239, 239)')
    expect(r.act!.border, msg('.cr-act border')).toBe('0px')
    expect(r.act!.height, msg('.cr-act height')).toBe('24px')
  }
  expect(r.row?.position, msg('.cr row')).toBe('relative')
  // Wide list: each agent is its own bordered, rounded card with a soft shadow.
  // The compact column (opts.mini) keeps the same card, smaller corners.
  expect(r.row?.radius, msg('.cr card radius')).toBe(opts.mini ? '11px' : '16px')
  expect(r.row?.border, msg('.cr card border')).toBe('1px')
  expect(r.row?.shadow, msg('.cr card shadow')).not.toBe('none')
  expect(r.icon?.display, msg('.cr-icon tile')).toMatch(/^(inline-)?flex$/)
  expect(r.icon?.radius, msg('.cr-icon tile')).toMatch(/^(6|9)px$/)
  if (!opts.mini) expect(r.search?.radius, msg('.cd-search')).toBe('8px')
  if (r.pill) {
    expect(r.pill.display, msg('.cd-pill')).toMatch(/^(inline-)?flex$/)
    expect(r.pill.radius, msg('.cd-pill')).not.toBe('0px')
  }
}
