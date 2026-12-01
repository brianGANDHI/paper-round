import type { DivIcon } from 'leaflet'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Pt, Route } from './types'

/*
 * The handles on the route while it is drawn in Setup, as the map draws them: only zoomed in close, and only on the screen or near it. Nothing
 * is mounted (the tests have no page): react-leaflet's parts are stood in for by ones that keep what they were given, as in mapView.test.ts,
 * and the map they ask for is at the zoom and shows the part of the world each test says. The route is made up.
 */
const parts = vi.hoisted(() => ({
  made: [] as { kind: string; props: Record<string, unknown> }[],
  zoom: 17,
  box: { south: 0, west: 0, north: 0, east: 0 },
}))
vi.mock('react-leaflet', async () => {
  const { Fragment, createElement } = await import('react')
  const part =
    (kind: string) =>
    (props: Record<string, unknown> & { children?: ReactNode }): ReactNode => {
      parts.made.push({ kind, props })
      return createElement(Fragment, null, props.children)
    }
  const map = {
    options: {},
    getZoom: () => parts.zoom,
    getBounds: () => ({ getSouth: () => parts.box.south, getWest: () => parts.box.west, getNorth: () => parts.box.north, getEast: () => parts.box.east }),
    on: () => map,
    off: () => map,
  }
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

let MapView: typeof import('./MapView').MapView

beforeAll(async () => {
  vi.stubGlobal('window', globalThis)
  vi.stubGlobal('devicePixelRatio', 2)
  vi.stubGlobal('document', { documentElement: { style: {} }, createElement: () => ({}) })
  vi.stubGlobal('navigator', { userAgent: 'test', platform: 'test' })
  ;({ MapView } = await import('./MapView'))
})
afterAll(() => {
  vi.unstubAllGlobals()
})

// A made-up road running north, a point every 40 m for 4 km.
const north = (m: number): Pt => ({ lat: -30 + m / 111_320, lng: 150 })
const ROUTE: Route = { points: Array.from({ length: 101 }, (_, k) => north(40 * k)), sideChanges: [{ idx: 0, side: 'both' }], stops: [] }

/** The handles drawn, by kind, with the map at `zoom` showing the road from `from` to `to` metres along it. */
function handles(zoom: number, from: number, to: number, editable = true) {
  parts.made.length = 0
  parts.zoom = zoom
  parts.box = { south: north(from).lat, north: north(to).lat, west: 149.995, east: 150.005 }
  renderToStaticMarkup(createElement(MapView, { route: ROUTE, position: null, outsideCredit: true, editable, selectedPoint: 30 }))
  const markers = parts.made.filter((p) => p.kind === 'Marker').map((p) => ({ icon: (p.props.icon as DivIcon | undefined)?.options.className ?? '', props: p.props }))
  return {
    points: markers.filter((m) => m.icon.split(' ').includes('vertex')),
    mids: markers.filter((m) => m.icon === 'mid'),
  }
}

describe('the handles while drawing', () => {
  it('are none zoomed out further than 16, where they would cover the route', () => {
    expect(handles(15, 1000, 2000)).toEqual({ points: [], mids: [] })
    expect(handles(12, 0, 4000)).toEqual({ points: [], mids: [] })
  })

  it('are only those on the screen and a little past it, zoomed in', () => {
    const { points, mids } = handles(17, 1000, 2000)
    // The points from 760 m to 2240 m of the 101.
    expect(points).toHaveLength(38)
    expect(mids).toHaveLength(37)
    for (const p of points) expect(p.props.draggable).toBe(true)
  })

  it('mark the point picked', () => {
    const { points } = handles(17, 1000, 2000)
    expect(points.filter((p) => p.icon === 'vertex on')).toHaveLength(1)
    expect(points.find((p) => p.icon === 'vertex on')?.props.zIndexOffset).toBe(1000)
  })

  it('are none when the route is not being drawn', () => {
    expect(handles(18, 1000, 2000, false)).toEqual({ points: [], mids: [] })
  })
})
