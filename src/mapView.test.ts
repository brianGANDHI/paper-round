import { createRequire } from 'node:module'
import type { DivIcon } from 'leaflet'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GUIDE_COLOR, GUIDE_LINE, LINE_PANES, NAV_DARK, NEXT_LINE, NEXT_MARK_PANE, SIDE_COLOR, TURN_LINE, lineStyle } from './colors'
import { PASS_OFFSET_M } from './passes'
import type { Pt, Route } from './types'

/*
 * The map as an overview, such as Optimise Route's results, against the round's own map: what it is made with and what it draws. Nothing is mounted (the
 * tests have no page): react-leaflet's parts are stood in for by ones that keep what they were given and draw what is inside them, and the map is
 * rendered as markup, where no effect runs, so all that is seen is what it would be told to draw. Leaflet is the real one, loaded under a few of a
 * browser's globals as in mapOverview.test.ts, so the round's options can be held against Leaflet's own. The route is made up.
 */
const parts = vi.hoisted(() => ({ made: [] as { kind: string; props: Record<string, unknown> }[] }))
vi.mock('react-leaflet', async () => {
  const { Fragment, createElement } = await import('react')
  const part =
    (kind: string) =>
    (props: Record<string, unknown> & { children?: ReactNode }): ReactNode => {
      parts.made.push({ kind, props })
      return createElement(Fragment, null, props.children)
    }
  // The map the parts inside it ask for. They only read its options as they are drawn: everything they do with it waits for effects.
  const map = { options: {} }
  return {
    AttributionControl: part('AttributionControl'),
    CircleMarker: part('CircleMarker'),
    MapContainer: part('MapContainer'),
    Marker: part('Marker'),
    Pane: part('Pane'),
    Polyline: part('Polyline'),
    TileLayer: part('TileLayer'),
    useMap: () => map,
    useMapEvents: () => map,
  }
})

type Leaflet = typeof import('leaflet')
let L: Leaflet
let MapView: typeof import('./MapView').MapView

beforeAll(async () => {
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('devicePixelRatio', 2)
  vi.stubGlobal('document', { documentElement: { style: {} }, createElement: () => ({}) })
  vi.stubGlobal('navigator', { userAgent: 'test', platform: 'test' })
  L = createRequire(import.meta.url)('leaflet') as Leaflet
  // The map loads Leaflet for its icons as it is loaded itself, so it is loaded once the globals are there.
  ;({ MapView } = await import('./MapView'))
})
afterAll(() => {
  vi.unstubAllGlobals()
})

// A made-up road running north for 1.2 km: 600 m delivered on the port side, then 600 m of transit.
const LAT = -30
const north = (metres: number): Pt => ({ lat: LAT + metres / 111_320, lng: 150 })
const ROUTE: Route = {
  points: Array.from({ length: 13 }, (_, k) => north(100 * k)),
  sideChanges: [
    { idx: 0, side: 'left' },
    { idx: 6, side: 'transit' },
  ],
  stops: [],
}

/**
 * What each of react-leaflet's parts was given, by part, for the map drawn as Optimise Route's results draw it, with `overview` as asked: or with no
 * `overview` at all when it isn't, as the round's own map is drawn.
 */
function draw(overview?: boolean): Map<string, Record<string, unknown>[]> {
  parts.made.length = 0
  renderToStaticMarkup(createElement(MapView, { route: ROUTE, position: null, outsideCredit: true, ...(overview === undefined ? {} : { overview }) }))
  const byKind = new Map<string, Record<string, unknown>[]>()
  for (const { kind, props } of parts.made) byKind.set(kind, [...(byKind.get(kind) ?? []), props])
  return byKind
}

/** The one map that was made, and what it was told. */
function container(made: Map<string, Record<string, unknown>[]>): Record<string, unknown> {
  const maps = made.get('MapContainer') ?? []
  expect(maps).toHaveLength(1)
  return maps[0]
}

/** The arrows along the line, by their class, in the order they were drawn. */
const arrows = (made: Map<string, Record<string, unknown>[]>): string[] =>
  (made.get('Marker') ?? [])
    .map((props) => (props.icon as DivIcon | undefined)?.options.className ?? '')
    .filter((name) => name.split(' ').includes('arrow'))

/** The weights the route's lines are drawn with: the white casings and the coloured lines over them. */
const weights = (made: Map<string, Record<string, unknown>[]>): Set<unknown> =>
  new Set((made.get('Polyline') ?? []).map((props) => (props.pathOptions as { weight?: number }).weight))

describe('an overview map', () => {
  it('lets one finger and the wheel go by, to scroll the list, and fits by fractions of a zoom step', () => {
    const made = container(draw(true))
    expect(made).toMatchObject({ dragging: false, scrollWheelZoom: false, zoomSnap: 0 })
    // Two fingers still zoom it, as Leaflet has them do.
    expect(made.touchZoom).toBeUndefined()
  })

  it('draws no arrows along the line, and draws it thin', () => {
    const made = draw(true)
    expect(arrows(made)).toEqual([])
    expect(weights(made)).toEqual(new Set([5, 3]))
  })
})

describe("the round's map", () => {
  it("is made with Leaflet's own options, as it always has been", () => {
    const { dragging, scrollWheelZoom, zoomSnap } = L.Map.prototype.options
    expect([dragging, scrollWheelZoom, zoomSnap]).toEqual([true, true, 1])
    for (const made of [container(draw()), container(draw(false))]) {
      expect(made).toMatchObject({ dragging, scrollWheelZoom, zoomSnap, zoomControl: false, attributionControl: false, doubleClickZoom: false })
    }
  })

  it('has its arrows every 150 m, bigger on transit, and its own lines', () => {
    const made = draw()
    expect(arrows(made)).toEqual(['arrow', 'arrow', 'arrow', 'arrow', 'arrow transit', 'arrow transit', 'arrow transit', 'arrow transit'])
    const port = lineStyle('left')
    const transit = lineStyle('transit')
    expect(weights(made)).toEqual(new Set([port.casing.weight, port.line.weight, transit.casing.weight, transit.line.weight]))
  })
})

/** The map as the round draws it, with these of its props. */
function drawRound(extra: Record<string, unknown>, route: Route = ROUTE): Map<string, Record<string, unknown>[]> {
  parts.made.length = 0
  renderToStaticMarkup(createElement(MapView, { route, position: null, outsideCredit: true, ...extra }))
  const byKind = new Map<string, Record<string, unknown>[]>()
  for (const { kind, props } of parts.made) byKind.set(kind, [...(byKind.get(kind) ?? []), props])
  return byKind
}

type Line = { positions: [number, number][] | [number, number][][]; pathOptions: { color?: string; weight?: number } }
/** The lines drawn in this colour and weight. */
const linesOf = (made: Map<string, Record<string, unknown>[]>, color: string, weight: number): Line[] =>
  ((made.get('Polyline') ?? []) as unknown as Line[]).filter((l) => l.pathOptions.color === color && l.pathOptions.weight === weight)
/** The one line drawn in this colour and weight, as its parts (a line of the round's own is one line of several parts). */
function partsOf(made: Map<string, Record<string, unknown>[]>, color: string, weight: number): [number, number][][] {
  const lines = linesOf(made, color, weight)
  expect(lines).toHaveLength(1)
  return lines[0].positions as [number, number][][]
}
/** The markers with this class, where they are. */
const marked = (made: Map<string, Record<string, unknown>[]>, name: string): [number, number][] =>
  (made.get('Marker') ?? []).filter((props) => (props.icon as DivIcon | undefined)?.options.className === name).map((props) => props.position as [number, number])
/** How far north of where ROUTE starts a point is, in metres, and how far east, as the app measures along the route (on its sphere, not 111,320 m a degree). */
const M_PER_DEG = (6371000 * Math.PI) / 180
const northOf = ([lat]: [number, number]) => (lat - LAT) * M_PER_DEG
const eastOf = ([lat, lng]: [number, number]) => (lng - 150) * M_PER_DEG * Math.cos((lat * Math.PI) / 180)
const panes = (made: Map<string, Record<string, unknown>[]>) => (made.get('Pane') ?? []).map((props) => props.name)
/** Where along ROUTE, in metres, the port side gives way to transit: a hair short of 600, as ROUTE is laid out at 111,320 m a degree. */
const TO_TRANSIT = Math.round(northOf([north(600).lat, 150]))

describe("the round's own lines", () => {
  it('are not drawn at all on a map not given them, as in Setup, the preview and an overview', () => {
    for (const made of [draw(), draw(true)]) {
      expect(panes(made)).not.toContain(LINE_PANES.next.name)
      expect(panes(made)).not.toContain(NEXT_MARK_PANE.name)
      expect(linesOf(made, NAV_DARK, NEXT_LINE.casing.weight)).toEqual([])
      for (const name of ['next-chevron', 'turn-head', 'guide-end']) expect(marked(made, name)).toEqual([])
    }
  })

  it("draws the next 300 m bold, in each part's side colour, with chevrons every 30 m in place of the arrows there", () => {
    const made = drawRound({ next: 455, drivenM: 455 })
    expect(panes(made)).toEqual(expect.arrayContaining([LINE_PANES.next.name, NEXT_MARK_PANE.name]))
    // From 450 m to 750 m: 150 m of the port side, then 150 m of transit.
    const casing = partsOf(made, NAV_DARK, NEXT_LINE.casing.weight)
    expect(casing.map((part) => [Math.round(northOf(part[0])), Math.round(northOf(part.at(-1)!))])).toEqual([
      [450, TO_TRANSIT],
      [TO_TRANSIT, 750],
    ])
    expect(partsOf(made, SIDE_COLOR.left, NEXT_LINE.line.weight)).toEqual([casing[0]])
    expect(partsOf(made, SIDE_COLOR.transit, NEXT_LINE.line.weight)).toEqual([casing[1]])
    // The other sides' lines are there with nothing in them, so the lines stay in their order when they have something.
    expect(partsOf(made, SIDE_COLOR.both, NEXT_LINE.line.weight)).toEqual([])
    expect(partsOf(made, SIDE_COLOR.right, NEXT_LINE.line.weight)).toEqual([])
    expect(marked(made, 'next-chevron').map((at) => Math.round(northOf(at)))).toEqual([450, 480, 510, 540, 570, 600, 630, 660, 690, 720])
    // The arrows at 525 m and 675 m are on it, and left off; those past it stay.
    expect(arrows(made)).toEqual(['arrow transit', 'arrow transit', 'arrow transit'])
  })

  it('draws none of it with nowhere to start, but keeps its lines, empty, and every arrow still to come', () => {
    const made = drawRound({ next: null, drivenM: 455 })
    expect(panes(made)).toEqual(expect.arrayContaining([LINE_PANES.next.name, NEXT_MARK_PANE.name]))
    expect(partsOf(made, NAV_DARK, NEXT_LINE.casing.weight)).toEqual([])
    expect(marked(made, 'next-chevron')).toEqual([])
    expect(arrows(made)).toEqual(['arrow', 'arrow transit', 'arrow transit', 'arrow transit', 'arrow transit'])
  })

  it('draws the turn the card shows big, white with an arrowhead at its end, from 30 m before it to 30 m after, with no chevrons on it', () => {
    const made = drawRound({ next: 455, turn: { from: 590, to: 610 } })
    const line = partsOf(made, TURN_LINE.line.color!, TURN_LINE.line.weight)
    expect(partsOf(made, NAV_DARK, TURN_LINE.casing.weight)).toEqual(line)
    expect(line.map((part) => [Math.round(northOf(part[0])), Math.round(northOf(part.at(-1)!))])).toEqual([
      [560, TO_TRANSIT],
      [TO_TRANSIT, 640],
    ])
    expect(marked(made, 'turn-head').map((at) => Math.round(northOf(at)))).toEqual([640])
    expect(marked(made, 'next-chevron').map((at) => Math.round(northOf(at)))).toEqual([450, 480, 510, 540, 660, 690, 720])
    // None without the turn.
    const none = drawRound({ next: 455, turn: null })
    expect(partsOf(none, TURN_LINE.line.color!, TURN_LINE.line.weight)).toEqual([])
    expect(marked(none, 'turn-head')).toEqual([])
  })

  it('draws the guide back bold, in amber dashes, from the place left on the pass drawn for it to the phone, with a ring there', () => {
    // Up a street and back down it: the way back is drawn 12 m to its side, to the west.
    const outAndBack: Route = {
      points: [...[0, 200, 400].map(north), north(200), north(0)],
      sideChanges: [
        { idx: 0, side: 'left' },
        { idx: 2, side: 'right' },
      ],
      stops: [],
    }
    const phone = { lat: north(200).lat, lng: 150.001 }
    const made = drawRound({ next: 600, guide: { from: phone, along: 600 } }, outAndBack)
    const [guide] = partsOf(made, GUIDE_COLOR, GUIDE_LINE.line.weight)
    expect(partsOf(made, NAV_DARK, GUIDE_LINE.casing.weight)).toEqual([guide])
    // From the place left, so its dashes stay put there as the phone, at the other end, moves.
    expect(guide[1]).toEqual([phone.lat, phone.lng])
    // 600 m along is 200 m back down from the top.
    expect(northOf(guide[0])).toBeCloseTo(2 * northOf([north(400).lat, 150]) - 600, 1)
    expect(eastOf(guide[0])).toBeCloseTo(-PASS_OFFSET_M, 0)
    expect(marked(made, 'guide-end')).toEqual([guide[0]])
    // Dashed on a solid casing, so it is not taken for a street of the route.
    expect(linesOf(made, GUIDE_COLOR, GUIDE_LINE.line.weight)[0].pathOptions).toHaveProperty('dashArray', GUIDE_LINE.line.dashArray)
    expect(linesOf(made, NAV_DARK, GUIDE_LINE.casing.weight)[0].pathOptions).not.toHaveProperty('dashArray')
  })
})
