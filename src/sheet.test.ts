/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SheetSize } from './setupView'
import { StartPicker } from './StartPicker'
import { Sheet } from './ui'

/*
 * The sheet over the map (Setup's panel, and the one for choosing where to start a round): its three heights, what a swipe or a tap does, and
 * what its stylesheet does with them. Its markup is read as rendered; what a finger does is played by calling the sheet as a plain function, with
 * React's refs kept by the test from one call to the next (as in loadCard.test.ts), and calling the handlers on what it returns.
 */
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0 }))
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useRef: <T>(init: T) => {
      const i = hooks.at++
      if (!(i in hooks.slots)) hooks.slots[i] = { current: init }
      return hooks.slots[i]
    },
  }
})
vi.mock('./MapView', () => ({ MapView: () => null }))

type El = { type?: unknown; props: Record<string, unknown> & { children?: unknown; className?: string } }

function find(node: unknown, test: (n: El) => boolean, found: El[] = []): El[] {
  if (Array.isArray(node)) {
    for (const kid of node) find(kid, test, found)
    return found
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return found
  const el = node as El
  if (test(el)) found.push(el)
  find(el.props.children, test, found)
  return found
}

const call = (el: El, handler: string, ...args: unknown[]) => (el.props[handler] as (...given: unknown[]) => unknown)(...args)

/** A sheet played call after call, as a finger would use it: `now` is its size, which each change it asks for takes. */
function sheet(start: SheetSize, extra: { sizes?: readonly SheetSize[]; dragHeader?: boolean } = {}) {
  hooks.slots = []
  const asked: SheetSize[] = []
  let size = start
  const draw = () => {
    hooks.at = 0
    return Sheet({
      size,
      onSizeChange: (next) => {
        asked.push(next)
        size = next
      },
      header: createElement('button', { className: 'step' }, 'Stops'),
      children: createElement('input', { className: 'typed' }),
      ...extra,
    }) as unknown as El
  }
  const part = (className: string) => find(draw(), (n) => n.props.className === className)[0]
  const press = (el: El, y: number) => call(el, 'onPointerDown', { clientY: y, pointerId: 1, currentTarget: { setPointerCapture: () => undefined } })
  const lift = (el: El, y: number) => call(el, 'onPointerUp', { clientY: y })
  return {
    asked,
    now: () => size,
    draw,
    grabber: () => part('sheet-grab'),
    head: () => find(draw(), (n) => typeof n.props.className === 'string' && n.props.className.startsWith('sheet-head'))[0],
    /** A finger down on the grabber at `from` and up at `to`, in pixels down the screen. */
    swipeGrabber: (from: number, to: number) => {
      const g = part('sheet-grab')
      press(g, from)
      lift(g, to)
    },
    swipeHead: (from: number, to: number) => {
      const h = find(draw(), (n) => n.props.className === 'sheet-head drag')[0]
      press(h, from)
      lift(h, to)
    },
  }
}

const html = (element: ReactNode): string => {
  hooks.slots = []
  hooks.at = 0
  return renderToStaticMarkup(element)
}

const markup = (size: SheetSize, compact = false) =>
  html(createElement(() => Sheet({ size, onSizeChange: () => undefined, compact, dragHeader: true, header: 'Steps', children: createElement('input', { className: 'typed' }) })))

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the grabber', () => {
  it('goes one size up on a swipe up and one down on a swipe down', () => {
    const s = sheet('half')
    s.swipeGrabber(500, 440)
    expect(s.now()).toBe('full')
    s.swipeGrabber(200, 300)
    expect(s.now()).toBe('half')
    s.swipeGrabber(500, 560)
    expect(s.now()).toBe('peek')
    s.swipeGrabber(700, 600)
    expect(s.now()).toBe('half')
  })

  it('takes a tap, or a move of 24 px or less, from peek to half, half to peek and full to half', () => {
    const s = sheet('peek')
    s.swipeGrabber(700, 700)
    expect(s.now()).toBe('half')
    s.swipeGrabber(500, 520)
    expect(s.now()).toBe('peek')
    const tall = sheet('full')
    tall.swipeGrabber(100, 80)
    expect(tall.now()).toBe('half')
  })

  it('works from the keyboard, where a click has no pointer, and leaves a pointer click to the pointer', () => {
    const s = sheet('half')
    call(s.grabber(), 'onClick', { detail: 1 })
    expect(s.asked).toEqual([])
    call(s.grabber(), 'onClick', { detail: 0 })
    expect(s.now()).toBe('peek')
    call(s.grabber(), 'onClick', { detail: 0 })
    expect(s.now()).toBe('half')
  })

  it('says what a tap does', () => {
    const at = (size: SheetSize) => sheet(size).grabber().props
    expect(at('peek')).toMatchObject({ 'aria-label': 'Show more', 'aria-expanded': false })
    expect(at('half')).toMatchObject({ 'aria-label': 'Show less', 'aria-expanded': true })
    expect(at('full')).toMatchObject({ 'aria-label': 'Show less', 'aria-expanded': true })
  })
})

describe('the head', () => {
  it('moves the sheet on a swipe, as the grabber does', () => {
    const s = sheet('half', { dragHeader: true })
    s.swipeHead(500, 400)
    expect(s.now()).toBe('full')
    s.swipeHead(300, 400)
    expect(s.now()).toBe('half')
    s.swipeHead(500, 600)
    expect(s.now()).toBe('peek')
  })

  it('leaves a tap, or a move of 24 px or less, to the button under it', () => {
    const s = sheet('half', { dragHeader: true })
    s.swipeHead(500, 500)
    s.swipeHead(500, 524)
    s.swipeHead(500, 476)
    expect(s.asked).toEqual([])
    const click = { preventDefault: vi.fn(), stopPropagation: vi.fn() }
    call(s.head(), 'onClickCapture', click)
    expect(click.preventDefault).not.toHaveBeenCalled()
    expect(click.stopPropagation).not.toHaveBeenCalled()
  })

  it('keeps the click that comes of a swipe from pressing the button it ended on, and only that one', () => {
    const s = sheet('half', { dragHeader: true })
    s.swipeHead(500, 420)
    const click = { preventDefault: vi.fn(), stopPropagation: vi.fn() }
    call(s.head(), 'onClickCapture', click)
    expect(click.stopPropagation).toHaveBeenCalledOnce()
    expect(click.preventDefault).toHaveBeenCalledOnce()
    const next = { preventDefault: vi.fn(), stopPropagation: vi.fn() }
    call(s.head(), 'onClickCapture', next)
    expect(next.stopPropagation).not.toHaveBeenCalled()
  })

  it('forgets a swipe that brought no click (as on a phone) at the next touch, so the tap after it works', () => {
    const s = sheet('half', { dragHeader: true })
    s.swipeHead(500, 420)
    s.swipeHead(300, 300)
    const click = { preventDefault: vi.fn(), stopPropagation: vi.fn() }
    call(s.head(), 'onClickCapture', click)
    expect(click.stopPropagation).not.toHaveBeenCalled()
  })

  it('is not swiped where the sheet does not ask for it', () => {
    const head = sheet('half').head()
    expect(head.props.className).toBe('sheet-head')
    expect(head.props.onPointerUp).toBeUndefined()
  })
})

describe("the sheet's markup", () => {
  it('names each height by class, and keeps the body at peek so what was typed in it stays', () => {
    expect(markup('peek')).toMatch(/^<section class="sheet peek"><button class="sheet-grab" aria-label="Show more" aria-expanded="false">/)
    expect(markup('half')).toMatch(/^<section class="sheet"><button class="sheet-grab" aria-label="Show less" aria-expanded="true">/)
    expect(markup('full')).toMatch(/^<section class="sheet expanded">/)
    expect(markup('half', true)).toMatch(/^<section class="sheet compact">/)
    for (const size of ['peek', 'half', 'full'] as const) {
      expect(markup(size)).toContain('<div class="sheet-head drag">Steps</div><div class="sheet-body"><input class="typed"/></div>')
    }
  })
})

/** The rules of the stylesheet for a selector, inside or outside a media query, as written. */
const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rules = (selector: string): string[] =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(',').some((s) => s.trim() === selector)).map((m) => m[2].replace(/\s+/g, ' ').trim())

describe("the sheet's stylesheet", () => {
  it('hides the body at peek without taking it away', () => {
    expect(rules('.sheet.peek .sheet-body')).toEqual(['display: none;'])
  })

  it('takes no room for the bottom of the phone, which the tab bar under it already keeps clear of', () => {
    const [body] = rules('.sheet-body')
    expect(body).toContain('padding: 2px 16px 18px;')
    expect(body).not.toContain('safe-bottom')
  })

  it('lets a pinch that lands on the sheet or the tab bar zoom nothing, and a swipe on a head that moves the sheet not scroll', () => {
    expect(rules('.sheet')[0]).toContain('touch-action: pan-x pan-y;')
    expect(rules('.tabbar')[0]).toContain('touch-action: pan-x pan-y;')
    expect(rules('.sheet-head.drag')).toEqual(['touch-action: none;'])
    expect(rules('.sheet-grab')[0]).toContain('touch-action: none;')
  })

  it('keeps a tool sheet as tall as the others on a wide screen, where it is a column at the side', () => {
    const wide = css.slice(css.indexOf('@media (min-width: 700px)'))
    expect(wide).toMatch(/\.sheet\.compact \{\s*max-height: 62%;/)
    expect(wide).toMatch(/\.sheet\.compact\.expanded \{\s*max-height: calc\(100% - 32px\);/)
  })

  it("puts the map's own credit in the top left corner, 10 px in", () => {
    expect(rules('.leaflet-top.leaflet-left')).toEqual(['top: calc(var(--safe-top) + 4px); left: 4px;'])
    expect(rules('.leaflet-control-attribution')[0]).toContain('margin: 6px !important;')
  })

  it('puts the zoom buttons just above the sheet, and never up among the buttons at the top', () => {
    expect(rules('.setup-zoom')[0]).toContain('bottom: calc(min(var(--sheet-h, 0px), 100% - var(--safe-top) - 232px) + 12px);')
  })

  it('puts them beside the buttons at the top on a small phone on its side, too short for them under those buttons', () => {
    const side = css.slice(css.indexOf('@media (orientation: landscape) and (max-height: 600px) and (max-width: 699px)'))
    expect(side).toMatch(/^[^}]*\.setup-zoom \{\s*right: 66px;\s*bottom: calc\(min\(var\(--sheet-h, 0px\), 100% - var\(--safe-top\) - 128px\) \+ 12px\);/)
    expect(rules('.setup-zoom')).toHaveLength(2)
  })

  it("stops Setup's sheet at full height short of the map's credit, on a phone and on a wide screen", () => {
    const full = rules('.setup-screen .sheet.expanded')
    expect(full).toEqual(['max-height: min(90%, calc(100% - var(--safe-top) - 36px));', 'max-height: calc(100% - var(--safe-top) - 52px);'])
    expect(rules('.setup-screen .sheet.compact.expanded')).toEqual(full)
    // The wide one is the last word on a wide screen, after the sheet's own.
    const wide = css.slice(css.indexOf('@media (min-width: 700px)'))
    expect(wide.indexOf('.setup-screen .sheet.expanded')).toBeGreaterThan(wide.indexOf('.sheet.compact.expanded'))
  })
})

describe('choosing where to start a round', () => {
  const picker = () =>
    html(
      createElement(StartPicker, {
        route: { points: [], sideChanges: [], stops: [] },
        sections: [],
        occs: [],
        handled: new Set<string>(),
        effect: () => ({ newly: 0, back: 0 }),
        slack: 0,
        position: null,
        mode: 'start',
        onPick: () => undefined,
        onClose: () => undefined,
      }),
    )

  it('opens its sheet at the usual height, and tall on a short screen, as it always has', () => {
    vi.stubGlobal('window', { innerHeight: 800 })
    expect(picker()).toContain('<section class="sheet"><button class="sheet-grab" aria-label="Show more" aria-expanded="false">')
    vi.stubGlobal('window', { innerHeight: 500 })
    expect(picker()).toContain('<section class="sheet expanded"><button class="sheet-grab" aria-label="Show less" aria-expanded="true">')
  })

  it('never goes down to its head, which has the button that picks the spot, and its head is not swiped', () => {
    const s = sheet('half', { sizes: ['half', 'full'] })
    s.swipeGrabber(500, 600)
    expect(s.now()).toBe('half')
    s.swipeGrabber(500, 500)
    expect(s.now()).toBe('full')
    s.swipeGrabber(500, 500)
    expect(s.now()).toBe('half')
    expect(s.grabber().props).toMatchObject({ 'aria-label': 'Show more', 'aria-expanded': false })
    vi.stubGlobal('window', { innerHeight: 800 })
    expect(picker()).toContain('<div class="sheet-head"><div class="picker-head">')
  })
})
