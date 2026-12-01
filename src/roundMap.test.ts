/// <reference types="node" />
import { isValidElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Fix } from './device'
import { MapView } from './MapView'
import { OffRouteBanner } from './OffRouteBanner'
import { Round } from './Round'
import { TurnCard } from './TurnCard'
import type { Pt, RoundState, Route, Stop } from './types'

/*
 * What the round screen hands its map about where the app has you: where the bold line of the next part starts, the turn drawn big, the guide line
 * back and how far the route is drawn as driven (see mapNext.ts). The real `Round` is played through its real effects, as in roundWiring.test.ts:
 * nothing is mounted (the tests have no page), React's hooks are played by the test, which calls the screen as a plain function, runs the effects
 * whose dependencies changed and calls it again until nothing changes. The map is stood in for, and what the screen hands it is read from the
 * element it returns. Only what is outside the app is pretend: the GPS, the sound, the speech engine and the map. The routes are made up.
 */
const play = vi.hoisted(() => ({
  slots: [] as unknown[],
  at: 0,
  /** A state changed, so the screen is to be called again. */
  dirty: false,
  layout: [] as { cell: { deps?: readonly unknown[]; cleanup?: void | (() => void) }; run: () => void | (() => void); deps?: readonly unknown[] }[],
  passive: [] as { cell: { deps?: readonly unknown[]; cleanup?: void | (() => void) }; run: () => void | (() => void); deps?: readonly unknown[] }[],
  fix: null as unknown,
}))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  const slot = <T>(make: () => T): T => {
    const i = play.at++
    if (!(i in play.slots)) play.slots[i] = make()
    return play.slots[i] as T
  }
  const same = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) => !!a && !!b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
  const effect = (list: typeof play.layout) => (run: () => void | (() => void), deps?: readonly unknown[]) => {
    const cell = slot((): (typeof play.layout)[number]['cell'] => ({}))
    if (!same(cell.deps, deps)) list.push({ cell, run, deps })
  }
  const memo = <T>(make: () => T, deps: readonly unknown[]): T => {
    const cell = slot((): { deps?: readonly unknown[]; value?: T } => ({}))
    if (!same(cell.deps, deps)) {
      cell.value = make()
      cell.deps = deps
    }
    return cell.value as T
  }
  return {
    ...actual,
    useState: <T>(init: T | (() => T)) => {
      const cell = slot(() => {
        const made: { value: T; set?: (next: T | ((was: T) => T)) => void } = { value: typeof init === 'function' ? (init as () => T)() : init }
        made.set = (next) => {
          const value = typeof next === 'function' ? (next as (was: T) => T)(made.value) : next
          if (Object.is(value, made.value)) return
          made.value = value
          play.dirty = true
        }
        return made
      })
      return [cell.value, cell.set]
    },
    useRef: <T>(init: T) => slot(() => ({ current: init })),
    useMemo: memo,
    useCallback: <T>(fn: T, deps: readonly unknown[]) => memo(() => fn, deps),
    useEffect: (run: () => void | (() => void), deps?: readonly unknown[]) => effect(play.passive)(run, deps),
    useLayoutEffect: (run: () => void | (() => void), deps?: readonly unknown[]) => effect(play.layout)(run, deps),
  }
})
vi.mock('./device', () => ({ useGps: () => ({ fix: play.fix, error: null }), useWakeLock: () => true }))
// The map, stood in for: what the screen hands it is read from the element it returns, which is never drawn.
vi.mock('./MapView', () => ({ MapView: vi.fn(() => null) }))
vi.mock('./storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./storage')>()),
  loadVoiceTurns: () => false,
  loadKeepAudioAwake: () => false,
  loadHeadingUp: () => false,
  loadRecordDrive: () => false,
}))
vi.mock('./usePhotos', () => ({ usePhotoIds: () => new Set<string>(), usePhotoInfos: () => null, usePhotoUrl: () => null }))
vi.mock('./photoStore', async (importOriginal) => ({ ...(await importOriginal<typeof import('./photoStore')>()), tidyPhotos: vi.fn(async () => 0) }))
vi.mock('./sound', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sound')>()),
  sound: Object.fromEntries(
    [['unlock'], ['startKeepAlive'], ['stopKeepAlive'], ['nudge'], ['bundle', 0.3], ['noThrow', 0.3], ['request', 0.3], ['block', 0.3], ['dropped', 0.18], ['offRoute', 0.3]].map(([name, seconds]) => [name, vi.fn(() => seconds)]),
  ),
}))
vi.mock('./speech', () => ({ say: vi.fn(), speechAvailable: () => true, stopSpeaking: vi.fn(), unlockSpeech: vi.fn() }))

/** Calls `component` until nothing changes, running the effects each time as a page would, and gives back what it would draw last. */
function settle(component: () => unknown): unknown {
  for (let turn = 0; turn < 100; turn++) {
    let drawn: unknown
    do {
      play.dirty = false
      play.at = 0
      play.layout = []
      play.passive = []
      drawn = component()
    } while (play.dirty)
    for (const list of [play.layout, play.passive]) {
      for (const e of list) {
        if (typeof e.cell.cleanup === 'function') e.cell.cleanup()
        e.cell.cleanup = e.run()
        e.cell.deps = e.deps
      }
    }
    if (!play.dirty) return drawn
  }
  throw new Error('The screen never settled')
}

/** Every element under `node`, in order, without calling any component. */
function* elements(node: unknown): Generator<ReactElement<Record<string, unknown>>> {
  if (Array.isArray(node)) {
    for (const n of node) yield* elements(n)
  } else if (isValidElement<Record<string, unknown>>(node)) {
    yield node
    yield* elements(node.props.children)
  }
}
/** The words directly in an element. */
const words = (e: ReactElement<Record<string, unknown>>): string =>
  [e.props.children].flat(3).filter((c): c is string => typeof c === 'string').join('')

// A place in Sydney, so the maths is checked away from the equator and the prime meridian.
const ORIGIN = { lat: -33.87, lng: 151.2 }
const M_PER_DEG = (6371000 * Math.PI) / 180
const cos = (deg: number) => Math.cos((deg * Math.PI) / 180)
type XY = [number, number]
const spot = ([x, y]: readonly [number, number]): Pt => ({ lat: ORIGIN.lat + y / M_PER_DEG, lng: ORIGIN.lng + x / (M_PER_DEG * cos(ORIGIN.lat)) })
const routeOf = (points: XY[]): Route => ({ points: points.map(spot), sideChanges: [{ idx: 0, side: 'both' }], stops: [] })

interface Step {
  x: number
  y: number
  speed: number
  heading: number
  accuracy?: number
}
/** The car's fixes, one a second, along a straight line at about `speed`, landing on `to`. */
function line(from: XY, to: XY, speed: number): Step[] {
  const count = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / speed - 1e-9)
  const heading = ((Math.atan2(to[0] - from[0], to[1] - from[1]) * 180) / Math.PI + 360) % 360
  return Array.from({ length: count }, (_, k) => ({ x: from[0] + ((to[0] - from[0]) * (k + 1)) / count, y: from[1] + ((to[1] - from[1]) * (k + 1)) / count, speed, heading }))
}
const legs = (speed: number, ...spots: XY[]): Step[] => spots.slice(1).flatMap((to, i) => line(spots[i], to, speed))

type MapProps = Parameters<typeof MapView>[0]

/** The round screen on a route, started, with the car driven along it fix by fix and what the screen hands its map read after each. */
function roundScreen(route: Route, round: RoundState = { handledStopIds: [] }) {
  play.slots = []
  play.fix = null
  let time = 1_000_000
  const props: Parameters<typeof Round>[0] = {
    route,
    round,
    routeName: 'Test',
    sections: [],
    streets: [],
    onBundleOrder: () => {},
    onLoad: () => {},
    onRound: (next) => {
      props.round = next
      play.dirty = true
    },
    onAdjustRoute: () => {},
    onGoSetup: () => {},
    onGoRoutes: () => {},
  }
  let drawn: unknown = settle(() => Round(props))
  const update = () => (drawn = settle(() => Round(props)))
  const all = () => [...elements(drawn)]
  const find = <P,>(type: unknown): P | undefined => all().find((e) => e.type === type)?.props as P | undefined
  const s = {
    press(name: string) {
      const b = all().find((e) => e.type === 'button' && words(e).includes(name))
      if (!b) throw new Error(`No button says ${name}`)
      ;(b.props.onClick as () => void)()
      update()
    },
    drive(steps: Step[]) {
      for (const f of steps) {
        time += 1000
        vi.advanceTimersByTime(1000)
        play.fix = { ...spot([f.x, f.y]), accuracy: f.accuracy ?? 8, heading: f.speed >= 1.5 ? f.heading : null, speed: f.speed, time } satisfies Fix
        update()
      }
    },
    update,
    /** What the screen hands its map. */
    map: (): MapProps => {
      const m = find<MapProps>(MapView)
      if (!m) throw new Error('No map is up')
      return m
    },
    /** The banner for being off the route, if it is up. */
    offRoute: () => find<Parameters<typeof OffRouteBanner>[0]>(OffRouteBanner),
    /** What the turn card shows, if it is up. */
    card: () => find<Parameters<typeof TurnCard>[0]>(TurnCard),
  }
  s.press('Start Round')
  return s
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
})
afterEach(() => {
  vi.useRealTimers()
})

/** Up a street 1 km, across 600 m and back down the next street. */
const UP_ACROSS_DOWN: XY[] = [[0, 0], [0, 1000], [600, 1000], [600, 0]]
/** Up a street 1 km and back down one only 80 m east of it: crossing between them, the phone is never far enough from the route to be off it. */
const SIDE_BY_SIDE: XY[] = [[0, 0], [0, 1000], [80, 1000], [80, 0]]
/** How far east of the origin a point is, in metres. */
const east = (p: Pt) => (p.lng - ORIGIN.lng) * M_PER_DEG * cos(ORIGIN.lat)

describe('what the round screen hands its map', () => {
  it('starts the bold line where the app has you, on the route and going its way, and draws the route as driven as far as you have got', () => {
    const s = roundScreen(routeOf(UP_ACROSS_DOWN))
    s.drive(legs(10, [0, 0], [0, 300]))
    const m = s.map()
    expect(m.next).toBeCloseTo(300, 3)
    // The furthest you have got lags a fix or two behind where you are.
    expect(m.drivenM).toBeGreaterThan(260)
    expect(m.drivenM).toBeLessThanOrEqual(m.next!)
    expect([m.guide, m.turn, s.card()]).toEqual([null, null, undefined])
  })

  it('draws the turn the card shows, the very turn, and none while the card shows none', () => {
    const s = roundScreen(routeOf(UP_ACROSS_DOWN))
    s.drive(legs(10, [0, 0], [0, 850]))
    const card = s.card()
    expect(card?.kind).toBe('turn')
    const turn = card?.kind === 'turn' ? card.turn : null
    expect(turn).not.toBeNull()
    expect(s.map().turn).toBe(turn)
    expect(s.map().turn).toMatchObject({ from: 1000, to: 1000 })
    // Off the route the card goes, and the turn with it.
    s.drive(legs(10, [0, 850], [60, 860], [200, 860]))
    expect([s.offRoute()?.phase, s.card(), s.map().turn]).toEqual(['off', undefined, null])
  })

  it('draws no line while the phone, still near the route, heads across it, nor when it is too far from it to say where along it you are', () => {
    const across = roundScreen(routeOf(UP_ACROSS_DOWN))
    across.drive(legs(10, [0, 0], [0, 300], [18, 304]))
    expect([across.offRoute(), across.map().next, across.map().guide]).toEqual([undefined, null, null])

    // 45 m to the side of it, going its way: further than the turn card goes by, but not far enough to be off the route.
    const beside = roundScreen(routeOf(UP_ACROSS_DOWN))
    beside.drive(legs(10, [0, 0], [0, 300], [45, 310], [45, 400]))
    expect([beside.offRoute(), beside.map().next, beside.map().guide]).toEqual([undefined, null, null])
  })

  it('keeps the line at the place left while off the route, with the guide line back to it from the phone and the part since not faded', () => {
    const s = roundScreen(routeOf(UP_ACROSS_DOWN))
    s.drive(legs(10, [0, 0], [0, 300], [45, 310], [45, 400], [200, 400]))
    expect(s.offRoute()?.phase).toBe('off')
    const m = s.map()
    expect(m.next).toBeGreaterThan(295)
    expect(m.next).toBeLessThan(315)
    expect(m.guide?.along).toBe(m.next)
    expect(east(m.guide!.from)).toBeCloseTo(200, 0)
    expect(m.drivenM).toBeLessThanOrEqual(m.next!)

    // Back on the route a little past where it was left, and going its way: the line is where the app has you again, with no guide.
    s.drive(legs(10, [200, 400], [200, 420], [0, 430], [0, 500]))
    expect([s.offRoute(), s.map().guide]).toEqual([undefined, null])
    expect(s.map().next).toBeCloseTo(500, 3)
  })

  it('keeps it at the place left while a jump along the route is held, when the jump is asked about, and while being taken back', () => {
    const s = roundScreen(routeOf(SIDE_BY_SIDE))
    s.drive(legs(10, [0, 0], [0, 300], [40, 304], [80, 308], [80, 200]))
    // On the route all the while, and nothing asked yet: but the app has you 1.8 km on, on the other street, and it holds the place left.
    expect(s.offRoute()).toBeUndefined()
    const held = s.map()
    expect(held.next).toBeGreaterThan(295)
    expect(held.next).toBeLessThan(315)
    expect(held.guide?.along).toBe(held.next)
    expect(east(held.guide!.from)).toBeCloseTo(80, 0)
    expect(held.drivenM).toBeLessThanOrEqual(held.next!)

    s.drive(legs(10, [80, 200], [80, 100]))
    expect(s.offRoute()?.phase).toBe('rejoined')
    expect([s.map().next, s.map().guide?.along]).toEqual([held.next, held.next])
    expect(s.map().drivenM).toBeLessThanOrEqual(held.next!)

    s.offRoute()?.onTakeBack()
    s.update()
    expect(s.offRoute()?.phase).toBe('returning')
    expect([s.map().next, s.map().guide?.along]).toEqual([held.next, held.next])
    expect(s.map().drivenM).toBeLessThanOrEqual(held.next!)
  })

  it('draws no turn while a jump is held, and the card shows none either, as its turn would be ahead of the place the app has only guessed', () => {
    // Up a street 1 km and back down one 80 m east of it, which turns east 150 m from the bottom.
    const s = roundScreen(routeOf([[0, 0], [0, 1000], [80, 1000], [80, 150], [500, 150]]))
    s.drive(legs(10, [0, 0], [0, 300], [40, 304], [80, 308], [80, 250]))
    expect(s.offRoute()).toBeUndefined()
    expect(s.card()).toBeUndefined()
    const m = s.map()
    expect(m.next).toBeGreaterThan(295)
    expect(m.next).toBeLessThan(315)
    expect(m.guide?.along).toBe(m.next)
    expect(m.turn).toBeNull()
  })

  it('keeps the jump held through a fix too far from the route to count, which does not move the place left', () => {
    const s = roundScreen(routeOf(SIDE_BY_SIDE))
    s.drive(legs(10, [0, 0], [0, 300], [40, 304], [80, 308], [80, 250]))
    const held = s.map()
    expect(held.next).toBeGreaterThan(295)
    expect(held.next).toBeLessThan(315)
    // 45 m east of the street, with a fix of 35 m: close enough to the route for the turn card, too far to be on it, not far enough to be off it.
    // The app still has you 1.8 km on, and the jump is counted afresh from the next fix on the route, but the place left is as it was.
    s.drive([{ x: 125, y: 240, speed: 10, heading: 180, accuracy: 35 }])
    expect(s.offRoute()).toBeUndefined()
    expect([s.map().next, s.map().guide?.along]).toEqual([held.next, held.next])
    expect(s.map().drivenM).toBeLessThanOrEqual(held.next!)
    expect(s.map().turn).toBeNull()
    // And on along the street, on the route again: still held, until the jump has gone on far enough to be asked about.
    s.drive(legs(10, [80, 240], [80, 200]))
    expect([s.map().next, s.map().guide?.along]).toEqual([held.next, held.next])
    expect(s.map().drivenM).toBeLessThanOrEqual(held.next!)
  })

  it('lets a jump held onto the end of the route go as the round ends there, with the line back to the place left and the cap on the part driven', () => {
    // Up a street, across and back down one, then west along the bottom and up a last street 80 m east of the first. The car turns off the first
    // street at 250 m onto the last one, 80 m east, and drives on up it past the end: the jump is held (on the route all the while), and the end of the
    // route comes before it has gone on far enough to be asked about. Then home, 2 km away. (Before, the hold was never let go: the guide line and the
    // bold line stayed at the place left, and the route was drawn as driven only up to it, for the rest of the time on the screen.)
    const s = roundScreen(routeOf([[0, 0], [0, 1000], [300, 1000], [300, 0], [80, 0], [80, 400]]))
    s.drive(legs(10, [0, 0], [0, 250], [40, 252], [80, 254], [80, 330]))
    expect(s.offRoute()).toBeUndefined()
    const held = s.map()
    expect(held.guide?.along).toBeGreaterThan(240)
    expect(held.guide?.along).toBeLessThan(260)
    expect(held.drivenM).toBeLessThan(260)
    s.drive(legs(10, [80, 330], [80, 430], [80, 800], [1500, 800]))
    expect(s.offRoute()).toBeUndefined()
    const after = s.map()
    expect([after.guide, after.turn]).toEqual([null, null])
    const next = after.next ?? null
    expect(next === null || next > 2800).toBe(true)
    expect(after.drivenM).toBeGreaterThan(2800)
  })

  it('lets a held jump go once the last stop is done, so the turn card comes back for the rest of the route', () => {
    // Up a street 1 km and back down one 80 m east of it, past the start and on, with a turn east at the bottom. The car crosses to the second street at
    // 150 m and down it, and the one stop, a special request on it, is done while the jump is still held. (Before, the hold stayed, and with it no turn
    // card, nor any turn said, for the rest of the route.)
    const request: Stop = { id: 'R', type: 'request', pathIdx: 0, label: 'R', note: 'Leave at the door', ...spot([88, 100]) }
    const s = roundScreen({ ...routeOf([[0, 0], [0, 1000], [80, 1000], [80, -600], [500, -600]]), stops: [request] })
    s.drive(legs(10, [0, 0], [0, 150], [40, 152], [80, 154], [80, -4]))
    expect(s.offRoute()).toBeUndefined()
    s.drive(legs(10, [80, -4], [80, -500]))
    const card = s.card()
    expect(card?.kind).toBe('turn')
    expect(card?.kind === 'turn' ? card.turn.at : null).toBeCloseTo(1000 + 80 + 1600, 0)
    expect(s.map().guide).toBeNull()
  })

  it('lets the place left go once the route is followed from it again, after a fix that did not count', () => {
    const s = roundScreen(routeOf(UP_ACROSS_DOWN))
    s.drive(legs(10, [0, 0], [0, 300]))
    // A fix 45 m to the side, at 35 m, then on up the street: the line is where the app has you, with no guide back.
    s.drive([{ x: 45, y: 310, speed: 10, heading: 0, accuracy: 35 }])
    s.drive(legs(10, [0, 320], [0, 400]))
    expect([s.offRoute(), s.map().guide]).toEqual([undefined, null])
    expect(s.map().next).toBeCloseTo(400, 3)
  })
})
