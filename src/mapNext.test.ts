import { describe, expect, it } from 'vitest'
import { bearing, haversine, pathLength } from './geo'
import {
  CHEVRON_EVERY_M,
  CHEVRON_OVER_M,
  chevronsBetween,
  drawnPlace,
  endBearing,
  headingAgrees,
  heldPlace,
  keptPlace,
  mapDrivenM,
  NEXT_AHEAD_M,
  NEXT_HEADING_MIN_MPS,
  nextAnchor,
  nextPart,
  nextWindow,
  piecesBetween,
  TURN_LEAD_M,
  turnPieces,
} from './mapNext'
import { PASS_OFFSET_M, passViews } from './passes'
import { drawnStretches } from './playback'
import { makeTrack } from './progress'
import type { Pt, Route } from './types'

/*
 * The bold line of the next part of the route, worked out on made-up routes: where it runs, which parts of the drawn lines it covers (on a road driven
 * twice, the pass it belongs to, drawn beside the other), its chevrons, the turn drawn big, and where it starts on the round.
 */

// A place in Sydney, so the maths is checked away from the equator and the prime meridian.
const ORIGIN = { lat: -33.87, lng: 151.2 }
const M_PER_DEG = (6371000 * Math.PI) / 180
const spot = (x: number, y: number): Pt => ({ lat: ORIGIN.lat + y / M_PER_DEG, lng: ORIGIN.lng + x / (M_PER_DEG * Math.cos((ORIGIN.lat * Math.PI) / 180)) })
/** How far east and north of the origin a point is, in metres. */
const xy = (p: Pt): [number, number] => [(p.lng - ORIGIN.lng) * M_PER_DEG * Math.cos((ORIGIN.lat * Math.PI) / 180), (p.lat - ORIGIN.lat) * M_PER_DEG]

/** Up a street 400 m on the port side and back down it on the starboard side: 800 m, with the way back drawn beside the way up. */
const OUT_AND_BACK: Route = {
  points: [...[0, 100, 200, 300, 400].map((y) => spot(0, y)), ...[300, 200, 100, 0].map((y) => spot(0, y))],
  sideChanges: [
    { idx: 0, side: 'left' },
    { idx: 4, side: 'right' },
  ],
  stops: [],
}
const views = passViews(OUT_AND_BACK)
const drawn = drawnStretches(views)

/** Which section each part is on, and from where to where along the route, to the centimetre (the route's own distances are added up, not exact). */
const spans = (pieces: readonly { line: number; fromM: number; toM: number }[]) => pieces.map((p) => [p.line, Math.round(p.fromM * 100) / 100, Math.round(p.toM * 100) / 100])

describe('where the bold line runs', () => {
  it('starts at the place given, rounded down to 10 m, and runs on 300 m', () => {
    expect(nextWindow(123.7, 800)).toEqual({ fromM: 120, toM: 120 + NEXT_AHEAD_M })
    expect(nextWindow(129.99, 800)).toEqual({ fromM: 120, toM: 420 })
    expect(nextWindow(130, 800)).toEqual({ fromM: 130, toM: 430 })
  })

  it('stops at the end of the route, and is nothing there or past it', () => {
    expect(nextWindow(700, 800)).toEqual({ fromM: 700, toM: 800 })
    expect(nextWindow(795, 800)).toEqual({ fromM: 790, toM: 800 })
    expect(nextWindow(800, 800)).toBeNull()
    expect(nextWindow(950, 800)).toBeNull()
    // A route whose length comes out a hair over a whole 10 m leaves nothing past it to draw.
    expect(nextWindow(800, 800.0000004)).toBeNull()
  })

  it('starts at the start of the route for a place before it, and is nothing with no place, or a place that is not a number', () => {
    expect(nextWindow(-40, 800)).toEqual({ fromM: 0, toM: 300 })
    for (const anchor of [null, undefined, Number.NaN, Infinity]) expect(nextWindow(anchor, 800)).toBeNull()
    expect(nextWindow(100, 0)).toBeNull()
  })
})

describe('the parts of the drawn lines it covers', () => {
  it('is on the pass the place belongs to, drawn beside the other on a road driven twice', () => {
    // From 350 m: the last 50 m of the way up, then 250 m of the way back, which is drawn 12 m to its side (to the right going down, so the west).
    const part = nextPart(drawn, 355)!
    expect([part.fromM, part.toM]).toEqual([350, 650])
    expect(spans(part.pieces)).toEqual([
      [0, 350, 400],
      [1, 400, 650],
    ])
    const [up, back] = part.pieces
    for (const p of up.points) expect(Math.abs(xy(p)[0])).toBeLessThan(0.01)
    for (const p of back.points) expect(xy(p)[0]).toBeCloseTo(-PASS_OFFSET_M, 0)
    expect(pathLength(up.points)).toBeCloseTo(50, 0)
    expect(pathLength(back.points)).toBeCloseTo(250, 0)
    // From where it is to where it is, with the points of the line between kept.
    expect(xy(up.points[0])[1]).toBeCloseTo(350, 1)
    expect(xy(back.points.at(-1)!)[1]).toBeCloseTo(150, 0)
    expect(back.points.length).toBeGreaterThan(2)
  })

  it('is only as far as the route goes', () => {
    const part = nextPart(drawn, 704)!
    expect(spans(part.pieces)).toEqual([[1, 700, 800]])
    expect(pathLength(part.pieces[0].points)).toBeCloseTo(100, 0)
    expect(nextPart(drawn, 800)).toBeNull()
    expect(nextPart([], 100)).toBeNull()
  })

  it('leaves out a section the stretch only touches at its end', () => {
    expect(piecesBetween(drawn, 100, 400).map((p) => p.line)).toEqual([0])
    expect(piecesBetween(drawn, 400, 500).map((p) => p.line)).toEqual([1])
    expect(piecesBetween(drawn, 500, 500)).toEqual([])
  })
})

describe('the chevrons along it', () => {
  it('are every 30 m along the route, pointing the way it goes, on the pass it is', () => {
    const chevrons = chevronsBetween(drawn, 350, 650)
    expect(chevrons.map((c) => c.routeM)).toEqual([360, 390, 420, 450, 480, 510, 540, 570, 600, 630])
    expect(chevrons.map((c) => c.key)).toEqual(chevrons.map((c) => c.routeM / CHEVRON_EVERY_M))
    for (const c of chevrons) {
      const [x, y] = xy(c.pos)
      if (c.routeM < 400) {
        expect([Math.abs(x) < 0.01, Math.round(y), Math.round(c.bearing) % 360]).toEqual([true, c.routeM, 0])
      } else {
        expect(x).toBeCloseTo(-PASS_OFFSET_M, 0)
        expect(y).toBeCloseTo(800 - c.routeM, 0)
        expect(Math.round(c.bearing)).toBe(180)
      }
    }
  })

  it('stay where they are as the line moves on 10 m: one goes at its start and one comes at its end, now and then', () => {
    const before = chevronsBetween(drawn, 350, 650)
    const after = chevronsBetween(drawn, 360, 660)
    expect(after.map((c) => c.key)).toEqual([...before.map((c) => c.key)])
    const later = chevronsBetween(drawn, 370, 670)
    expect(later.map((c) => c.routeM)).toEqual([390, 420, 450, 480, 510, 540, 570, 600, 630, 660])
    const same = new Map(before.map((c) => [c.key, c]))
    for (const c of later) if (same.has(c.key)) expect(c).toEqual(same.get(c.key))
  })
})

describe('the chevrons in a court driven in and back out in one section, drawn as one line', () => {
  // North 400 m, into a court 100 m east and back out, then on north 300 m: all on the port side, so all one section and one line.
  const court = drawnStretches(
    passViews({
      points: [spot(0, 0), spot(0, 400), spot(100, 400), spot(0, 400), spot(0, 700)],
      sideChanges: [{ idx: 0, side: 'left' }],
      stops: [],
    }),
  )
  /** The chevrons in the court, as [how far east, the way they point to the nearest 10 degrees]. */
  const inCourt = (chevrons: ReturnType<typeof chevronsBetween>) =>
    chevrons.filter((c) => c.routeM > 400 && c.routeM < 600).map((c) => [Math.round(xy(c.pos)[0]), (Math.round(c.bearing / 10) * 10) % 360])

  it('is one line, both ways over the same street', () => {
    expect(court).toHaveLength(1)
  })

  it('points only the way in while the line runs in and back out, not in, out, in, out every 10 m', () => {
    const chevrons = chevronsBetween(court, 380, 680)
    expect(inCourt(chevrons)).toEqual([
      [20, 90],
      [50, 90],
      [80, 90],
    ])
    // Up the street before and after it, as ever (the one 10 m short of the court leaning into the corner a little, as the route's own arrows do).
    const street = chevrons.filter((c) => c.routeM < 400 || c.routeM > 600)
    expect(street.map((c) => c.routeM)).toEqual([390, 630, 660])
    for (const c of street) expect(Math.min(c.bearing, 360 - c.bearing)).toBeLessThan(30)
  })

  it('points the way out once you are on it', () => {
    expect(inCourt(chevronsBetween(court, 520, 700))).toEqual([
      [60, 270],
      [30, 270],
    ])
  })

  it('never has one pointing back out within a spacing of you, on your way in', () => {
    for (let from = 400; from < 500; from += 10) {
      const x = from - 400
      for (const [east, way] of inCourt(chevronsBetween(court, from, from + 300))) if (way === 270) expect(Math.abs(east - x)).toBeGreaterThanOrEqual(CHEVRON_EVERY_M)
    }
  })

  it('leaves the chevrons of a pass drawn beside the other alone, as that is a line of its own', () => {
    expect(CHEVRON_OVER_M).toBeLessThan(PASS_OFFSET_M)
    // On the way up and back of OUT_AND_BACK, the way back drawn 12 m beside it, every one stays (see above).
    expect(chevronsBetween(drawn, 350, 650)).toHaveLength(10)
  })
})

describe('the turn the card shows, drawn big', () => {
  it('runs from 30 m before its swing to 30 m after, across sections, on the passes as drawn, with its arrowhead pointing on', () => {
    // The U-turn at the top: its swing is at 400 m.
    const pieces = turnPieces(drawn, { from: 398, to: 402 })
    expect(spans(pieces)).toEqual([
      [0, 398 - TURN_LEAD_M, 400],
      [1, 400, 402 + TURN_LEAD_M],
    ])
    const last = pieces[1].points
    expect(xy(last.at(-1)!)[0]).toBeCloseTo(-PASS_OFFSET_M, 0)
    expect(Math.round(endBearing(last)!)).toBe(180)
  })

  it('stays within the route at either end', () => {
    expect(turnPieces(drawn, { from: 10, to: 20 })[0].fromM).toBe(0)
    expect(turnPieces(drawn, { from: 780, to: 790 }).at(-1)!.toM).toBeCloseTo(800, 6)
  })

  it('has no way to point for a line with no length', () => {
    expect(endBearing([])).toBeNull()
    expect(endBearing([spot(0, 0), spot(0, 0)])).toBeNull()
    expect(Math.round(endBearing([spot(0, 0), spot(3, 0)])!)).toBe(90)
  })
})

describe('the place the guide line goes back to', () => {
  it('is on the pass it belongs to, as drawn', () => {
    const [x, y] = xy(drawnPlace(drawn, 600)!)
    expect(x).toBeCloseTo(-PASS_OFFSET_M, 0)
    expect(y).toBeCloseTo(200, 0)
    expect(xy(drawnPlace(drawn, 200)!)[0]).toBeCloseTo(0, 1)
    expect(drawnPlace([], 100)).toBeNull()
  })
})

describe('where the bold line starts on the round', () => {
  const left = { along: 420, furthest: 430, at: spot(0, 400) }
  const here = { along: 900, onTrack: true, agrees: true }

  it('is where the app has you while you follow the route, on it with a good fix and going its way', () => {
    expect(nextAnchor({ phase: 'on', near: 0, left: { ...left, along: 900 } }, here)).toBe(900)
    // Before the first place on the route there is nothing kept, and it is still where the app has you.
    expect(nextAnchor({ phase: 'on', near: 0, left: null }, here)).toBe(900)
  })

  it('is nowhere off the route, with a fix too poor to say, with a heading against the route, or before there is a place', () => {
    expect(nextAnchor({ phase: 'on', near: 0, left }, { ...here, onTrack: false })).toBeNull()
    expect(nextAnchor({ phase: 'on', near: 0, left }, { ...here, agrees: false })).toBeNull()
    expect(nextAnchor({ phase: 'on', near: 0, left }, null)).toBeNull()
    expect(nextAnchor({ phase: 'on', near: 0, left }, { ...here, along: Number.NaN })).toBeNull()
  })

  it('stays at the place left while a jump along the route is held, and while off the route, being taken back or back on it somewhere else', () => {
    for (const phase of ['off', 'returning', 'rejoined'] as const) {
      expect(nextAnchor({ phase, near: 0, left }, here)).toBe(420)
      expect(nextAnchor({ phase, near: 1, left }, { ...here, onTrack: false, agrees: false })).toBe(420)
    }
    expect(nextAnchor({ phase: 'on', near: 2, left }, here)).toBe(420)
    // Off with nowhere left: nothing to go back to, and not where the app has you either.
    expect(nextAnchor({ phase: 'off', near: 0, left: null }, here)).toBeNull()
  })

  it('keeps the part skipped bright: the map draws as driven no further than you had got at the place left, while that is kept', () => {
    expect(heldPlace({ phase: 'on', near: 0, left })).toBeNull()
    expect(heldPlace({ phase: 'on', near: 1, left })).toBe(left)
    expect(heldPlace({ phase: 'rejoined', near: 0, left })).toBe(left)
    expect(mapDrivenM(1400, heldPlace({ phase: 'rejoined', near: 0, left }))).toBe(430)
    expect(mapDrivenM(1400, heldPlace({ phase: 'on', near: 0, left }))).toBe(1400)
    // Never further than you have got.
    expect(mapDrivenM(300, left)).toBe(300)
  })
})

describe('the place left that the round keeps its map at, from fix to fix', () => {
  const left = { along: 420, furthest: 430, at: spot(0, 400) }
  /** The same place, as offRoute hands it on in a state of its own. */
  const again = () => ({ ...left, at: { ...left.at } })

  it('is none while you follow the route', () => {
    expect(keptPlace(null, { phase: 'on', near: 0, left })).toBeNull()
    expect(keptPlace(null, { phase: 'on', near: 0, left: null })).toBeNull()
  })

  it('is the place left once a jump is held, or off the route, being taken back or back on it somewhere else', () => {
    expect(keptPlace(null, { phase: 'on', near: 1, left })).toBe(left)
    for (const phase of ['off', 'returning', 'rejoined'] as const) expect(keptPlace(null, { phase, near: 0, left })).toBe(left)
  })

  it('stays the same place, the very one, through a fix that offRoute does not count, which starts the jump afresh but keeps the place left', () => {
    const held = keptPlace(null, { phase: 'on', near: 2, left })
    expect(keptPlace(held, { phase: 'on', near: 0, left: again() })).toBe(held)
    expect(keptPlace(held, { phase: 'on', near: 1, left: again() })).toBe(held)
    expect(keptPlace(held, { phase: 'off', near: 0, left: again() })).toBe(held)
    expect(nextAnchor({ phase: 'on', near: 0, left: again() }, { along: 1900, onTrack: true, agrees: true }, held)).toBe(420)
  })

  it('lets go once the route is followed from somewhere new, or the round starts again', () => {
    const held = keptPlace(null, { phase: 'on', near: 2, left })
    expect(keptPlace(held, { phase: 'on', near: 0, left: { ...left, along: 425, at: spot(0, 405) } })).toBeNull()
    expect(keptPlace(held, { phase: 'on', near: 0, left: null })).toBeNull()
    // A jump held again from a new place is that place.
    const moved = { ...left, along: 600, furthest: 600, at: spot(0, 600) }
    expect(keptPlace(held, { phase: 'on', near: 1, left: moved })).toBe(moved)
  })
})

describe("whether the phone's heading agrees with the route", () => {
  // North 200 m, then east 200 m.
  const track = makeTrack([spot(0, 0), spot(0, 100), spot(0, 200), spot(100, 200), spot(200, 200)])

  it('agrees going the way the route runs, or near enough', () => {
    expect(headingAgrees(track, 50, 0, 10)).toBe(true)
    expect(headingAgrees(track, 50, 55, 10)).toBe(true)
    expect(headingAgrees(track, 50, 305, 10)).toBe(true)
  })

  it('does not going back down it, or across it, away from a corner', () => {
    expect(headingAgrees(track, 50, 180, 10)).toBe(false)
    expect(headingAgrees(track, 50, 90, 10)).toBe(false)
    expect(headingAgrees(track, 50, 270, 10)).toBe(false)
    expect(headingAgrees(track, 300, 0, 10)).toBe(false)
  })

  it('agrees either way round a corner, within 20 m of it, so a heading that lags or leads the corner is not against the route', () => {
    expect(headingAgrees(track, 190, 90, 10)).toBe(true)
    expect(headingAgrees(track, 215, 0, 10)).toBe(true)
    expect(headingAgrees(track, 230, 0, 10)).toBe(false)
    // The wrong way at the corner is against both.
    expect(headingAgrees(track, 200, 270, 10)).toBe(false)
  })

  it('is not weighed when the phone cannot say, or says it is going slower than about 7 km/h', () => {
    expect(headingAgrees(track, 50, null, 10)).toBe(true)
    expect(headingAgrees(track, 50, 180, NEXT_HEADING_MIN_MPS - 0.1)).toBe(true)
    expect(headingAgrees(track, 50, 180, NEXT_HEADING_MIN_MPS)).toBe(false)
    // A phone that says nothing of its speed still has its heading weighed.
    expect(headingAgrees(track, 50, 180, null)).toBe(false)
    expect(headingAgrees(makeTrack([spot(0, 0)]), 0, 180, 10)).toBe(true)
  })
})

describe('the made-up route', () => {
  it('is what the tests say it is', () => {
    expect(views.map((v) => [v.side, Math.round(v.startM), Math.round(v.endM), v.repeatOf, v.reversed])).toEqual([
      ['left', 0, 400, null, false],
      ['right', 400, 800, 0, true],
    ])
    expect(Math.round(haversine(views[1].points[0], OUT_AND_BACK.points[4]))).toBe(PASS_OFFSET_M)
    expect(Math.round(bearing(OUT_AND_BACK.points[0], OUT_AND_BACK.points[1]))).toBe(0)
  })
})
