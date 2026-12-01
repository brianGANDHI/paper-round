import { describe, expect, it } from 'vitest'
import { haversine } from './geo'
import {
  clearMiddle,
  fitCover,
  HANDLE_MARGIN,
  HANDLE_MIN_ZOOM,
  handlesInView,
  MID_HANDLE_MIN_M,
  nextSheetSize,
  onSideButtons,
  SHEET_COMPACT_FRAC,
  SHEET_HALF_FRAC,
  SHEET_SIZES,
  sheetCover,
  sheetCoverGuess,
  SIDE_PANEL_MIN_PX,
  SWIPE_PX,
  tapGrows,
  toolHint,
  type SheetSize,
  type ToolState,
  type ViewBox,
} from './setupView'
import type { Pt } from './types'

/*
 * How Setup lays out its map and the panel over it: the panel's three heights and what a swipe or a tap does to it, how much of the map it
 * covers, where the zoom buttons zoom about, which handles are drawn while the route is drawn, and the line on a tool's bar. The places are
 * made up.
 */

describe('the height of the panel', () => {
  it('has three, smallest first, and opens at the middle one in Setup', () => {
    expect(SHEET_SIZES).toEqual(['peek', 'half', 'full'])
  })

  it('goes one up on a swipe up, and stays at the top', () => {
    expect(nextSheetSize('peek', -60)).toBe('half')
    expect(nextSheetSize('half', -60)).toBe('full')
    expect(nextSheetSize('full', -60)).toBe('full')
  })

  it('goes one down on a swipe down, and stays at the bottom', () => {
    expect(nextSheetSize('full', 60)).toBe('half')
    expect(nextSheetSize('half', 60)).toBe('peek')
    expect(nextSheetSize('peek', 60)).toBe('peek')
  })

  it('takes a move of 24 px or less as a tap: peek to half, half to peek, full to half', () => {
    for (const dy of [0, SWIPE_PX, -SWIPE_PX, 10, -10]) {
      expect(nextSheetSize('peek', dy)).toBe('half')
      expect(nextSheetSize('half', dy)).toBe('peek')
      expect(nextSheetSize('full', dy)).toBe('half')
    }
    // Just past it is a swipe.
    expect(nextSheetSize('half', SWIPE_PX + 1)).toBe('peek')
    expect(nextSheetSize('half', -SWIPE_PX - 1)).toBe('full')
    expect(nextSheetSize('full', SWIPE_PX + 1)).toBe('half')
  })

  it('with only medium and tall (choosing where to start), a tap goes from one to the other and a swipe as before', () => {
    const two: SheetSize[] = ['half', 'full']
    expect(nextSheetSize('half', 0, two)).toBe('full')
    expect(nextSheetSize('full', 0, two)).toBe('half')
    expect(nextSheetSize('half', -60, two)).toBe('full')
    expect(nextSheetSize('full', -60, two)).toBe('full')
    expect(nextSheetSize('full', 60, two)).toBe('half')
    expect(nextSheetSize('half', 60, two)).toBe('half')
  })

  it('says whether a tap on the grabber makes it bigger: only from the smallest', () => {
    expect(SHEET_SIZES.map((s) => tapGrows(s))).toEqual([true, false, false])
    expect(tapGrows('half', ['half', 'full'])).toBe(true)
    expect(tapGrows('full', ['half', 'full'])).toBe(false)
  })
})

describe('how much of the map the panel covers', () => {
  it('is from where the panel starts to the bottom of the screen on a phone', () => {
    expect(sheetCover(390, 760, 400)).toBe(360)
    expect(sheetCover(375, 618, 540.4)).toBe(78)
  })

  it('is none where the panel is a column at the side', () => {
    expect(SIDE_PANEL_MIN_PX).toBe(700)
    expect(sheetCover(700, 760, 400)).toBe(0)
    expect(sheetCover(1280, 800, 300)).toBe(0)
    expect(sheetCover(699, 760, 400)).toBe(360)
  })

  it('is none when it cannot be measured', () => {
    expect(sheetCover(390, 0, 0)).toBe(0)
    expect(sheetCover(390, 500, 600)).toBe(0)
    expect(sheetCover(390, Number.NaN, 300)).toBe(0)
  })

  it('is guessed at the medium height before it is measured, and none on a wide screen or one not laid out', () => {
    expect(SHEET_HALF_FRAC).toBe(0.52)
    expect(sheetCoverGuess(390, 760)).toBe(395)
    expect(sheetCoverGuess(1024, 768)).toBe(0)
    expect(sheetCoverGuess(0, 0)).toBe(0)
  })

  it("is guessed at the shorter height of a tool's panel while a tool is in use", () => {
    expect(SHEET_COMPACT_FRAC).toBe(0.44)
    expect(sheetCoverGuess(390, 760, true)).toBe(334)
    expect(sheetCoverGuess(1024, 768, true)).toBe(0)
  })
})

describe('what fitting and centring keep clear', () => {
  it('is what the panel covers, at peek and at half', () => {
    expect(fitCover('peek', 90, 390, 760)).toBe(90)
    expect(fitCover('half', 395, 390, 760)).toBe(395)
    expect(fitCover('half', 334, 390, 760, true)).toBe(334)
  })

  it('is no more than at half with the panel at full height, so what is shown is placed for when it comes down, not fitted to a strip', () => {
    expect(fitCover('full', 680, 390, 760)).toBe(395)
    expect(fitCover('full', 680, 390, 760, true)).toBe(334)
    // A panel whose list is short is short at full height too, and that is what it covers.
    expect(fitCover('full', 300, 390, 760)).toBe(300)
  })

  it('is none on a wide screen, at any height', () => {
    expect(fitCover('full', 0, 1024, 768)).toBe(0)
    expect(fitCover('half', 0, 1024, 768)).toBe(0)
  })
})

describe('a tap on a stretch in the Throw Side list', () => {
  /** Something tapped, inside the side buttons or not. */
  const tapped = (inSideButtons: boolean) => ({ closest: (selector: string) => (inSideButtons && selector === '.segmented' ? {} : null) })

  it('is on its side buttons when it lands inside them', () => {
    expect(onSideButtons(tapped(true) as unknown as EventTarget)).toBe(true)
  })

  it('is on the card anywhere else, or when what it landed on is not known', () => {
    expect(onSideButtons(tapped(false) as unknown as EventTarget)).toBe(false)
    expect(onSideButtons(null)).toBe(false)
    expect(onSideButtons({} as EventTarget)).toBe(false)
  })
})

describe('where the zoom buttons zoom about', () => {
  it('is the middle of the part of the map the panel leaves clear', () => {
    expect(clearMiddle(390, 760, 360)).toEqual({ x: 195, y: 200 })
    expect(clearMiddle(375, 618, 78)).toEqual({ x: 188, y: 270 })
  })

  it('is the middle of the map with nothing over it', () => {
    expect(clearMiddle(390, 760, 0)).toEqual({ x: 195, y: 380 })
  })

  it('stays on the map whatever it is told', () => {
    expect(clearMiddle(390, 760, 2000)).toEqual({ x: 195, y: 0 })
    expect(clearMiddle(390, 760, -50)).toEqual({ x: 195, y: 380 })
    expect(clearMiddle(Number.NaN, 760, Number.NaN)).toEqual({ x: 0, y: 380 })
  })
})

describe('the handles on the route while it is drawn', () => {
  // A made-up road running north, a point every 40 m for 4 km.
  const LAT = -30
  const north = (m: number): Pt => ({ lat: LAT + m / 111_320, lng: 150 })
  const road = Array.from({ length: 101 }, (_, k) => north(40 * k))
  // The screen shows the road from 1 km to 2 km along it, and a little either side.
  const view: ViewBox = { south: north(1000).lat, north: north(2000).lat, west: 149.995, east: 150.005 }

  it('are none zoomed out further than 16', () => {
    expect(HANDLE_MIN_ZOOM).toBe(16)
    expect(handlesInView(road, 15, view)).toBeNull()
    expect(handlesInView(road, 15.9, view)).toBeNull()
    expect(handlesInView(road, Number.NaN, view)).toBeNull()
    expect(handlesInView(road, 16, view)).not.toBeNull()
    expect(handlesInView(road, 19, view)).not.toBeNull()
  })

  it('are only on the points on the screen and a quarter of it past each edge', () => {
    expect(HANDLE_MARGIN).toBe(0.25)
    const shown = handlesInView(road, 17, view)!
    // 1 km of screen and 250 m past each end: 750 m to 2250 m, the points at 760 m to 2240 m.
    expect(shown.points[0]).toBe(19)
    expect(shown.points.at(-1)).toBe(56)
    expect(shown.points).toEqual(Array.from({ length: 38 }, (_, k) => 19 + k))
  })

  it('have a + by where the middle of each stretch is, the stretch 30 m or longer', () => {
    expect(MID_HANDLE_MIN_M).toBe(30)
    const shown = handlesInView(road, 17, view)!
    // The stretch from 720 m to 760 m has its middle at 740 m, past the margin, and the one from 760 m to 800 m at 780 m, in it; at the
    // other end the one from 2200 m to 2240 m is in it (2220 m) and the one from 2240 m to 2280 m past it (2260 m).
    expect(shown.mids[0]).toBe(19)
    expect(shown.mids.at(-1)).toBe(55)
    expect(shown.mids).toEqual(Array.from({ length: 37 }, (_, k) => 19 + k))
  })

  it('have no + on a stretch too short for one, but its points still have handles', () => {
    const short = [north(1500), north(1520), north(1600)]
    expect(haversine(short[0], short[1])).toBeLessThan(MID_HANDLE_MIN_M)
    expect(handlesInView(short, 17, view)).toEqual({ points: [0, 1, 2], mids: [1] })
  })

  it('are none off to the side of the screen, and none with no points', () => {
    const away = road.map((p) => ({ lat: p.lat, lng: 150.05 }))
    expect(handlesInView(away, 17, view)).toEqual({ points: [], mids: [] })
    expect(handlesInView([], 17, view)).toEqual({ points: [], mids: [] })
  })
})

describe('the line on the bar of a tool', () => {
  const state = (s: Partial<ToolState> = {}): ToolState => ({ points: 12, handles: true, finding: false, paintStarted: false, ...s })

  it('says to tap the map while drawing, to zoom in when the points cannot be moved, and that a road is being found', () => {
    expect(toolHint('draw', state())).toBe('Tap the map to add points')
    expect(toolHint('draw', state({ handles: false }))).toBe('Zoom in to move points')
    expect(toolHint('draw', state({ handles: false, points: 0 }))).toBe('Tap the map to add points')
    expect(toolHint('draw', state({ finding: true }))).toBe('Finding the road…')
  })

  it('says where to tap for each end of the part painted', () => {
    expect(toolHint('paint', state())).toBe('Tap the route where it starts')
    expect(toolHint('paint', state({ paintStarted: true }))).toBe('Now tap the route where it ends')
  })

  it('says to tap the map for a stop, and the route for a named section', () => {
    expect(toolHint('place', state())).toBe('Tap the map to place the stop')
    expect(toolHint('split', state())).toBe('Tap the route where the section starts')
  })

  it('says nothing with no tool, and never calls a stretch a section or a side Left or Right', () => {
    expect(toolHint('none', state())).toBe('')
    for (const tool of ['draw', 'paint', 'place'] as const) {
      for (const s of [state(), state({ handles: false }), state({ paintStarted: true }), state({ finding: true })]) {
        expect(toolHint(tool, s)).not.toMatch(/\bsections?\b|\b(Left|Right)\b/i)
      }
    }
  })
})
