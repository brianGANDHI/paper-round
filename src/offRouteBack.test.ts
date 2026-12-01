import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { haversine } from './geo'
import { OffRouteBanner } from './OffRouteBanner'
import {
  BACK_HEADING_DEG,
  carryOnWords,
  offRouteSpeech,
  onPassLeft,
  REJOIN_NEAR_M,
  routeWay,
  PASS_WAY_M,
  POOR_RUN_FIXES,
  POOR_RUN_SECONDS,
  REMIND_BACK_TIMES,
  REMIND_LATER_SECONDS,
  SHAKY_DARK_SECONDS,
  SHAKY_POOR_SECONDS,
  startOffRoute,
  stepOffRoute,
  takeMeBack,
  thrownBetween,
  THROWN_NONE_M,
  TRACKED_GAP_FIXES,
  type LeftAt,
  type OffPhase,
  type OffState,
  type RouteFix,
} from './offRoute'
import { makeTrack } from './progress'
import type { Pt, Route, SideChange } from './types'

/*
 * Never carrying on from another place by itself, and guiding back: the words, the banner, and what the round screen works out from the route: the
 * thrown street a carry-on would skip, and, for the machine (see `RouteFix`), whether the phone is back on the pass the route was left on. (The
 * machine's waiting and reminding, and the driver's own carry-on, are in offRoute.test.ts.)
 */

// A place in Sydney, so the maths is checked away from the equator and the prime meridian.
const ORIGIN = { lat: -33.87, lng: 151.2 }
const M_PER_DEG = (6371000 * Math.PI) / 180
const cos = (deg: number) => Math.cos((deg * Math.PI) / 180)
type XY = [number, number]
/** A spot `x` metres east and `y` metres north of the start. */
const spot = ([x, y]: readonly [number, number]): Pt => ({ lat: ORIGIN.lat + y / M_PER_DEG, lng: ORIGIN.lng + x / (M_PER_DEG * cos(ORIGIN.lat)) })
const trackOf = (xy: XY[]) => makeTrack(xy.map(spot))

/** Feed fixes to the machine in turn; where it ended up and what was said. */
function play(from: OffState, fixes: RouteFix[]) {
  let now = from
  const said: string[] = []
  for (const f of fixes) {
    const r = stepOffRoute(now, f)
    now = r.state
    if (r.event) said.push(r.event)
  }
  return { state: now, said }
}

describe('what is said of where the route was left', () => {
  const guide = (metres: number, where: 'ahead' | 'behind' | 'on your left' | 'on your right' | null = 'behind') => ({ guide: { metres, where } })

  it('says where the place left is when going off, and in each reminder, by the way the phone is heading', () => {
    expect(offRouteSpeech('went-off', 0, guide(150))).toBe('Off route. Where you left it is 150 metres behind you.')
    expect(offRouteSpeech('went-off', 0, guide(60, 'on your left'))).toBe('Off route. Where you left it is 60 metres on your left.')
    expect(offRouteSpeech('remind', 0, guide(320, 'ahead'))).toBe('Still off route. Where you left it is 300 metres ahead of you.')
    expect(offRouteSpeech('remind', 0, guide(84, 'on your right'))).toBe('Still off route. Where you left it is 80 metres on your right.')
  })

  it('rounds as the turns do, and says kilometres from a thousand metres, or what is said as one', () => {
    expect(offRouteSpeech('went-off', 0, guide(94))).toBe('Off route. Where you left it is 90 metres behind you.')
    expect(offRouteSpeech('went-off', 0, guide(830))).toBe('Off route. Where you left it is 850 metres behind you.')
    expect(offRouteSpeech('went-off', 0, guide(980))).toBe('Off route. Where you left it is 1 kilometre behind you.')
    expect(offRouteSpeech('went-off', 0, guide(1260))).toBe('Off route. Where you left it is 1.3 kilometres behind you.')
  })

  it('says how far only, when which way is not known', () => {
    expect(offRouteSpeech('went-off', 0, guide(150, null))).toBe('Off route. Where you left it is 150 metres away.')
  })

  it('says no more than before when where it was left is not known, or as good as here', () => {
    expect(offRouteSpeech('went-off', 0, { guide: null })).toBe('Off route.')
    expect(offRouteSpeech('went-off', 0, guide(4))).toBe('Off route.')
    expect(offRouteSpeech('remind', 0, guide(Number.NaN))).toBe('Still off route.')
  })

  it('reminds a driver back on the route somewhere else, or being taken back, where they left it, with no word of being off the route', () => {
    expect(offRouteSpeech('remind', 0, { ...guide(500), onRoute: true })).toBe('Where you left the route is 500 metres behind you.')
    expect(offRouteSpeech('remind', 0, { guide: null, onRoute: true })).toBe('You are not where you left the route.')
  })

  it('is short, and says a turn of the way as left or right only after "on your", never a side to throw', () => {
    for (const where of ['ahead', 'behind', 'on your left', 'on your right'] as const) {
      const text = offRouteSpeech('remind', 0, guide(1949, where))
      expect(text.split(' ').length).toBeLessThanOrEqual(13)
      expect(text).not.toMatch(/\b(Left|Right|port|starboard)\b/)
    }
  })
})

describe('what carrying on from here does, for the banner', () => {
  const none = { left: 0, right: 0, both: 0 }

  it('says the thrown street it skips, by side, and the stops it counts as done', () => {
    expect(carryOnWords({ ...none, left: 683 }, 1, 0)).toBe('Carrying on from here skips 680 m of port-side houses and 1 stop.')
    expect(carryOnWords({ ...none, right: 220 }, 0, 0)).toBe('Carrying on from here skips 220 m of starboard-side houses.')
    expect(carryOnWords({ ...none, both: 1260 }, 3, 0)).toBe('Carrying on from here skips 1.3 km of houses on both sides and 3 stops.')
    expect(carryOnWords({ left: 300, right: 120, both: 45 }, 2, 0)).toBe('Carrying on from here skips 300 m of port-side houses, 120 m of starboard-side houses, 50 m of houses on both sides and 2 stops.')
    expect(carryOnWords(none, 2, 0)).toBe('Carrying on from here skips 2 stops.')
  })

  it('leaves out a side with less than a few metres, and says when it skips nothing', () => {
    expect(THROWN_NONE_M).toBe(5)
    expect(carryOnWords({ ...none, left: 4.9 }, 0, 0)).toBe('Carrying on from here skips no houses and no stops.')
    expect(carryOnWords({ ...none, left: 5 }, 0, 0)).toBe('Carrying on from here skips 10 m of port-side houses.')
  })

  it('says the stops that come up again too, and what carrying on earlier on does to the stops, as a skip back does', () => {
    expect(carryOnWords({ ...none, both: 400 }, 1, 2)).toBe('Carrying on from here skips 400 m of houses on both sides and 1 stop. 2 stops after it will come up again.')
    expect(carryOnWords(null, 0, 3)).toBe('If you carry on from here, 3 stops after it will come up again.')
    expect(carryOnWords(null, 1, 3)).toBe('If you carry on from here, 1 stop before it will count as done and 3 stops after it will come up again.')
    expect(carryOnWords(null, 0, 0)).toBe('Carrying on from here changes no stops.')
  })

  it('names a side as Port or Starboard, never Left or Right', () => {
    expect(carryOnWords({ left: 100, right: 100, both: 0 }, 0, 0)).not.toMatch(/\b(left|right|Left|Right)\b/)
  })

  it('names a bundle drop not done that it leaves behind in the part in between, which stays to do, rather than say there is nothing there', () => {
    // (Before, a part with nothing but a bundle drop to do was said to skip no houses and no stops, and nothing more.)
    expect(carryOnWords(none, 0, 0, ['M'])).toBe('Carrying on from here skips no houses and no stops (bundle drop M stays to do).')
    expect(carryOnWords({ ...none, left: 683 }, 1, 0, ['M'])).toBe('Carrying on from here skips 680 m of port-side houses and 1 stop (bundle drop M stays to do).')
    expect(carryOnWords(none, 0, 0, [null])).toBe('Carrying on from here skips no houses and no stops (a bundle drop in between stays to do).')
    expect(carryOnWords({ ...none, both: 400 }, 0, 2, ['M', null])).toBe('Carrying on from here skips 400 m of houses on both sides (2 bundle drops in between stay to do). 2 stops after it will come up again.')
    // None left behind, or coming back earlier on, where the part in between is driven again: nothing is said of the bundles.
    expect(carryOnWords(none, 0, 0, [])).toBe('Carrying on from here skips no houses and no stops.')
    expect(carryOnWords(null, 0, 0, ['M'])).toBe('Carrying on from here changes no stops.')
  })
})

describe('the thrown street between two places', () => {
  // Straight north, 100 m between points: port from 0, transit from 300 m, starboard from 600 m, both from 800 m, to 1,000 m.
  const xy: XY[] = Array.from({ length: 11 }, (_, i) => [0, i * 100])
  const track = trackOf(xy)
  const sideChanges: SideChange[] = [
    { idx: 0, side: 'left' },
    { idx: 3, side: 'transit' },
    { idx: 6, side: 'right' },
    { idx: 8, side: 'both' },
  ]
  const route: Pick<Route, 'sideChanges'> = { sideChanges }
  const near = (a: number, b: number) => Object.values(thrownBetween(route, track.cum, a, b)).map(Math.round)

  it('counts the metres of each side between the two places, either way round, transit as none', () => {
    expect(near(100, 900)).toEqual([200, 200, 100])
    expect(near(900, 100)).toEqual([200, 200, 100])
    expect(near(350, 550)).toEqual([0, 0, 0])
    expect(near(250, 650)).toEqual([50, 50, 0])
    expect(near(-50, 50)).toEqual([50, 0, 0])
    expect(near(Number.NaN, 500)).toEqual([0, 0, 0])
  })
})

describe('the way the route runs', () => {
  it('takes the way over a stretch of route, so that a bend of a few metres counts for little', () => {
    const track = trackOf([[0, 0], [0, 100], [3, 110], [3, 300]])
    expect(Math.round(routeWay(track, 75, 100)!)).toBe(0)
    expect(Math.round(routeWay(track, 95, 120)!)).toBeLessThan(10)
    expect(routeWay(track, -100, -75)).toBeNull()
  })
})

describe('back on the pass the route was left on, by the ground', () => {
  // A street driven twice the same way: north to 600 m, round a block to the west and back to the start, and north again (from about 1,600 m).
  const track = trackOf([[0, 0], [0, 600], [-200, 600], [-200, 0], [0, 0], [0, 900]])
  const second = 600 + 200 + 600 + 200
  const LEFT: LeftAt = { along: 300, furthest: 310, at: spot([0, 300]) }
  const fix = (xy: XY, over: Partial<Parameters<typeof onPassLeft>[2]> = {}) => ({ at: spot(xy), accuracy: 8, speed: 10, heading: 0, gap: 3, ...over })

  it('is where along the pass left the phone is, within 150 m along it of the place left, heading its way', () => {
    expect(onPassLeft(track, LEFT, fix([4, 360]))).toBeCloseTo(360, 0)
    expect(onPassLeft(track, LEFT, fix([-4, 160]))).toBeCloseTo(160, 0)
    expect(onPassLeft(track, LEFT, fix([4, 445]))).toBeCloseTo(445, 0)
    expect(onPassLeft(track, LEFT, fix([4, 470]))).toBeNull()
    expect(REJOIN_NEAR_M).toBe(150)
  })

  it('wants the phone heading within 60 degrees of the way the pass runs, and going', () => {
    expect(BACK_HEADING_DEG).toBe(60)
    expect(onPassLeft(track, LEFT, fix([4, 360], { heading: 59 }))).not.toBeNull()
    expect(onPassLeft(track, LEFT, fix([4, 360], { heading: 61 }))).toBeNull()
    expect(onPassLeft(track, LEFT, fix([4, 360], { heading: 180 }))).toBeNull()
    expect(onPassLeft(track, LEFT, fix([4, 360], { heading: null }))).toBeNull()
    expect(onPassLeft(track, LEFT, fix([4, 360], { speed: 1 }))).toBeNull()
    expect(onPassLeft(track, LEFT, fix([4, 360], { speed: null }))).not.toBeNull()
  })

  it('wants a fix good enough to move the tracker on, within 40 m of the pass', () => {
    expect(onPassLeft(track, LEFT, fix([4, 360], { accuracy: 25 }))).not.toBeNull()
    expect(onPassLeft(track, LEFT, fix([4, 360], { accuracy: 26 }))).toBeNull()
    expect(onPassLeft(track, LEFT, fix([39, 360], { gap: 39 }))).not.toBeNull()
    expect(onPassLeft(track, LEFT, fix([41, 360], { gap: 41 }))).toBeNull()
  })

  it('is not, for a phone further from the pass left than from the place the tracker has it, by more than 10 m', () => {
    // As a car going on along the street past a court whose mouth it left: nearer the street than the mouth.
    expect(onPassLeft(track, LEFT, fix([25, 360], { gap: 15 }))).not.toBeNull()
    expect(onPassLeft(track, LEFT, fix([25, 360], { gap: 14 }))).toBeNull()
  })

  it('is not past the end of a stretch of the pass by more than 10 m, as the street on past a court is not the way in to it', () => {
    // A court to the east at 300 m: the car goes on north past its mouth, 25 m. The street before the mouth runs its way; the court across it.
    const court = trackOf([[0, 0], [0, 300], [200, 300], [200, 306], [0, 306], [0, 900]])
    const atMouth: LeftAt = { along: 300, furthest: 300, at: spot([0, 300]) }
    expect(onPassLeft(court, atMouth, fix([0, 325], { gap: 40 }))).toBeNull()
    expect(onPassLeft(court, atMouth, fix([0, 309], { gap: 40 }))).not.toBeNull()
  })

  it('is the place on the pass left, though the second pass of the street is just as near', () => {
    const along = onPassLeft(track, LEFT, fix([0, 380]))!
    expect(along).toBeCloseTo(380, 0)
    expect(along).toBeLessThan(second)
  })

  it('is the pass left where the tracker has the phone on the same street driven again the same way: the ground cannot choose, and the place left does', () => {
    expect(onPassLeft(track, LEFT, fix([0, 380]), second + 380)).toBeCloseTo(380, 0)
    // Or on a pass that runs the other way (the block's far side, running south, here).
    expect(onPassLeft(track, LEFT, fix([0, 380]), 600 + 200 + 300)).toBeCloseTo(380, 0)
  })

  it('is not where the tracker has the phone on other ground running its way: the tracker stands', () => {
    // A later street 30 m east of the pass left, running north as well, that the tracker has the phone on (3,070 m along): the phone is between them.
    const beside = trackOf([[0, 0], [0, 600], [30, 600], [30, 1200], [60, 1200], [60, -100], [30, -100], [30, 900]])
    const later = 600 + 30 + 600 + 30 + 1300 + 30 + 480
    expect(onPassLeft(beside, LEFT, fix([12, 380], { gap: 18 }))).toBeCloseTo(380, 0)
    expect(onPassLeft(beside, LEFT, fix([12, 380], { gap: 18 }), later)).toBeNull()
  })

  it('is the pass left where the tracker has the phone on the way back of the same street, running the other way', () => {
    // North to 600 m and back down the same street: the phone heading north at 380 m, which the tracker has on the way back (820 m).
    const outBack = trackOf([[0, 0], [0, 600], [6, 600], [6, 0]])
    expect(onPassLeft(outBack, LEFT, fix([3, 380], { gap: 3 }), 826)).toBeCloseTo(380, 0)
    expect(onPassLeft(outBack, LEFT, fix([3, 380], { gap: 3, heading: 180 }), 826)).toBeNull()
  })

  it('is not, for a car turning at a junction that the pass left also uses, on a later pass that turns there too', () => {
    // North up x = 0 to 400 m and east (the pass left, at 350 m), round a block and back down x = 0 from 800 m to the junction at 400 m, then off
    // to the south-east. The car on the later pass turns there: partway round, near the pass left and heading nearly its way east.
    for (const ang of [110, 120, 135]) {
      const r = (ang * Math.PI) / 180
      const se: XY = [Math.round(400 * Math.sin(r)), Math.round(400 + 400 * Math.cos(r))]
      const junction = trackOf([[0, 0], [0, 400], [400, 400], [400, 800], [0, 800], [0, 400], se])
      const left: LeftAt = { along: 350, furthest: 350, at: spot([0, 350]) }
      const later = 400 + 400 + 400 + 400 + 400
      for (const d of [5, 10, 20, 30]) {
        const at: XY = [d * Math.sin(r), 400 + d * Math.cos(r)]
        expect(onPassLeft(junction, left, fix(at, { heading: ang, gap: 2 }), later + d), `${ang} deg, ${d} m`).toBeNull()
      }
    }
  })

  it('takes the way the route runs over 20 m either side, as well as the stretch: a corner of the pass left does not count', () => {
    expect(PASS_WAY_M).toBe(20)
    // A court to the east at 300 m, the car going on north past its mouth: within 25 m of the corner, but not of a stretch running its way.
    const court = trackOf([[0, 0], [0, 300], [200, 300], [200, 306], [0, 306], [0, 900]])
    const atMouth: LeftAt = { along: 300, furthest: 300, at: spot([0, 300]) }
    expect(onPassLeft(court, atMouth, fix([0, 325], { gap: 40 }))).toBeNull()
  })
})

describe('the machine, told of the pass left by the ground', () => {
  const HERE = spot([0, 0])
  const LEFT: LeftAt = { along: 300, furthest: 310, at: spot([0, 300]) }
  const state = (phase: OffPhase, over: Partial<OffState> = {}): OffState => ({ ...startOffRoute, phase, left: LEFT, ...over })
  /** A fix the tracker has on the second pass of the street (1,900 m along), which the ground puts on the pass left at `pass`. */
  const otherPass = (time: number, pass: number | null = 320, over: Partial<RouteFix> = {}): RouteFix => ({
    time,
    at: spot([0, pass ?? 320]),
    accuracy: 8,
    speed: 10,
    gap: 3,
    along: 1900,
    furthest: 1900,
    lost: false,
    passLeft: pass,
    ...over,
  })

  it('is back, off the route, after two such fixes, at the place on the pass left', () => {
    const off = state('off', { remindedAt: 0, remindedFrom: HERE })
    const one = stepOffRoute(off, otherPass(1000))
    expect(one.event).toBeNull()
    const two = stepOffRoute(one.state, otherPass(2000, 330))
    expect(two.event).toBe('back')
    expect(two.state).toMatchObject({ phase: 'on', left: { along: 330, furthest: 330, at: spot([0, 330]) } })
    // Without the ground's word, it is somewhere else: not back.
    const away = stepOffRoute(stepOffRoute(off, otherPass(1000, null)).state, otherPass(2000, null))
    expect(away.event).toBeNull()
  })

  it('is back from back on the route somewhere else, or being taken back, after two such fixes in a row, not one', () => {
    const rejoined = state('rejoined', { rejoin: { along: 1900, furthest: 1900, at: spot([0, 400]), time: 0 } })
    const one = stepOffRoute(rejoined, otherPass(1000))
    expect(one.event).toBeNull()
    expect(one.state.passRun).toBe(1)
    expect(stepOffRoute(one.state, otherPass(2000, 330)).event).toBe('back')
    // A fix the ground does not put there between them starts the count again.
    const broken = play(rejoined, [otherPass(1000), otherPass(1500, null), otherPass(2000)])
    expect(broken.said).toEqual([])
    expect(broken.state.passRun).toBe(1)
    expect(play(rejoined, [otherPass(1000, null), otherPass(2000, null)]).said).toEqual([])
    const returning = state('returning')
    expect(stepOffRoute(returning, otherPass(1000)).event).toBeNull()
    expect(play(returning, [otherPass(1000), otherPass(2000)]).said).toEqual(['back'])
  })

  it('forgets a jump it was holding back, and follows the pass left, without a word, at the second such fix', () => {
    const holding = state('on', { near: 3, nearFrom: spot([0, 280]) })
    const one = stepOffRoute(holding, otherPass(1000))
    expect(one.state).toMatchObject({ phase: 'on', left: LEFT, near: 4, passRun: 1 })
    const r = stepOffRoute(one.state, otherPass(2000))
    expect(r.event).toBeNull()
    expect(r.state).toMatchObject({ phase: 'on', left: { along: 320 }, near: 0, away: false })
    expect(r.state).not.toHaveProperty('passRun')
  })

  it('does not go by it after a shaky rejoining, whose place left is the one likelier wrong', () => {
    const shaky = state('rejoined', { rejoin: { along: 1900, furthest: 1900, at: spot([0, 400]), time: 0, shaky: true } })
    const r = play(shaky, [otherPass(1000), otherPass(2000), otherPass(3000)])
    expect(r.said).toEqual([])
    expect(r.state.phase).toBe('rejoined')
    expect(r.state).not.toHaveProperty('passRun')
    expect(play(takeMeBack(shaky), [otherPass(1000), otherPass(2000)]).said).toEqual([])
  })

  it('does not go by it off the route again from waiting after a shaky rejoining, nor from being taken back from one, with that place left still', () => {
    /** Three fixes far from the route, and four seconds: off again. */
    const away = [otherPass(10_000, null, { gap: 80 }), otherPass(12_000, null, { gap: 80 }), otherPass(14_000, null, { gap: 80 })]
    const rejoin = { along: 1900, furthest: 1900, at: spot([0, 400]), time: 0 }
    for (const from of [state('rejoined', { rejoin: { ...rejoin, shaky: true } }), takeMeBack(state('rejoined', { rejoin: { ...rejoin, shaky: true } }))]) {
      const off = play(from, away)
      expect(off.said, from.phase).toEqual(['went-off'])
      const r = play(off.state, [otherPass(20_000), otherPass(21_000), otherPass(22_000)])
      expect(r.said, from.phase).toEqual([])
      expect(r.state.phase, from.phase).toBe('off')
      expect(r.state, from.phase).not.toHaveProperty('passRun')
    }
    // After a rejoining that was not shaky it does, as off the route from anywhere else.
    for (const from of [state('rejoined', { rejoin }), takeMeBack(state('rejoined', { rejoin }))]) {
      const off = play(from, away)
      expect(play(off.state, [otherPass(20_000), otherPass(21_000)]).said, from.phase).toEqual(['back'])
    }
  })

  it('is not told of it on the route with no jump held, nor for a fix far from the route, nor one that says too little', () => {
    // On the route, the jump to the second pass is held back as any is (it may be the driver's own), not put on the pass left.
    const on = state('on')
    expect(stepOffRoute(on, otherPass(1000)).state).toMatchObject({ left: LEFT, near: 1 })
    const off = state('off', { near: 1, nearFrom: spot([0, 300]), remindedAt: 0 })
    expect(stepOffRoute(off, otherPass(2000, 320, { gap: 80 })).event).toBeNull()
    expect(stepOffRoute(off, otherPass(2000, 320, { accuracy: 45 })).state).toBe(off)
  })
})

describe('the banner back on the route somewhere else', () => {
  const noop = () => undefined
  /** The words the banner shows, without its tags. */
  const shown = (props: Partial<Parameters<typeof OffRouteBanner>[0]>) =>
    renderToStaticMarkup(createElement(OffRouteBanner, { phase: 'rejoined', moved: 680, leftAt: 300, nowAt: 980, onCarryOn: noop, onTakeBack: noop, ...props })).replace(/<[^>]*>/g, ' ')

  it('says what carrying on skips, and that it waits for a tap, after a real wrong turn', () => {
    const text = shown({ effect: 'Carrying on from here skips 680 m of port-side houses and 1 stop.' })
    expect(text).toContain('You left it at 300 m and are now at 980 m. Carrying on from here skips 680 m of port-side houses and 1 stop.')
    expect(text).toContain('Tap Carry on from here to skip the part in between.')
    expect(text).not.toContain('GPS')
    expect(shown({ moved: -400 })).toContain('Tap Carry on from here to drive the part in between again.')
  })

  it('says, after a shaky rejoining, that the phone lost GPS or had a poor signal just before, and to tap if the part in between was driven', () => {
    const text = shown({ shaky: true, effect: 'Carrying on from here skips 680 m of port-side houses and 1 stop.' })
    expect(text).toContain('Carrying on from here skips 680 m of port-side houses and 1 stop.')
    expect(text).toContain('The phone lost GPS, or had a poor signal, just before. If you drove the part in between, tap Carry on from here.')
    expect(text).not.toContain('Tap Carry on from here to skip')
    // Coming back earlier on, the part in between is the one carrying on would drive again.
    expect(shown({ shaky: true, moved: -400 })).toContain('The phone lost GPS, or had a poor signal, just before. If you have not driven the part in between yet, tap Carry on from here.')
  })

  it('never says it will carry on by itself, shaky or not, and keeps both buttons', () => {
    for (const shaky of [false, true]) {
      for (const moved of [680, -400]) {
        const text = shown({ shaky, moved })
        expect(text).not.toMatch(/by itself|Left alone|minute/)
        expect(text).toContain('Carry on from here')
        expect(text).toContain('Take me back')
      }
    }
  })
})

describe('the numbers for a shaky rejoining, and for the reminders while waiting', () => {
  it('are a dark spell within 4 minutes, or a run of 3 poor fixes within 20 seconds that ended within 90, or lost for no more than 3 fixes in a row while off', () => {
    expect([SHAKY_DARK_SECONDS, SHAKY_POOR_SECONDS, POOR_RUN_FIXES, POOR_RUN_SECONDS, TRACKED_GAP_FIXES]).toEqual([240, 90, 3, 20, 3])
    expect(haversine(spot([0, 0]), spot([0, 100]))).toBeCloseTo(100, 0)
  })

  it('are every 30 seconds three times, then every 3 minutes', () => {
    expect([REMIND_BACK_TIMES, REMIND_LATER_SECONDS]).toEqual([3, 180])
  })
})
