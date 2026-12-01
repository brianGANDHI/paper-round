import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MapView, type ViewCmd } from './MapView'
import { passViews } from './passes'
import { RouteTab } from './RouteTab'
import { SectionsTab } from './SectionsTab'
import { Setup } from './Setup'
import { clearMiddle, SHEET_SETTLE_MS, sheetCoverGuess, type SheetSize } from './setupView'
import { SidesTab } from './SidesTab'
import { StopsTab } from './StopsTab'
import { ToolBar } from './ToolBar'
import type { Pt, Route, Stop } from './types'
import { Banner, Segmented, Sheet } from './ui'

/*
 * Setup's map and the panel over it, as the screen wires them: the panel's height, its head (the steps, or the bar of the tool in use), the
 * buttons on the map and what moves the map. Nothing is mounted (the tests have no page): React's hooks are played by the test, as in
 * loadCard.test.ts, Setup is called as a plain function that keeps its state from one call to the next, and what it draws is read from the
 * elements it returns, its controls used by calling their handlers. Effects are not run, so the panel is never measured and covers what was
 * guessed for the screen. The map, the steps' own panels and the phone are stood in for. The route is made up.
 */
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0 }))
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  const slot = <T>(make: () => T): T => {
    const i = hooks.at++
    if (!(i in hooks.slots)) hooks.slots[i] = make()
    return hooks.slots[i] as T
  }
  const memo = <T>(make: () => T, deps: unknown[]): T => {
    const cell = slot(() => ({ deps: undefined as unknown[] | undefined, value: undefined as T }))
    if (!cell.deps || cell.deps.length !== deps.length || deps.some((d, i) => !Object.is(d, cell.deps?.[i]))) {
      cell.deps = deps
      cell.value = make()
    }
    return cell.value
  }
  return {
    ...actual,
    useState: <T>(init: T | (() => T)) => {
      const cell = slot(() => ({ value: typeof init === 'function' ? (init as () => T)() : init }))
      return [cell.value, (next: T | ((was: T) => T)) => (cell.value = typeof next === 'function' ? (next as (was: T) => T)(cell.value) : next)]
    },
    useRef: <T>(init: T) => slot(() => ({ current: init })),
    useMemo: memo,
    useCallback: <T>(fn: T, deps: unknown[]) => memo(() => fn, deps),
    useEffect: () => undefined,
    useLayoutEffect: () => undefined,
  }
})

const phone = vi.hoisted(() => ({ fix: null as { lat: number; lng: number; accuracy: number } | null, finding: null as Pt | null, choice: null as string | null }))
vi.mock('./MapView', () => ({ MapView: () => null }))
vi.mock('./RouteTab', () => ({ RouteTab: () => null }))
vi.mock('./SidesTab', () => ({ SidesTab: () => null }))
vi.mock('./StopsTab', () => ({ StopsTab: () => null }))
vi.mock('./SectionsTab', () => ({ SectionsTab: () => null }))
vi.mock('./device', () => ({ useGps: () => ({ fix: phone.fix, error: null }) }))
vi.mock('./confirm', () => ({ useDialogs: () => ({ confirm: async () => true, choose: async () => phone.choice, prompt: async () => null, dialog: null }) }))
vi.mock('./useRoadFollow', () => ({
  useRoadFollow: () => ({
    finding: phone.finding,
    tap: () => undefined,
    undo: () => false,
    remember: () => undefined,
    uturn: false,
    canUturn: false,
    setUturn: () => undefined,
    canUturnHere: false,
    uturnHere: () => undefined,
  }),
}))

type El = { type?: unknown; props: Record<string, unknown> & { children?: unknown } }

/** Every element under `node` that passes `test`, through its children and, for the panel, its head. */
function find(node: unknown, test: (n: El) => boolean, found: El[] = []): El[] {
  if (Array.isArray(node)) {
    for (const kid of node) find(kid, test, found)
    return found
  }
  if (!node || typeof node !== 'object' || !('props' in node)) return found
  const el = node as El
  if (test(el)) found.push(el)
  find(el.props.header, test, found)
  find(el.props.children, test, found)
  return found
}

const one = (tree: unknown, test: (n: El) => boolean, what: string): El => {
  const [el] = find(tree, test)
  if (!el) throw new Error(`No ${what}`)
  return el
}

/** All the words under an element, run together. */
const words = (node: unknown): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(words).join('')
  return node && typeof node === 'object' && 'props' in node ? words((node as El).props.children) : ''
}

const ofType = (tree: unknown, type: unknown, what: string) => one(tree, (n) => n.type === type, what)
const labelled = (tree: unknown, label: string) => one(tree, (n) => n.props['aria-label'] === label, label)
const call = (el: El, handler: string, ...args: unknown[]) => (el.props[handler] as (...given: unknown[]) => unknown)(...args)

// A made-up road running north for 1.2 km: 600 m on the port side, then 600 m on starboard.
const north = (m: number): Pt => ({ lat: -30 + m / 111_320, lng: 150 })
const ROUTE: Route = {
  points: Array.from({ length: 13 }, (_, k) => north(100 * k)),
  sideChanges: [
    { idx: 0, side: 'left' },
    { idx: 6, side: 'right' },
  ],
  stops: [],
}
const EMPTY: Route = { points: [], sideChanges: [], stops: [] }

/** Setup on a phone of 390 by 760, played call after call: `draw` is what it shows now. */
function setup(route: Route = ROUTE, extra: Partial<Parameters<typeof Setup>[0]> = {}) {
  hooks.slots = []
  const props: Parameters<typeof Setup>[0] = {
    route,
    onChange: () => undefined,
    sections: [],
    onSections: () => undefined,
    streets: [],
    onStreets: () => undefined,
    onBundleOrder: () => undefined,
    ...extra,
  }
  const draw = (): ReactNode => {
    hooks.at = 0
    return Setup(props)
  }
  const s = {
    draw,
    sheet: () => ofType(draw(), Sheet, 'sheet'),
    size: () => s.sheet().props.size as SheetSize,
    map: () => ofType(draw(), MapView, 'map'),
    view: () => s.map().props.view as ViewCmd | undefined,
    /** The panel goes to this size, as a swipe or a tap on its grabber would take it. */
    resize: (size: SheetSize) => call(s.sheet(), 'onSizeChange', size),
    press: (label: string) => call(labelled(draw(), label), 'onClick'),
    head: () => s.sheet().props.header,
  }
  return s
}

beforeEach(() => {
  vi.stubGlobal('window', globalThis)
  // A note is brought into view on the next frame (see `showNoteAtTop`), which the tests have none of: it is not, unless a test stands in for the page.
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('innerWidth', 390)
  vi.stubGlobal('innerHeight', 760)
  phone.fix = null
  phone.finding = null
  phone.choice = null
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("Setup's panel", () => {
  it('opens at half, with the steps in its head and no route name, and can be swiped by its head', () => {
    const s = setup()
    const sheet = s.sheet()
    expect(sheet.props.size).toBe('half')
    expect(sheet.props.dragHeader).toBe(true)
    expect(sheet.props.compact).toBe(false)
    expect(ofType(s.head(), Segmented, 'steps').props.value).toBe('route')
    expect(find(s.draw(), (n) => n.props.className === 'route-chip')).toEqual([])
  })

  it('keeps Back to Preview in its head when Setup was opened from the preview', () => {
    const back = vi.fn()
    const s = setup(ROUTE, { onBackToPreview: back })
    const button = one(s.head(), (n) => n.type === 'button' && words(n).includes('Back to Preview'), 'Back to Preview')
    call(button, 'onClick')
    expect(back).toHaveBeenCalledOnce()
    expect(find(setup().head(), (n) => n.type === 'button')).toEqual([])
  })

  it('comes up from its step names when a step is chosen', () => {
    const s = setup()
    s.resize('peek')
    expect(s.size()).toBe('peek')
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'stops')
    expect(s.size()).toBe('half')
    // A step chosen at full height leaves it there.
    s.resize('full')
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sides')
    expect(s.size()).toBe('full')
  })

  it('comes up from its step names for a new note, and not for a note taken away', () => {
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'stops')
    s.resize('peek')
    call(ofType(s.draw(), StopsTab, 'stops'), 'onNotice', null)
    expect(s.size()).toBe('peek')
    call(ofType(s.draw(), StopsTab, 'stops'), 'onNotice', 'Added 2 no-throw houses.')
    expect(s.size()).toBe('half')
    // At full height a note leaves it there.
    s.resize('full')
    call(ofType(s.draw(), StopsTab, 'stops'), 'onNotice', 'Added 1 bundle drop.')
    expect(s.size()).toBe('full')
  })

  it('tells the lists whether they can be seen, so a stretch or section picked meanwhile is scrolled to when they can', () => {
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sides')
    expect(ofType(s.draw(), SidesTab, 'sides').props.shown).toBe(true)
    s.resize('peek')
    expect(ofType(s.draw(), SidesTab, 'sides').props.shown).toBe(false)
    s.resize('full')
    expect(ofType(s.draw(), SidesTab, 'sides').props.shown).toBe(true)
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sections')
    s.resize('peek')
    expect(ofType(s.draw(), SectionsTab, 'sections').props.shown).toBe(false)
  })
})

describe('the Papers box for placing a stop on the map', () => {
  it('keeps whether it holds the two filled in for an apartment block, through a change of step, so only that two goes with another kind', () => {
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'stops')
    call(ofType(s.draw(), StopsTab, 'stops'), 'onQty', '2', true)
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'route')
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'stops')
    expect(ofType(s.draw(), StopsTab, 'stops').props).toMatchObject({ qty: '2', qtyFilled: true })
    // Typed in, it is the driver's own.
    call(ofType(s.draw(), StopsTab, 'stops'), 'onQty', '2')
    expect(ofType(s.draw(), StopsTab, 'stops').props).toMatchObject({ qty: '2', qtyFilled: false })
  })
})

describe('a note from a control well down the panel', () => {
  /** The panel's body as the page has it, scrolled down to the control: the note at the top of it is brought into view by scrolling it back up. */
  const body = () => {
    const scrolled = { scrollTo: vi.fn() }
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => {
      run()
      return 0
    })
    vi.stubGlobal('document', { querySelector: (selector: string) => (selector === '.sheet-body' ? scrolled : null) })
    return scrolled
  }
  const toTop = { top: 0, behavior: 'smooth' }
  /** A place `east` metres east of the made-up road, `m` metres up it. */
  const beside = (m: number, east: number): Pt => ({ lat: north(m).lat, lng: 150 + east / (111_320 * Math.cos((30 * Math.PI) / 180)) })
  const notice = (s: ReturnType<typeof setup>) => words(find(s.draw(), (n) => n.type === Banner)[0] ?? null)

  it('is brought into view when an apartment block placed with Tap on the Map is on no side thrown', () => {
    // The first 600 m are thrown on the port side only, and the block goes on the starboard side, the only time the route passes it.
    // (Before, the note was put at the top of the panel's body, which stayed scrolled down to Tap on the Map, so it was not seen.)
    const scrolled = body()
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'stops')
    call(ofType(s.draw(), StopsTab, 'stops'), 'onType', 'block')
    call(ofType(s.draw(), StopsTab, 'stops'), 'onQty', '2')
    call(ofType(s.draw(), StopsTab, 'stops'), 'onPlacing', true)
    call(s.map(), 'onTap', beside(300, 15))
    expect(notice(s)).toMatch(/never on a side you throw/)
    expect(scrolled.scrollTo).toHaveBeenCalledWith(toTop)
  })

  it('is brought into view for the note from adding stops looked up, and not for a note taken away', () => {
    const scrolled = body()
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'stops')
    call(ofType(s.draw(), StopsTab, 'stops'), 'onNotice', null)
    expect(scrolled.scrollTo).not.toHaveBeenCalled()
    call(ofType(s.draw(), StopsTab, 'stops'), 'onNotice', 'Added 1 apartment block. It is never on a side you throw.')
    expect(scrolled.scrollTo).toHaveBeenCalledWith(toTop)
  })

  it("is brought into view when a stop's side is picked in the list", async () => {
    // A no-throw house on the port side of the stretch thrown on the port side, picked as starboard: it goes quiet, and the note says so.
    const house: Stop = { id: 'h', type: 'nothrow', pathIdx: 3, ...beside(300, -12) }
    const scrolled = body()
    phone.choice = 'right'
    const s = setup({ ...ROUTE, stops: [house] })
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'stops')
    await call(ofType(s.draw(), StopsTab, 'stops'), 'onPickSide', 'h')
    expect(notice(s)).not.toBe('')
    expect(scrolled.scrollTo).toHaveBeenCalledWith(toTop)
  })
})

describe('the bar of a tool, in the head of the panel', () => {
  it('is there for Tap on the Map, which lowers the panel from full and makes it compact as the other tools do; Done ends it', () => {
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'stops')
    s.resize('full')
    call(ofType(s.draw(), StopsTab, 'stops'), 'onPlacing', true)
    expect(s.size()).toBe('half')
    expect(s.sheet().props.compact).toBe(true)
    expect(ofType(s.draw(), StopsTab, 'stops').props.placing).toBe(true)
    const bar = ofType(s.head(), ToolBar, 'tool bar')
    expect(bar.props.hint).toBe('Tap the map to place the stop')
    expect(bar.props.undo).toBeUndefined()
    call(bar, 'onDone')
    expect(ofType(s.draw(), StopsTab, 'stops').props.placing).toBe(false)
    expect(s.sheet().props.compact).toBe(false)
    expect(ofType(s.head(), Segmented, 'steps').props.value).toBe('stops')
  })

  it('stays when the panel is swiped down to it, so the tool can still be finished', () => {
    const s = setup()
    call(ofType(s.draw(), RouteTab, 'route tab'), 'onDraw')
    s.resize('peek')
    expect(s.size()).toBe('peek')
    const bar = ofType(s.head(), ToolBar, 'tool bar')
    call(bar, 'onDone')
    expect(ofType(s.draw(), RouteTab, 'route tab').props.drawing).toBe(false)
  })

  it('has Undo while drawing, which can not be pressed with nothing drawn, and says to zoom in when the points can not be moved', () => {
    const empty = setup(EMPTY)
    call(ofType(empty.draw(), RouteTab, 'route tab'), 'onDraw')
    const blank = ofType(empty.head(), ToolBar, 'tool bar')
    expect(blank.props.hint).toBe('Tap the map to add points')
    expect(blank.props.undo).toMatchObject({ finding: false, disabled: true })

    const s = setup()
    call(ofType(s.draw(), RouteTab, 'route tab'), 'onDraw')
    expect(s.map().props.editable).toBe(true)
    expect(ofType(s.head(), ToolBar, 'tool bar').props.undo).toMatchObject({ finding: false, disabled: false })
    call(s.map(), 'onHandlesShown', false)
    expect(ofType(s.head(), ToolBar, 'tool bar').props.hint).toBe('Zoom in to move points')
    call(s.map(), 'onHandlesShown', true)
    expect(ofType(s.head(), ToolBar, 'tool bar').props.hint).toBe('Tap the map to add points')
  })

  it('says to tap the route for each end of the part painted, and Done stops painting', () => {
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sides')
    call(ofType(s.draw(), SidesTab, 'sides'), 'onPainting', true)
    expect(s.sheet().props.compact).toBe(true)
    expect(ofType(s.head(), ToolBar, 'tool bar').props.hint).toBe('Tap the route where it starts')
    call(s.map(), 'onTap', north(150))
    expect(ofType(s.head(), ToolBar, 'tool bar').props.hint).toBe('Now tap the route where it ends')
    call(ofType(s.head(), ToolBar, 'tool bar'), 'onDone')
    expect(ofType(s.draw(), SidesTab, 'sides').props.painting).toBe(false)
  })

  it('says where to tap to add a named section, and Done stops adding', () => {
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sections')
    call(ofType(s.draw(), SectionsTab, 'sections'), 'onAdding', true)
    expect(ofType(s.head(), ToolBar, 'tool bar').props.hint).toBe('Tap the route where the section starts')
    call(ofType(s.head(), ToolBar, 'tool bar'), 'onDone')
    expect(ofType(s.draw(), SectionsTab, 'sections').props.adding).toBe(false)
  })
})

describe("the buttons on Setup's map", () => {
  it('zoom in and out a step at a time, about the middle of the part of the map the panel leaves clear', () => {
    const s = setup()
    const cover = sheetCoverGuess(390, 760)
    expect(s.map().props.bottomPx).toBe(cover)
    expect(s.map().props.bottomFrac).toBeUndefined()
    s.press('Zoom in')
    expect(s.view()).toMatchObject({ zoomBy: 1, about: clearMiddle(390, 760, cover) })
    const first = s.view()?.key
    s.press('Zoom out')
    expect(s.view()).toMatchObject({ zoomBy: -1, about: clearMiddle(390, 760, cover) })
    // Each press is a command of its own, so quick presses add up.
    expect(s.view()?.key).not.toBe(first)
  })

  it('zoom about the middle of the map while recording, where the map follows the phone', () => {
    const s = setup(EMPTY)
    call(ofType(s.draw(), RouteTab, 'route tab'), 'onRecord')
    return Promise.resolve().then(() => {
      expect(s.map().props.follow).toBe(true)
      s.press('Zoom in')
      expect(s.view()).toMatchObject({ zoomBy: 1 })
      expect(s.view()?.about).toBeUndefined()
    })
  })

  it('zoom about the middle of the map on a wide screen, where the panel is at the side', () => {
    vi.stubGlobal('innerWidth', 1024)
    const s = setup()
    expect(s.map().props.bottomPx).toBe(0)
    s.press('Zoom in')
    expect(s.view()?.about).toBeUndefined()
  })

  it('show the whole route, which can not be pressed with no route', () => {
    expect(labelled(setup(EMPTY).draw(), 'Whole route').props.disabled).toBe(true)
    const s = setup()
    expect(labelled(s.draw(), 'Whole route').props.disabled).toBe(false)
    s.press('Whole route')
    expect(s.view()?.bounds).toBe(ROUTE.points)
  })

  it('show the whole route from a panel at full height once it has come down to half, so it is fitted above it', () => {
    vi.useFakeTimers()
    const s = setup()
    s.resize('full')
    s.press('Whole route')
    expect(s.size()).toBe('half')
    expect(s.view()).toBeUndefined()
    vi.advanceTimersByTime(SHEET_SETTLE_MS)
    expect(s.view()?.bounds).toBe(ROUTE.points)
  })
})

describe('fitting the map', () => {
  it('fits the whole route when drawing ends only once the panel has grown back from the tool panel, so it is fitted above it', () => {
    vi.useFakeTimers()
    const s = setup()
    expect(s.map().props.fit).toBe(true)
    call(ofType(s.draw(), RouteTab, 'route tab'), 'onDraw')
    expect(s.map().props.fit).toBe(false)
    call(ofType(s.head(), ToolBar, 'tool bar'), 'onDone')
    expect(s.map().props.fit).toBe(false)
    vi.advanceTimersByTime(SHEET_SETTLE_MS - 1)
    expect(s.map().props.fit).toBe(false)
    vi.advanceTimersByTime(1)
    expect(s.map().props.fit).toBe(true)
  })

  it('does not hold the fit back when another tool ends, which leaves the map where it is', () => {
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sides')
    call(ofType(s.draw(), SidesTab, 'sides'), 'onPainting', true)
    call(ofType(s.head(), ToolBar, 'tool bar'), 'onDone')
    expect(s.map().props.fit).toBe(true)
  })

  it('fits the route recorded once the panel has settled', async () => {
    vi.useFakeTimers()
    const s = setup(EMPTY)
    call(ofType(s.draw(), RouteTab, 'route tab'), 'onRecord')
    await Promise.resolve()
    expect(s.map().props.follow).toBe(true)
    call(ofType(s.draw(), RouteTab, 'route tab'), 'onStopRecord')
    expect(s.map().props).toMatchObject({ follow: false, fit: false })
    vi.advanceTimersByTime(SHEET_SETTLE_MS)
    expect(s.map().props.fit).toBe(true)
  })

  it('keeps clear what the panel covers, but at full height no more than at half, so what is shown then is placed for when it comes down', () => {
    const s = setup()
    const half = sheetCoverGuess(390, 760)
    expect(s.map().props.bottomPx).toBe(half)
    // While a tool is in use its panel is shorter: at full height, what is kept clear is what that panel covers at half.
    call(ofType(s.draw(), RouteTab, 'route tab'), 'onDraw')
    s.resize('full')
    expect(s.map().props.bottomPx).toBe(sheetCoverGuess(390, 760, true))
    s.resize('half')
    expect(s.map().props.bottomPx).toBe(half)
  })
})

describe('picking from a list', () => {
  it('drops a panel at full height to half, then shows the stretch on the map', () => {
    vi.useFakeTimers()
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sides')
    s.resize('full')
    call(ofType(s.draw(), SidesTab, 'sides'), 'onFocus', 1)
    expect(s.size()).toBe('half')
    expect(ofType(s.draw(), SidesTab, 'sides').props.focus).toBe(1)
    expect(s.view()).toBeUndefined()
    vi.advanceTimersByTime(SHEET_SETTLE_MS - 1)
    expect(s.view()).toBeUndefined()
    vi.advanceTimersByTime(1)
    expect(s.view()?.bounds).toEqual(passViews(ROUTE)[1].points)
  })

  it('has the list bring the stretch tapped back into view once the panel has come down, which could have hidden it', () => {
    vi.useFakeTimers()
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sides')
    s.resize('full')
    call(ofType(s.draw(), SidesTab, 'sides'), 'onFocus', 1)
    expect(ofType(s.draw(), SidesTab, 'sides').props.shown).toBe(false)
    vi.advanceTimersByTime(SHEET_SETTLE_MS)
    expect(ofType(s.draw(), SidesTab, 'sides').props).toMatchObject({ shown: true, focus: 1 })
    // A tap made from half while the panel is still coming down waits for nothing, and the map goes to it, not to the one before.
    s.resize('full')
    call(ofType(s.draw(), SidesTab, 'sides'), 'onFocus', 1)
    call(ofType(s.draw(), SidesTab, 'sides'), 'onFocus', 0)
    expect(ofType(s.draw(), SidesTab, 'sides').props.shown).toBe(true)
    expect(s.view()?.bounds).toEqual(passViews(ROUTE)[0].points)
    vi.advanceTimersByTime(SHEET_SETTLE_MS)
    expect(s.view()?.bounds).toEqual(passViews(ROUTE)[0].points)
  })

  it("leaves a panel at full height there for a tap on a stretch's side buttons, and shows the stretch at once", () => {
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sides')
    s.resize('full')
    call(ofType(s.draw(), SidesTab, 'sides'), 'onFocus', 1, true)
    expect(s.size()).toBe('full')
    expect(ofType(s.draw(), SidesTab, 'sides').props).toMatchObject({ focus: 1, shown: true })
    expect(s.view()?.bounds).toEqual(passViews(ROUTE)[1].points)
  })

  it('does not then carry on to a stretch tapped just before, while the panel was coming down', () => {
    vi.useFakeTimers()
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sides')
    s.resize('full')
    call(ofType(s.draw(), SidesTab, 'sides'), 'onFocus', 0, false)
    call(ofType(s.draw(), SidesTab, 'sides'), 'onFocus', 1, true)
    expect(s.view()?.bounds).toEqual(passViews(ROUTE)[1].points)
    vi.advanceTimersByTime(SHEET_SETTLE_MS)
    expect(s.view()?.bounds).toEqual(passViews(ROUTE)[1].points)
  })

  it('shows it at once, and leaves the panel where it is, at half', () => {
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sides')
    call(ofType(s.draw(), SidesTab, 'sides'), 'onFocus', 0)
    expect(s.size()).toBe('half')
    expect(s.view()?.bounds).toEqual(passViews(ROUTE)[0].points)
  })

  it('does the same for a stop', () => {
    vi.useFakeTimers()
    const s = setup()
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'stops')
    s.resize('full')
    call(ofType(s.draw(), StopsTab, 'stops'), 'onFocus', north(300))
    expect(s.size()).toBe('half')
    vi.advanceTimersByTime(SHEET_SETTLE_MS)
    expect(s.view()).toMatchObject({ center: north(300), zoom: 18 })
  })

  it('does the same for a named section', () => {
    vi.useFakeTimers()
    const s = setup(ROUTE, { sections: [{ id: 'a', name: 'Oak Estate', lat: north(400).lat, lng: north(400).lng }] })
    call(ofType(s.head(), Segmented, 'steps'), 'onChange', 'sections')
    s.resize('full')
    call(ofType(s.draw(), SectionsTab, 'sections'), 'onFocus', 'a')
    expect(s.size()).toBe('half')
    vi.advanceTimersByTime(SHEET_SETTLE_MS)
    expect(s.view()?.bounds).toBeDefined()
  })
})

describe('the sheet the panel is made of, in Setup', () => {
  it('is measured, and its height handed to the buttons over the map', () => {
    const s = setup()
    const screen = s.draw() as El
    expect(screen.props.className).toBe('screen setup-screen')
    expect(screen.props.style).toEqual({ '--sheet-h': `${sheetCoverGuess(390, 760)}px` })
    expect(s.sheet().props.sheetRef).toBeDefined()
  })
})
