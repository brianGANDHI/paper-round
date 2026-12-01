import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DriveLogPanel } from './DriveLogPanel'

/*
 * The drives kept with Record this round, listed on Setup's Route step. What it draws is read from its markup, with the list of drives it has
 * loaded handed to it by the test (its first state), since nothing is mounted to load them. The drives are made up.
 */
const kept = vi.hoisted(() => ({ drives: null as unknown, first: true }))
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    // The panel's first state is the list of drives: this one is the test's. Any after it are as React has them.
    useState: (init: unknown) => {
      if (kept.first && init === null) {
        kept.first = false
        return [kept.drives, () => undefined]
      }
      return actual.useState(init)
    },
  }
})

const panel = (drives: unknown): string => {
  kept.drives = drives
  kept.first = true
  return renderToStaticMarkup(createElement(DriveLogPanel))
}

describe('Recorded Drives in Setup', () => {
  it('takes no room with no drive kept', () => {
    expect(panel([])).toBe('')
  })

  it('lists the drives kept, with how many there are, and the way to delete them', () => {
    const out = panel([{ id: 'a', routeName: 'Made up', startedAt: Date.UTC(2026, 10, 30, 5, 0), fixes: 1234 }])
    expect(out).toContain('<div class="title">Recorded Drives</div>')
    expect(out).toContain('<div class="sub">1 kept on this phone. Save one as a file to replay it.</div>')
    expect(out).toContain('Delete Recorded Drives</button>')
  })
})
