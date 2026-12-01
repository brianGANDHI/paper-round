import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RouteTab } from './RouteTab'
import type { Pt, Route } from './types'

/*
 * The Route step of Setup, as rendered: what comes first once a route is drawn, where the line to write to about the app is, and what is in the
 * panel while drawing, now that Undo and Done are on the tool's bar at the top of it. The route is made up.
 */

// A made-up road 600 m north, then a turn and 600 m east, so it has a turn for the street names to be about.
const at = (north: number, east: number): Pt => ({ lat: -30 + north / 111_320, lng: 150 + east / (111_320 * Math.cos((30 * Math.PI) / 180)) })
const ROUTE: Route = {
  points: [...Array.from({ length: 7 }, (_, k) => at(100 * k, 0)), ...Array.from({ length: 6 }, (_, k) => at(600, 100 * (k + 1)))],
  sideChanges: [{ idx: 0, side: 'both' }],
  stops: [],
}

const noop = () => undefined

const tab = (extra: Partial<Parameters<typeof RouteTab>[0]> = {}): string =>
  renderToStaticMarkup(
    createElement(RouteTab, {
      route: ROUTE,
      recording: false,
      tracePoints: 0,
      drawing: false,
      brush: 'both',
      onBrush: noop,
      follow: false,
      onFollow: noop,
      finding: false,
      canUturnHere: false,
      onUturnHere: noop,
      canUturn: false,
      uturn: false,
      onUturn: noop,
      onAddress: noop,
      selectedPoint: null,
      onDeletePoint: noop,
      gpsError: null,
      onDraw: noop,
      onClear: noop,
      onRecord: noop,
      onStopRecord: noop,
      onFind: noop,
      onNext: noop,
      streets: [],
      onStreets: noop,
      ...extra,
    }),
  )

/** Where each of these is in the markup, in the order given. */
const where = (out: string, ...words: string[]) =>
  words.map((w) => {
    const i = out.indexOf(w)
    expect(i, w).toBeGreaterThanOrEqual(0)
    return i
  })

describe('the Route step once the route is drawn', () => {
  it('has Next, Edit Route and Record Again first, then the street names, then who to write to, and Clear Route last', () => {
    const out = tab()
    const places = where(out, 'Next: Choose Throw Side', 'Edit Route', 'Record Again', 'Route ready', 'Street names', 'Questions about this app', 'Clear Route')
    expect([...places].sort((a, b) => a - b)).toEqual(places)
  })

  it('keeps the line to write to on this step, where the routing service asks that it is easy to find', () => {
    expect(tab()).toMatch(/<p class="footnote contact">Questions about this app, or about how it uses the OpenStreetMap map and routing services: <a href="mailto:[^"]+">/)
  })

  it('shows no Recorded Drives until a drive has been kept', () => {
    // As it is first drawn the drives kept are not known yet; with none, nothing is drawn after that either (see driveLogPanel.test.ts).
    expect(tab()).not.toContain('Recorded Drives')
  })
})

describe('the Route step while drawing', () => {
  it('has Follow roads, a switch as wide as the panel, and leaves Undo and Done to the bar at the top', () => {
    const out = tab({ drawing: true })
    expect(out).toContain('<button class="btn secondary block" aria-pressed="false" title="Taps follow the streets. Needs internet.">')
    expect(out).toContain('Follow roads</button>')
    expect(out).not.toContain('>Undo<')
    expect(out).not.toContain('>Done<')
    expect(out).toContain('Undo and Done are at the top.')
  })

  it('says the points show when zoomed in close', () => {
    expect(tab({ drawing: true })).toContain('Zoom in close and the points show: drag one to move it, tap it to delete it, or tap a + to add a point there.')
  })
})
