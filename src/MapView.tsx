import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import {
  divIcon,
  marker as leafletMarker,
  point as leafletPoint,
  type DivIcon,
  type LeafletEventHandlerFnMap,
  type Map as LeafletMap,
  type Marker as LeafletMarker,
  type MapOptions,
  type PathOptions,
  type Point,
} from 'leaflet'
import {
  AttributionControl,
  CircleMarker,
  MapContainer,
  Marker,
  Pane,
  Polyline,
  TileLayer,
  useMap,
  useMapEvents,
} from 'react-leaflet'
import 'leaflet/dist/leaflet.css'
import { alertable, quietHouseIds } from './alerts'
import { BLOCK_MARK_HTML, BLOCK_MARK_PX, BLOCK_PANE, blockMarkClass, GUIDE_COLOR, GUIDE_LINE, LINE_PANES, NAV_DARK, NEXT_LINE, NEXT_MARK_PANE, SIDE_COLOR, STOP_COLOR, TURN_LINE, type LineStyle } from './colors'
import { arrowsAlong, awayBearing, haversine, occurrences, pathLength, screenPlace, splitPathAt, type Place } from './geo'
import { bottomCover, drivenCut, drivenShare, followZoom, headingUpFrac, headingUpLayout, isAhead, userInput, type UserInput } from './mapHeading'
import { chevronsBetween, drawnPlace, endBearing, NEXT_CHEVRON_MIN_ZOOM, nextWindow, piecesBetween, TURN_LEAD_M, turnPieces } from './mapNext'
import { drawsArrows, fitPaddingFor, lineStyleFor, mapOptions } from './mapOverview'
import { houseNumber } from './routeEdit'
import { passViews, type PassView } from './passes'
import { drawnStretches, GLIDE_MS, markerAt, previewEnd, type DrawnStretch, type Mover, type PlaybackHandles } from './playback'
import { AUSTRALIA } from './region'
import { followAnimation, settleZoom, stepZoom, type ZoomGoal } from './roundView'
import { handlesInView, type ViewBox } from './setupView'
import { SIDES, type Pt, type Route, type Side } from './types'
import './block.css'
import './mapNext.css'

/** Ask the map to move. A new `key` makes it move again, even to the same place. */
export interface ViewCmd {
  key: number
  center?: Pt
  zoom?: number
  bounds?: Pt[]
  /** Zoom in (+1) or out (-1) by this many levels, about the middle of the map: the driver's dot while following. Animated. */
  zoomBy?: number
  /**
   * Where a `zoomBy` step zooms about instead, in pixels from the map's top left corner, such as the middle of the part of the map a panel
   * leaves clear (Setup's zoom buttons). Quick presses still add up, each about this point. Left out, the middle of the map, as on the round.
   */
  about?: { x: number; y: number }
}

const toLatLng = (p: Pt): [number, number] => [p.lat, p.lng]

/*
 * What the map is handed is kept from one drawing to the next while it is the same, so that drawing the map again (at every GPS fix on the round,
 * and as Preview the Drive moves from stretch to stretch) hands Leaflet only what has changed: a line or a stop given the same points and the same
 * style as before is left as it is, rather than worked out and drawn again. What is drawn is just as it would be.
 */

/** A section split where the driving has got to, as the map takes its two parts, and the share of it behind the cut (-1 with nothing driven). */
interface Split {
  view: PassView
  share: number
  before: [number, number][]
  after: [number, number][]
}
/** Each section's last split, kept with the section, which is new whenever the route is. */
const splits = new WeakMap<PassView, Split>()

/** A style, made once for each `key` and kept, so a line or a stop drawn again in the same style is handed the same one. */
const styles = new Map<string, PathOptions>()
function kept(key: string, make: () => PathOptions): PathOptions {
  let style = styles.get(key)
  if (!style) {
    style = make()
    styles.set(key, style)
  }
  return style
}

const LINE = { lineCap: 'round', lineJoin: 'round' } as const

/** The radius of a no-throw house that never alerts, against 12 for the other stops: it reads as a place on the map, not something to do. */
const QUIET_RADIUS = 7

/** How much of its colour the part of the route already driven keeps. */
const DRIVEN_FADE = 0.28

/** A stretch's style with only `keep` of its opacity: the part of the route already driven is drawn faded. */
function faded(style: { opacity?: number }, keep: number) {
  return { ...style, opacity: (style.opacity ?? 1) * keep }
}

/** Whether the next time the map follows the driver it is brought to street level: true until following has started, and again whenever the map is fitted to the route or a region, which is a zoom of ours, not the driver's. */
type StreetNext = RefObject<boolean>

const setStreet = (street: StreetNext, next: boolean) => {
  street.current = next
}

/**
 * Keeps the map centred on the position. A change of `mode` (north up or heading up) re-centres at once, without gliding.
 *
 * The zoom is the driver's: a fix never changes it. It is only brought in to street level when following starts afresh (the first
 * time, or from the view of the whole route). While `paused` (free look) the map stays where the driver has put it, and goes
 * back to the position, at the zoom it has, the moment it is not. It also waits while a finger is on the map, since that is a
 * drag about to pause it or a pinch zooming about the dot, and is back on the dot at the next fix after the fingers lift. How far
 * the map is glided to the position is left to Leaflet (see `followAnimation`).
 */
function Follow({ pos, mode, paused, street, input }: { pos: Pt | null; mode: string; paused: boolean; street: StreetNext; input: UserInput }) {
  const map = useMap()
  const lastMode = useRef<string | null>(null)
  useEffect(() => {
    if (!pos || paused || input.touching(performance.now())) return
    const changed = lastMode.current !== mode
    lastMode.current = mode
    const zoom = followZoom(map.getZoom(), street.current)
    setStreet(street, false)
    map.setView([pos.lat, pos.lng], zoom, { animate: followAnimation(changed) })
  }, [pos, map, mode, paused, street, input])
  return null
}

type ZoomModes = { touch: MapOptions['touchZoom']; wheel: MapOptions['scrollWheelZoom'] }

/** Sets how a pinch and the wheel zoom: about the middle of the map, or as `modes` says. Leaflet reads the options at each gesture. */
function setZoomAbout(map: ReturnType<typeof useMap>, centre: boolean, modes: ZoomModes) {
  map.options.touchZoom = centre ? 'center' : modes.touch
  map.options.scrollWheelZoom = centre ? 'center' : modes.wheel
}

/**
 * Zooms a pinch (or the wheel) about the middle of the map, which is the driver's dot while they are followed, so the dot stays
 * put and the map isn't pulled back to it afterwards, or about the fingers when they are looking around. Gives back what the map
 * started with.
 */
function ZoomAbout({ centre }: { centre: boolean }) {
  const map = useMap()
  const started = useRef<ZoomModes>({ touch: map.options.touchZoom, wheel: map.options.scrollWheelZoom })
  useEffect(() => {
    const original = started.current
    setZoomAbout(map, centre, original)
    return () => setZoomAbout(map, false, original)
  }, [map, centre])
  return null
}

/**
 * Says when the driver moves the map themselves, and not when the app does (following a fix, fitting the route, the zoom buttons):
 * a drag, or a zoom with fingers, the wheel or keys. It tells at the start of each and again at the end, so a timer on
 * "the last touch" can be started from the end. Leaflet's own `dragstart` is only ever a finger or mouse dragging the map, but a
 * zoom looks the same whoever made it, so it is told by whether a touch, wheel turn or key came just before it (see `userInput`).
 */
function UserMoves({ input, onUserMove }: { input: UserInput; onUserMove?: (kind: 'drag' | 'zoom') => void }) {
  const map = useMap()
  const latest = useRef(onUserMove)
  useEffect(() => {
    latest.current = onUserMove
  })
  useEffect(() => {
    // The map's parent, in the capture phase, so the touch is on record before Leaflet's own handlers (which fire the events) see it.
    const root = map.getContainer().parentElement ?? map.getContainer()
    const touch = (e: TouchEvent) => input.touch(e.touches.length, performance.now())
    const other = () => input.input(performance.now())
    const touches = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const
    const others = ['wheel', 'keydown', 'mousedown'] as const
    for (const type of touches) root.addEventListener(type, touch, { capture: true, passive: true })
    for (const type of others) root.addEventListener(type, other, { capture: true, passive: true })
    const dragged = () => latest.current?.('drag')
    const zoomed = () => {
      if (input.active(performance.now())) latest.current?.('zoom')
    }
    map.on({ dragstart: dragged, dragend: dragged, zoomstart: zoomed, zoomend: zoomed })
    return () => {
      for (const type of touches) root.removeEventListener(type, touch, { capture: true })
      for (const type of others) root.removeEventListener(type, other, { capture: true })
      map.off({ dragstart: dragged, dragend: dragged, zoomstart: zoomed, zoomend: zoomed })
    }
  }, [map, input])
  return null
}

/** Turns the map by `heading` degrees, so that way is up the screen, and turns the labels back so they stay upright. */
function turnMap(el: HTMLElement, heading: number | null) {
  if (heading === null) return
  el.style.transform = `rotate(${-heading}deg)`
  el.style.setProperty('--unrot', `${heading}deg`)
}

/**
 * Makes the way the driver is heading the way up the screen. The map is put in a square bigger than the screen, so its corners
 * stay covered at any angle, with the driver's dot at the middle of it, and the square is turned about that dot. It is clipped
 * to the screen by `clip`. One finger can't drag the map (it follows the driver) and two fingers still zoom, about the dot (see
 * `ZoomAbout`). The dot sits as low as it can and still clear what covers the bottom of the map (`cover`: pixels of the map's
 * height that are covered, or null when that isn't known, and the dot sits 70 percent of the way down).
 */
function HeadingUp({ on, heading, clip, cover }: { on: boolean; heading: number | null; clip: HTMLElement | null; cover: ((height: number) => number) | null }) {
  const map = useMap()
  /** Lays the map out again, for when what covers the bottom changes. */
  const refit = useRef<(() => void) | null>(null)
  const coverNow = useRef(cover)
  /** Two fingers are down: the turn waits, since it would skew what the pinch measures. */
  const frozen = useRef(false)
  const latest = useRef(heading)
  /** The frame request that will start the glide, if one is waiting. */
  const gliding = useRef(0)
  useEffect(() => {
    latest.current = heading
    coverNow.current = cover
  })

  useEffect(() => {
    if (!on || !clip) return
    const el = map.getContainer()
    const fit = () => {
      const height = clip.clientHeight
      const covered = coverNow.current ? coverNow.current(height) : null
      const { ax, ay, s } = headingUpLayout(clip.clientWidth, height, headingUpFrac(height, covered))
      clip.style.setProperty('--s', `${s}px`)
      clip.style.setProperty('--ax', `${ax}px`)
      clip.style.setProperty('--ay', `${ay}px`)
      // The map keeps its centre where it is, which is under the dot, whatever size it is now.
      map.invalidateSize()
    }
    const touch = (e: TouchEvent) => {
      const two = e.touches.length > 1
      if (frozen.current && !two) {
        frozen.current = false
        turnMap(el, latest.current)
      } else {
        frozen.current = two
      }
    }
    el.classList.add('heading-up')
    map.dragging.disable()
    refit.current = fit
    fit()
    turnMap(el, latest.current)
    const watcher = new ResizeObserver(fit)
    watcher.observe(clip)
    for (const type of ['touchstart', 'touchend', 'touchcancel'] as const) clip.addEventListener(type, touch, { passive: true })
    return () => {
      refit.current = null
      cancelAnimationFrame(gliding.current)
      gliding.current = 0
      watcher.disconnect()
      for (const type of ['touchstart', 'touchend', 'touchcancel'] as const) clip.removeEventListener(type, touch)
      el.classList.remove('heading-up', 'turning')
      el.style.transform = ''
      el.style.removeProperty('--unrot')
      for (const name of ['--s', '--ax', '--ay']) clip.style.removeProperty(name)
      frozen.current = false
      // When the screen is closing the map has already been taken down, and Leaflet can no longer measure it: that is not an error.
      try {
        map.dragging.enable()
        map.invalidateSize()
      } catch {
        // Nothing left to put back.
      }
    }
  }, [on, clip, map])

  // The bar along the bottom grew, shrank or went: the dot moves to clear it.
  useEffect(() => {
    refit.current?.()
  }, [cover])

  useEffect(() => {
    if (!on) return
    const el = map.getContainer()
    if (!frozen.current) turnMap(el, heading)
    if (heading === null || gliding.current || el.classList.contains('turning')) return
    // The first heading is put straight in, and the turn glides from two frames later on, so that neither switching on nor the first
    // heading arriving spins the map round from north. A heading that changes in the meantime doesn't start the wait again.
    gliding.current = requestAnimationFrame(() => {
      gliding.current = requestAnimationFrame(() => {
        gliding.current = 0
        el.classList.add('turning')
      })
    })
  }, [on, heading, map])
  return null
}

/** How many pixels of a map of the height given are covered along the bottom. */
type Cover = (height: number) => number

/**
 * `coverPx` keeps fitted points clear of a panel covering that many pixels of the bottom of the map (and the buttons down the right: see `fitPadding`).
 * An overview has none of those over it, so its points are fitted close to every edge instead (see `fitPaddingFor`).
 */
function fitTo(map: ReturnType<typeof useMap>, points: Pt[], coverPx: number, overview = false) {
  const { topLeft, bottomRight } = fitPaddingFor(overview, coverPx)
  map.fitBounds(points.map(toLatLng), { paddingTopLeft: topLeft, paddingBottomRight: bottomRight, maxZoom: 18 })
}

/**
 * Fits the whole route (and the driver) in the part of the map that is not covered. That zoom is ours, so the next time the driver is followed it goes back to street level.
 * `onFitted` is told once it has, for a map that opened on a part of the route (see `startAt`).
 */
function Fit({ points, cover, street, overview, onFitted }: { points: Pt[]; cover: Cover; street: StreetNext; overview: boolean; onFitted?: () => void }) {
  const map = useMap()
  useEffect(() => {
    if (points.length > 1) {
      fitTo(map, points, cover(map.getSize().y), overview)
      setStreet(street, true)
      onFitted?.()
    }
    // Fit once per route load, not on every point added.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points.length > 1])
  return null
}

/** Shows all of Australia, clear of any bottom panel. Runs once, when the map first opens. */
function FitRegion({ cover, street }: { cover: Cover; street: StreetNext }) {
  const map = useMap()
  useEffect(() => {
    fitTo(map, AUSTRALIA.bounds, cover(map.getSize().y))
    setStreet(street, true)
    // Later moves belong to the user, or to a view command such as finding their location.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}

function ViewController({ view, cover, street }: { view?: ViewCmd; cover: Cover; street: StreetNext }) {
  const map = useMap()
  /** The zoom the zoom buttons are heading for, and what about: a press made while the map is still zooming from the last one steps from there (see `stepZoom`). */
  const [goal] = useState<ZoomGoal<Point>>(() => ({ current: null, about: null }))
  // Whatever the zoom was heading for, a press that was lost to the animation is made up for when the map has stopped zooming.
  useEffect(() => {
    const settle = () => settleZoom(map, goal)
    map.on('zoomend', settle)
    return () => {
      map.off('zoomend', settle)
    }
  }, [map, goal])
  useEffect(() => {
    if (!view) return
    const covered = cover(map.getSize().y)
    if (view.bounds && view.bounds.length > 1) {
      goal.current = null
      fitTo(map, view.bounds, covered)
      setStreet(street, true)
    } else if (view.center) {
      goal.current = null
      map.setView(toLatLng(view.center), view.zoom ?? Math.max(map.getZoom(), 17), { animate: false })
      // Centre in the part of the map the bottom panel leaves visible, not behind it.
      map.panBy([0, Math.round(covered / 2)], { animate: false })
    }
    // A step in or out is about the middle of the map, or the point given (Leaflet takes a point of its own for that).
    if (view.zoomBy) stepZoom(map, goal, view.zoomBy, view.about ? leafletPoint(view.about.x, view.about.y) : null)
    // Only a new command moves the map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view?.key])
  return null
}

function MapEvents({ onTap, onMoveStart }: { onTap?: (p: Pt) => void; onMoveStart?: () => void }) {
  useMapEvents({
    click: (e) => onTap?.({ lat: e.latlng.lat, lng: e.latlng.lng }),
    // Panning, zooming and fitting all move what a box over the map was pointing at.
    movestart: () => onMoveStart?.(),
    zoomstart: () => onMoveStart?.(),
  })
  return null
}

const arrowIcons = new Map<string, DivIcon>()
/** A direction arrow along the route, turned `bearing` degrees. Along a transit stretch it is bigger, since that road is followed rather than delivered along. */
function arrowIcon(bearing: number, transit: boolean): DivIcon {
  const deg = Math.round(bearing / 10) * 10
  const key = `${transit ? 't' : 's'}${deg}`
  let icon = arrowIcons.get(key)
  if (!icon) {
    const size = transit ? 22 : 16
    icon = divIcon({
      className: transit ? 'arrow transit' : 'arrow',
      html: `<span style="transform:rotate(${deg}deg)">▲</span>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
    })
    arrowIcons.set(key, icon)
  }
  return icon
}

/*
 * The round's own lines (see mapNext.ts): the bold line of the next part of the route from where the app has you, the turn the card shows drawn big on
 * it, and the guide line back to where the route was left, with their marks. They are in panes of their own, over the route and under the apartment
 * blocks, the stops and the driver's dot (see `LINE_PANES.next` and `NEXT_MARK_PANE`).
 */

/** Nothing to draw: an empty line, the same one each time, so a line that has nothing to draw is not handed a new one at every fix. */
const NO_LINE: [number, number][][] = []
/** The lines as drawn, for a map that draws none of the round's own lines. */
const NO_DRAWN: DrawnStretch[] = []

/** The arrowhead of the turn drawn big goes over the chevrons, and the ring where the route was left over both (a marker's own place on the screen counts too, by less than this). */
const TURN_HEAD_Z = 100_000
const GUIDE_END_Z = 200_000

/** A whole number of degrees from 0 to 359, rounded to `step`, so a few icons serve every way. */
const roundDeg = (deg: number, step: number) => (((Math.round(deg / step) * step) % 360) + 360) % 360

const chevronIcons = new Map<number, DivIcon>()
/** A chevron on the bold line, pointing `bearing` degrees: small and white on the side's colour. It is not one of the route's direction arrows, which stay as they were elsewhere. */
function chevronIcon(bearing: number): DivIcon {
  const deg = roundDeg(bearing, 10)
  let icon = chevronIcons.get(deg)
  if (!icon) {
    icon = divIcon({
      className: 'next-chevron',
      html: `<span style="transform:rotate(${deg}deg)"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false"><path d="M3 9.5 7 5.5 11 9.5" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`,
      iconSize: [14, 14],
      iconAnchor: [7, 7],
    })
    chevronIcons.set(deg, icon)
  }
  return icon
}

const turnHeadIcons = new Map<number, DivIcon>()
/** The arrowhead at the end of the turn drawn big, pointing `bearing` degrees: white with a dark edge, as the turn's line is. */
function turnHeadIcon(bearing: number): DivIcon {
  const deg = roundDeg(bearing, 5)
  let icon = turnHeadIcons.get(deg)
  if (!icon) {
    icon = divIcon({
      className: 'turn-head',
      html: `<span style="transform:rotate(${deg}deg)"><svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true" focusable="false"><path d="M13 2.5 23 21.5 13 17 3 21.5Z" fill="#fff" stroke="${NAV_DARK}" stroke-width="2.5" stroke-linejoin="round"/></svg></span>`,
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    })
    turnHeadIcons.set(deg, icon)
  }
  return icon
}

let guideEndCache: DivIcon | undefined
/** Where the route was left, at the end of the guide line: a pulsing amber ring round an amber dot, bigger than a stop, so it is plain where to go back to. */
const guideEndIcon = () =>
  (guideEndCache ??= divIcon({
    className: 'guide-end',
    html: `<span class="guide-end-ring" style="border-color:${GUIDE_COLOR}"></span><span class="guide-end-dot" style="background:${GUIDE_COLOR}"></span>`,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  }))

/**
 * Leaves the chevrons along the bold line off while the map is zoomed out further than `NEXT_CHEVRON_MIN_ZOOM`, where 30 m apart they would run
 * together and hide the side's colour of the line they are on: a class on the map (see mapNext.css), set as each zoom ends, so no chevron is redrawn.
 */
function ChevronZoom() {
  const map = useMap()
  useEffect(() => {
    const el = map.getContainer()
    const set = () => el.classList.toggle('next-far', map.getZoom() < NEXT_CHEVRON_MIN_ZOOM)
    set()
    map.on('zoomend', set)
    return () => {
      map.off('zoomend', set)
      el.classList.remove('next-far')
    }
  }, [map])
  return null
}

/** A chevron as the map hands it to Leaflet, kept for as long as it stays on the bold line, so it is not moved or drawn again as the line moves on. */
interface KeptChevron {
  key: number
  at: [number, number]
  icon: DivIcon
}
/** The chevrons made for each set of drawn lines (which is new whenever the route is), by which multiple of `CHEVRON_EVERY_M` along the route each is at. */
const chevronsKept = new WeakMap<readonly DrawnStretch[], Map<number, KeptChevron>>()

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c)

const tagIcons = new Map<string, DivIcon>()
/**
 * A label beside a point on the map: `place` is which side of the point it sits. It is turned back by however far the map is
 * turned (see `turnMap`), so it stays upright, and on the same side of its point on the screen, when the map points the way
 * the driver is heading.
 */
function tagIcon(kind: 'pin' | 'house' | 'section', text: string, place: Place, next = false): DivIcon {
  const key = `${kind}|${place}|${next ? 1 : 0}|${text}`
  let icon = tagIcons.get(key)
  if (!icon) {
    icon = divIcon({ className: `tag ${kind}-tag`, html: `<span class="unrot ${place}${next ? ' next' : ''}">${escapeHtml(text)}</span>`, iconSize: [0, 0] })
    tagIcons.set(key, icon)
  }
  return icon
}

/** Where a stop's house number goes: the side clear of the road. */
function HouseTag({ at, text, place, next }: { at: Pt; text: string; place: Place; next: boolean }) {
  return <Marker position={toLatLng(at)} icon={tagIcon('house', text, place, next)} interactive={false} keyboard={false} zIndexOffset={1000} />
}

const blockIcons = new Map<boolean, DivIcon>()
/**
 * An apartment block on the map: a rounded square in teal with a building in it, where the other stops are circles, so it is told by its
 * shape as well as its colour. One that is done is faded. The building is turned back by however far the map is turned (see `turnMap`),
 * so it stays upright.
 */
function blockIcon(done: boolean): DivIcon {
  let icon = blockIcons.get(done)
  if (!icon) {
    icon = divIcon({
      className: blockMarkClass(done),
      html: BLOCK_MARK_HTML,
      iconSize: [BLOCK_MARK_PX, BLOCK_MARK_PX],
      iconAnchor: [BLOCK_MARK_PX / 2, BLOCK_MARK_PX / 2],
    })
    blockIcons.set(done, icon)
  }
  return icon
}

const vertexIcons = new Map<boolean, DivIcon>()
/** A point on the route you can drag. The box is bigger than the dot so a finger can find it. */
function vertexIcon(selected: boolean): DivIcon {
  let icon = vertexIcons.get(selected)
  if (!icon) {
    icon = divIcon({ className: selected ? 'vertex on' : 'vertex', html: '<span></span>', iconSize: [44, 44], iconAnchor: [22, 22] })
    vertexIcons.set(selected, icon)
  }
  return icon
}

let midIconCache: DivIcon | undefined
/** The "+" halfway along a stretch: tap it to add a point there. */
const midIcon = () => (midIconCache ??= divIcon({ className: 'mid', html: '<span>+</span>', iconSize: [36, 36], iconAnchor: [18, 18] }))

const where = (e: { target: unknown }): Pt => {
  const at = (e.target as LeafletMarker).getLatLng()
  return { lat: at.lat, lng: at.lng }
}

/**
 * What a tap, a drag and a drop on the handles do, and who is told when the handles show or go as the map is zoomed in or out. They are
 * read when they happen, from the same object always, so a new drawing of the map (at each GPS fix) never draws the handles again.
 */
interface HandleEvents {
  onTap?: (index: number) => void
  onDrag?: (index: number, pos: Pt) => void
  onDrop?: (index: number, pos: Pt) => void
  onMid?: (segment: number) => void
  onShown?: (shown: boolean) => void
}

interface HandlesProps {
  points: Pt[]
  selected: number | null
  events: RefObject<HandleEvents>
}

/** The zoom the map is at and the part of the world it shows. */
function viewOf(map: LeafletMap): { zoom: number; box: ViewBox } {
  const b = map.getBounds()
  return { zoom: map.getZoom(), box: { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() } }
}

/**
 * Draggable handles on the route's points, and "+" handles on the longer stretches between them: only zoomed in close, and only those on the
 * screen or near it (see `handlesInView`), worked out again each time the map has been moved or zoomed. Further out they would lie on top of
 * one another all along the route, and a drag of the map that started on the route would move a point instead. They are drawn again only
 * when the points, the point picked or the view change, not when the rest of the map is.
 */
const EditHandles = memo(function EditHandles({ points, selected, events }: HandlesProps) {
  const map = useMap()
  const [view, setView] = useState(() => viewOf(map))
  useEffect(() => {
    const moved = () => setView(viewOf(map))
    map.on('moveend zoomend', moved)
    return () => {
      map.off('moveend zoomend', moved)
    }
  }, [map])
  const shown = useMemo(() => handlesInView(points, view.zoom, view.box), [points, view])
  const on = shown !== null
  useEffect(() => {
    events.current.onShown?.(on)
  }, [on, events])
  // Each handle's events, made once for its index, so a handle drawn again is not given new ones (which Leaflet would take off and put back).
  const [made] = useState(() => new Map<string, LeafletEventHandlerFnMap>())
  const handlers = (key: string, make: () => LeafletEventHandlerFnMap) => {
    let h = made.get(key)
    if (!h) {
      h = make()
      made.set(key, h)
    }
    return h
  }
  if (!shown) return null
  return (
    <>
      {shown.mids.map((i) => {
        const a = points[i]
        const b = points[i + 1]
        return (
          <Marker
            key={`m${i}`}
            position={[(a.lat + b.lat) / 2, (a.lng + b.lng) / 2]}
            icon={midIcon()}
            keyboard={false}
            eventHandlers={handlers(`m${i}`, () => ({ click: () => events.current.onMid?.(i) }))}
          />
        )
      })}
      {shown.points.map((i) => (
        <Marker
          key={`v${i}`}
          position={toLatLng(points[i])}
          icon={vertexIcon(i === selected)}
          draggable
          keyboard={false}
          zIndexOffset={i === selected ? 1000 : 500}
          eventHandlers={handlers(`v${i}`, () => ({
            click: () => events.current.onTap?.(i),
            drag: (e) => events.current.onDrag?.(i, where(e)),
            dragend: (e) => events.current.onDrop?.(i, where(e)),
          }))}
        />
      ))}
    </>
  )
})

/** Preview the Drive's marker: an arrow in a dark disc, pointing the way the route goes. Not the blue dot of the phone's own position, so the two are never mixed up. */
const CAR_HTML =
  '<span class="preview-car-disc"><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 2.5 19.5 20 12 15.6 4.5 20Z" fill="#fff"/></svg></span>'

/**
 * Preview the Drive's marker on the map, which the preview moves every frame rather than through React, so a long route is not drawn again sixty times a second.
 * While it plays, the map glides on in short steps to keep it in view; a jump puts the map on it at once. `offset` is where on the screen it
 * sits from the middle of the map, so it is in the part the panels leave clear. The map is not moved while a finger is on it or it is zooming.
 */
function PlaybackMarker({ drawn, alongRef, moveRef, offsetRef }: PlaybackHandles) {
  const map = useMap()
  useEffect(() => {
    const car = leafletMarker([0, 0], {
      icon: divIcon({ className: 'preview-car', html: CAR_HTML, iconSize: [36, 36], iconAnchor: [18, 18] }),
      interactive: false,
      keyboard: false,
      zIndexOffset: 2000,
    })
    let placed = false
    let lastGlide = -Infinity
    let fingers = 0
    let zooming = false
    const el = map.getContainer()
    const touch = (e: TouchEvent) => {
      fingers = e.touches.length
    }
    const touches = ['touchstart', 'touchend', 'touchcancel'] as const
    for (const type of touches) el.addEventListener(type, touch, { passive: true })

    const centreOn = (pos: Pt, glide: boolean) => {
      // The middle of the map goes as far from the marker as the marker is to sit from the middle, the other way.
      const target = map.unproject(map.project([pos.lat, pos.lng]).subtract([offsetRef.current.x, offsetRef.current.y]))
      if (glide) map.panTo(target, { animate: true, duration: GLIDE_MS / 1000, easeLinearity: 1, noMoveStart: true })
      else map.setView(target, map.getZoom(), { animate: false })
    }
    const move: Mover = (along, leadTo) => {
      const at = markerAt(drawn, along)
      if (!at) return
      car.setLatLng([at.pos.lat, at.pos.lng])
      if (!placed) {
        car.addTo(map)
        placed = true
      }
      const disc = car.getElement()?.firstElementChild
      if (disc instanceof HTMLElement && at.heading !== null) disc.style.transform = `rotate(${at.heading}deg)`
      if (leadTo === null) {
        lastGlide = performance.now()
        return centreOn(at.pos, false)
      }
      const now = performance.now()
      if (now - lastGlide < GLIDE_MS || fingers > 0 || zooming) return
      lastGlide = now
      const ahead = markerAt(drawn, leadTo)
      if (ahead) centreOn(ahead.pos, true)
    }
    // A zoom (a pinch, or the buttons) is about the middle of the map, which the marker is not quite at: it is put back in view after.
    const zoomStart = () => {
      zooming = true
    }
    const zoomEnd = () => {
      zooming = false
      if (fingers === 0) move(alongRef.current, null)
    }
    map.on({ zoomstart: zoomStart, zoomend: zoomEnd })
    moveRef.current = move
    move(alongRef.current, null)
    return () => {
      moveRef.current = null
      car.remove()
      for (const type of touches) el.removeEventListener(type, touch)
      map.off({ zoomstart: zoomStart, zoomend: zoomEnd })
    }
  }, [map, drawn, alongRef, moveRef, offsetRef])
  return null
}

interface Props {
  route: Route
  position: Pt | null
  /** The stops done, by key (see `occurrences`). Only the round has it, and with it a stop whose every alert is done is drawn faded, and a no-throw house that never alerts (see `quietHouseIds`) small and muted. */
  handled?: ReadonlySet<string>
  /** How far from the route a no-throw house can be kept quiet, in metres (see `quietReachFor`): the round's, which goes with its alert distance. Only with `handled`. */
  reachM?: number
  /** Keep the map centred on the position. The screen decides this: the map never turns it off by itself. */
  follow?: boolean
  /** Following is paused ("free look", while the driver looks around a north-up map): the map stays where the driver has put it, and goes back to the position, at the zoom it has, as soon as this is false again. Only means anything with `follow`; it stays true there so the whole-route fit does not take over. */
  paused?: boolean
  /** Fit the whole route when not following. On by default. */
  fit?: boolean
  /** When fitting, include the live position (round overview, not setup). */
  fitPosition?: boolean
  /** Fraction of the map height covered by a bottom panel, kept clear when fitting, when centring on a place and (turned to the heading) by the driver's dot. */
  bottomFrac?: number
  /** The same in pixels, for a panel of a set height, such as the bar along the bottom of the round (its height with the bottom safe area). With both, whichever covers more. */
  bottomPx?: number
  /** How far along the route has been driven, in metres: that part is drawn faded, under the part still to come, which is always at full strength. */
  drivenM?: number
  /** The stops an alert is showing for, in the order the route reaches them: each has its house number beside it, and the first a ring round it, so it is clear which they are. */
  active?: readonly string[]
  /** Turn the map so the way the driver is heading is up the screen (while following), instead of north. Only the round uses it. */
  headingUp?: boolean
  /** The way the driver is heading, in degrees clockwise from north, unwrapped (it may be past 360 or below 0, so it never turns the long way round). Null when it isn't known: the map stays north up. */
  heading?: number | null
  /**
   * The guide line back to where the route was left: from the phone (`from`) to the place `along` metres along the route, on the line drawn for it
   * (beside the other pass, on a road driven twice), with a ring there. Bold amber dashes on a dark casing, under the stops and the dot. Only the round gives it.
   */
  guide?: { from: Pt; along: number } | null
  /**
   * Where along the route, in metres, the bold line of the next part starts (see mapNext.ts): where the app has you, or the place the route was left
   * while the app is keeping it. Null for none. Only the round gives it: with none of `next`, `turn` and `guide` given (Setup, the preview, an overview)
   * nothing of the round's own lines is drawn.
   */
  next?: number | null
  /** The turn the turn card shows, by where along the route its swing starts and ends, in metres: drawn big, white with an arrowhead, so the card and the map show the same corner. Null when the card shows none. */
  turn?: { from: number; to: number } | null
  /** The OpenStreetMap credit is shown by the screen itself (as `MapCredit`), not inside the map, where turning it would turn the credit too. */
  outsideCredit?: boolean
  /**
   * A map to look over in a list that scrolls, such as Optimise Route's results: one finger and the wheel scroll the list, not the map, so the list
   * can't get stuck behind it, and two fingers still zoom and move it. The route is fitted close to the edges at any zoom, not only whole steps, so it
   * fills the box, and drawn thin with no arrows, as at that size they only hide its colours.
   */
  overview?: boolean
  /** A stretch of the route to emphasise. */
  highlight?: Pt[]
  /** Show draggable handles on the route's points, for editing, zoomed in close (see `EditHandles`). Sections are drawn on their true lines. */
  editable?: boolean
  /** Told, while `editable`, whether the handles are on the map: false when it is zoomed out too far for them. */
  onHandlesShown?: (shown: boolean) => void
  /** The point picked in the editor. */
  selectedPoint?: number | null
  onPointTap?: (index: number) => void
  onPointDrag?: (index: number, pos: Pt) => void
  onPointDrop?: (index: number, pos: Pt) => void
  onMidTap?: (segment: number) => void
  /** Tapping a section's line selects it, and says where on the map, in pixels from its top left corner. */
  selectable?: boolean
  onSectionTap?: (index: number, at: { x: number; y: number }, pos: Pt) => void
  /** Labelled marks along the route, such as where each named section starts. `on` is the one picked. */
  marks?: readonly { pos: Pt; label: string; on?: boolean }[]
  /** The map starts to move: panned, zoomed or fitted. */
  onMoveStart?: () => void
  /** The driver moved the map with their fingers, the wheel or keys: a drag, or a zoom (told at the start of each and at the end). Never called for the app's own moves: following a fix, fitting the route, `ViewCmd`. */
  onUserMove?: (kind: 'drag' | 'zoom') => void
  /** A labelled pin, for example where a stretch being painted starts. It is a ring in `color`, so it reads apart from the route's own markers. */
  pin?: { pos: Pt; label: string; color: string } | null
  view?: ViewCmd
  onTap?: (p: Pt) => void
  /** Preview the Drive's marker, which the preview moves along the route itself, every frame, without the map being drawn again (see Preview.tsx). */
  playback?: PlaybackHandles
  /**
   * Where the map opens: these points fitted in view, in place of the whole route, the first time it is fitted (as when Setup is opened at a stretch from
   * the preview). Only what is given when the map first appears counts; after that, a fit is of the whole route as usual.
   */
  startAt?: Pt[]
}

export function MapView({
  route,
  position,
  handled,
  reachM,
  follow,
  paused = false,
  fit = true,
  fitPosition,
  bottomFrac,
  bottomPx,
  drivenM,
  active,
  headingUp = false,
  heading = null,
  outsideCredit = false,
  overview = false,
  guide,
  next,
  turn,
  highlight,
  editable,
  onHandlesShown,
  selectedPoint = null,
  onPointTap,
  onPointDrag,
  onPointDrop,
  onMidTap,
  selectable,
  onSectionTap,
  marks,
  onMoveStart,
  onUserMove,
  pin,
  view,
  onTap,
  playback,
  startAt,
}: Props) {
  const start = position ?? route.points[0]
  // With nothing to show yet, open on Australia (decided once, when the map first appears).
  const [opensOnDefault] = useState(() => !start)
  // A part of the route to open on, fitted in place of the whole route the first time, then forgotten.
  const [opensOn, setOpensOn] = useState(() => (startAt && startAt.length > 1 ? startAt : null))
  // Each section is drawn from its own path, so a road driven twice shows both passes side by side.
  const views = useMemo(() => passViews(route, !!editable), [route, editable])
  const tracked = handled !== undefined
  // What alerts and what never does, which only the route's sides and stops decide: worked out once per route, not at every stop done.
  const alerting = useMemo(() => {
    if (!tracked) return null
    const occs = occurrences(route)
    return { occs: alertable(route, occs, reachM), quiet: quietHouseIds(route, occs, reachM) }
  }, [route, tracked, reachM])
  // A stop passed more than once only counts as finished when every pass of it that alerts is handled. A quiet no-throw house has no alert to be handled (it is in `alerting.quiet`, not here).
  const finished = useMemo(() => {
    if (!handled || !alerting) return null
    const done = new Map<string, boolean>()
    for (const o of alerting.occs) done.set(o.stop.id, (done.get(o.stop.id) ?? true) && handled.has(o.key))
    return done
  }, [alerting, handled])
  // Each section is cut where the driving has got to, so what is behind can be drawn faded and what is ahead as it was.
  const cut = drivenCut(drivenM)
  const drawn = useMemo(
    () =>
      views.map((v): Split => {
        // A section the cut has not moved in (all behind it, all ahead of it, or cut where it was) keeps its lines as they were.
        const share = cut === undefined ? -1 : drivenShare(cut, v.startM, v.endM)
        const last = splits.get(v)
        if (last && last.share === share) return last
        const parts = share < 0 ? { before: [] as Pt[], after: v.points } : splitPathAt(v.points, share * pathLength(v.points))
        const split = { view: v, share, before: parts.before.map(toLatLng), after: parts.after.map(toLatLng) }
        splits.set(v, split)
        return split
      }),
    [views, cut],
  )
  const highlightLine = useMemo(() => highlight?.map(toLatLng), [highlight])
  const hitLines = useMemo(() => (selectable ? views.map((v) => v.points.map(toLatLng)) : []), [views, selectable])
  const stopAt = useMemo(() => route.stops.map((s): [number, number] => [s.lat, s.lng]), [route.stops])
  // Each arrow knows how far along the route it is, so the ones already driven can be left off: a faded arrow among the bright ones is just a muddle.
  // An overview has none (see `drawsArrows`).
  const arrows = useMemo(() => {
    if (!drawsArrows(overview)) return []
    return views.flatMap((v) => {
      const length = pathLength(v.points)
      return arrowsAlong(v.points, 150).map((a, k) => ({
        ...a,
        at: toLatLng(a.pos),
        id: `${v.index}:${k}`,
        transit: v.side === 'transit',
        routeM: v.startM + (length ? (75 + 150 * k) / length : 0) * (v.endM - v.startM),
      }))
    })
  }, [views, overview])
  const styleOf = (side: Side): LineStyle => lineStyleFor(overview, side)
  // The round's own lines (see mapNext.ts), worked out on the lines as drawn, so each is on the pass it belongs to. Only the round gives any of them.
  const navigating = next !== undefined || turn !== undefined || guide !== undefined
  const lines = useMemo(() => (navigating ? drawnStretches(views) : NO_DRAWN), [views, navigating])
  // The bold line of the next part: where it runs moves on 10 m at a time, so between those it is the same line, handed over as it was.
  const nextSpan = nextWindow(next, previewEnd(lines))
  const nextFromM = nextSpan?.fromM ?? null
  const nextToM = nextSpan?.toM ?? null
  const nextLines = useMemo(() => {
    if (nextFromM === null || nextToM === null) return null
    const pieces = piecesBetween(lines, nextFromM, nextToM)
    const casing = pieces.map((p) => p.points.map(toLatLng))
    // Each part in its section's side colour: one line for each side, so the casing is under every one of them.
    const bySide: Partial<Record<Side, [number, number][][]>> = {}
    pieces.forEach((p, i) => (bySide[views[p.line].side] ??= []).push(casing[i]))
    return { casing, bySide }
  }, [lines, views, nextFromM, nextToM])
  // The turn the card shows, drawn big, and its arrowhead.
  const turnFrom = turn && Number.isFinite(turn.from) && Number.isFinite(turn.to) ? turn.from : null
  const turnTo = turnFrom !== null && turn ? turn.to : null
  const turnDrawn = useMemo(() => {
    if (turnFrom === null || turnTo === null) return null
    const pieces = turnPieces(lines, { from: turnFrom, to: turnTo })
    const last = pieces.at(-1)?.points
    const heading = last ? endBearing(last) : null
    return { line: pieces.map((p) => p.points.map(toLatLng)), head: last && heading !== null ? { at: toLatLng(last[last.length - 1]), icon: turnHeadIcon(heading) } : null }
  }, [lines, turnFrom, turnTo])
  // The chevrons along the bold line, but not on the turn drawn big, where white on white would only be a blur. Each is the one made before for its place.
  const chevrons = useMemo(() => {
    if (nextFromM === null || nextToM === null) return []
    let made = chevronsKept.get(lines)
    if (!made) {
      made = new Map()
      chevronsKept.set(lines, made)
    }
    const kept = made
    const onTurn = (m: number) => turnFrom !== null && turnTo !== null && m >= turnFrom - TURN_LEAD_M && m <= turnTo + TURN_LEAD_M
    return chevronsBetween(lines, nextFromM, nextToM)
      .filter((c) => !onTurn(c.routeM))
      .map((c) => {
        let chevron = kept.get(c.key)
        if (!chevron) {
          chevron = { key: c.key, at: toLatLng(c.pos), icon: chevronIcon(c.bearing) }
          kept.set(c.key, chevron)
        }
        return chevron
      })
  }, [lines, nextFromM, nextToM, turnFrom, turnTo])
  // The guide line back: its end, where the route was left, stays put while the phone, at its other end, moves. It is drawn from that end, so its
  // dashes stay where they are along it from there, and only those by the dot change as the phone moves.
  const guideAlong = guide && Number.isFinite(guide.along) ? guide.along : null
  const guideEnd = useMemo(() => {
    if (guideAlong === null) return null
    const end = drawnPlace(lines, guideAlong)
    return end ? toLatLng(end) : null
  }, [lines, guideAlong])
  const guideFromLat = guide?.from.lat
  const guideFromLng = guide?.from.lng
  const guideLine = useMemo(
    () => (guideEnd && guideFromLat !== undefined && guideFromLng !== undefined ? [[guideEnd, [guideFromLat, guideFromLng] as [number, number]]] : null),
    [guideEnd, guideFromLat, guideFromLng],
  )
  // The route's own arrows still to come, but for those on the bold line, which has its chevrons.
  const arrowsAhead = useMemo(
    () => arrows.filter((a) => isAhead(a.routeM, cut) && !(nextFromM !== null && nextToM !== null && a.routeM >= nextFromM && a.routeM < nextToM)),
    [arrows, cut, nextFromM, nextToM],
  )
  // What covers the bottom of the map, in pixels for a map of a given height. Null for the dot when nothing is said about it.
  const cover = useCallback((height: number) => bottomCover(height, bottomFrac, bottomPx), [bottomFrac, bottomPx])
  const coverKnown = bottomFrac !== undefined || bottomPx !== undefined
  // The driver's own moves of the map are told from the app's by what their fingers (or the wheel or keys) were doing just before.
  const [input] = useState(userInput)
  // Whether the next time the driver is followed the map goes to street level: the first time, and after the map has been fitted to the route.
  const street = useRef(true)
  const [clip, setClip] = useState<HTMLDivElement | null>(null)
  // How far the map is turned on the screen: house numbers go on the side of the house away from the road as it looks, not as it is on a map with north up.
  const turnedBy = headingUp && follow && heading !== null ? heading : 0
  const first = route.points[0]
  const last = route.points[route.points.length - 1]
  const ends = useMemo(() => (first && last ? { first: toLatLng(first), last: toLatLng(last) } : null), [first, last])
  // An out-and-back or a loop ends where it began: one label for both avoids one hiding the other.
  const endsWhereItStarts = !!first && !!last && route.points.length > 2 && haversine(first, last) < 25
  // What the handles do, kept up to date before any of the map's effects run (one of the handles' tells whether they show).
  const handleEvents = useRef<HandleEvents>({})
  useLayoutEffect(() => {
    handleEvents.current = { onTap: onPointTap, onDrag: onPointDrag, onDrop: onPointDrop, onMid: onMidTap, onShown: onHandlesShown }
  })
  return (
    <div className="map-clip" ref={setClip}>
      <MapContainer
        center={toLatLng(start ?? AUSTRALIA.center)}
        zoom={start ? 16 : AUSTRALIA.zoom}
        className="map"
        zoomControl={false}
        attributionControl={false}
        doubleClickZoom={false}
        {...mapOptions(overview)}
      >
        {/* Tiles are a bonus: offline they simply fail and the vector overlay still shows. */}
        <TileLayer
          url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &middot; <a href="https://www.openstreetmap.org/fixthemap">Fix the map</a>'
          maxZoom={19}
        />
        {!outsideCredit && <AttributionControl position="topleft" prefix={false} />}
        {/*
          The route's lines are in panes of their own, each drawn by its own renderer, so the panes' order is the stacking whatever order
          the lines came in: the emphasis, then what is behind the driver (faded), then the white casings, then the coloured lines still
          to come. What is ahead is always on top, at full strength, even on a road that is driven twice. Over them, on the round, are its
          own lines (the next part, the turn and the guide back) and their marks. All of them are under the overlay pane, which has the
          stops, marks and position, and the marker pane with the arrows and labels.
        */}
        <Pane name={LINE_PANES.highlight.name} style={{ zIndex: LINE_PANES.highlight.zIndex }}>
          {highlightLine && highlightLine.length > 1 && (
            <Polyline positions={highlightLine} pathOptions={kept('highlight', () => ({ ...LINE, color: '#000', weight: 18, opacity: 0.22, interactive: false }))} />
          )}
        </Pane>
        <Pane name={LINE_PANES.driven.name} style={{ zIndex: LINE_PANES.driven.zIndex }}>
          {drawn.map(({ view: v, before }) =>
            before.length > 1 ? (
              <Fragment key={v.index}>
                <Polyline
                  positions={before}
                  pathOptions={kept(`driven-casing ${overview} ${v.side}`, () => ({ ...LINE, color: '#fff', ...faded(styleOf(v.side).casing, DRIVEN_FADE), interactive: false }))}
                />
                <Polyline
                  positions={before}
                  pathOptions={kept(`driven ${overview} ${v.side}`, () => ({ ...LINE, color: SIDE_COLOR[v.side], ...faded({ opacity: 1, ...styleOf(v.side).line }, DRIVEN_FADE), interactive: false }))}
                />
              </Fragment>
            ) : null,
          )}
        </Pane>
        {/* White casings under every coloured line, so the line stays readable on any map background and one section's casing never cuts into another's line. */}
        <Pane name={LINE_PANES.aheadCasing.name} style={{ zIndex: LINE_PANES.aheadCasing.zIndex }}>
          {drawn.map(({ view: v, after }) =>
            after.length > 1 ? (
              <Polyline key={v.index} positions={after} pathOptions={kept(`ahead-casing ${overview} ${v.side}`, () => ({ ...LINE, color: '#fff', ...styleOf(v.side).casing, interactive: false }))} />
            ) : null,
          )}
        </Pane>
        <Pane name={LINE_PANES.ahead.name} style={{ zIndex: LINE_PANES.ahead.zIndex }}>
          {drawn.map(({ view: v, after }) =>
            after.length > 1 ? (
              <Polyline
                key={v.index}
                positions={after}
                pathOptions={kept(`ahead ${overview} ${v.side}`, () => ({ ...LINE, color: SIDE_COLOR[v.side], opacity: 1, ...styleOf(v.side).line, interactive: false }))}
              />
            ) : null,
          )}
        </Pane>
        {/*
          The round's own lines, each always there while the round gives any of them, with nothing to draw when it has none: a line added later
          would go over those already there, and they are to stay in this order, the next part under the turn and both under the guide back.
        */}
        {navigating && (
          <Pane name={LINE_PANES.next.name} style={{ zIndex: LINE_PANES.next.zIndex }}>
            <Polyline positions={nextLines?.casing ?? NO_LINE} pathOptions={kept('next-casing', () => ({ ...LINE, ...NEXT_LINE.casing, interactive: false }))} />
            {SIDES.map((side) => (
              <Polyline
                key={side}
                positions={nextLines?.bySide[side] ?? NO_LINE}
                pathOptions={kept(`next ${side}`, () => ({ ...LINE, color: SIDE_COLOR[side], opacity: 1, weight: NEXT_LINE.line.weight, interactive: false }))}
              />
            ))}
            <Polyline positions={turnDrawn?.line ?? NO_LINE} pathOptions={kept('turn-casing', () => ({ ...LINE, ...TURN_LINE.casing, interactive: false }))} />
            <Polyline positions={turnDrawn?.line ?? NO_LINE} pathOptions={kept('turn', () => ({ ...LINE, opacity: 1, ...TURN_LINE.line, interactive: false }))} />
            <Polyline positions={guideLine ?? NO_LINE} pathOptions={kept('guide-casing', () => ({ ...LINE, ...GUIDE_LINE.casing, interactive: false }))} />
            <Polyline positions={guideLine ?? NO_LINE} pathOptions={kept('guide', () => ({ ...LINE, opacity: 1, ...GUIDE_LINE.line, interactive: false }))} />
          </Pane>
        )}
        {/* Their marks: the chevrons along the next part, the turn's arrowhead and the ring where the route was left, under the stops and the dot. */}
        {navigating && <ChevronZoom />}
        {navigating && (
          <Pane name={NEXT_MARK_PANE.name} style={{ zIndex: NEXT_MARK_PANE.zIndex }}>
            {chevrons.map((c) => (
              <Marker key={c.key} position={c.at} icon={c.icon} interactive={false} keyboard={false} />
            ))}
            {turnDrawn?.head && <Marker position={turnDrawn.head.at} icon={turnDrawn.head.icon} interactive={false} keyboard={false} zIndexOffset={TURN_HEAD_Z} />}
            {guideEnd && <Marker position={guideEnd} icon={guideEndIcon()} interactive={false} keyboard={false} zIndexOffset={GUIDE_END_Z} />}
          </Pane>
        )}
        {/* The apartment blocks, over the lines and under the stops' circles and the driver's dot (see `BLOCK_PANE`). */}
        <Pane name={BLOCK_PANE.name} style={{ zIndex: BLOCK_PANE.zIndex }}>
          {route.stops.map((s, i) =>
            s.type === 'block' ? (
              <Marker key={s.id} position={stopAt[i]} icon={blockIcon(finished?.get(s.id) ?? false)} interactive={false} keyboard={false} />
            ) : null,
          )}
        </Pane>
        {selectable &&
          views.map((v, i) => (
            <Polyline
              key={`h${v.index}`}
              positions={hitLines[i]}
              pathOptions={kept('hit', () => ({ ...LINE, color: '#000', weight: 30, opacity: 0, bubblingMouseEvents: false }))}
              eventHandlers={{ click: (e) => onSectionTap?.(v.index, { x: e.containerPoint.x, y: e.containerPoint.y }, { lat: e.latlng.lat, lng: e.latlng.lng }) }}
            />
          ))}
        {arrowsAhead.map((a) => (
          <Marker key={a.id} position={a.at} icon={arrowIcon(a.bearing, a.transit)} interactive={false} keyboard={false} />
        ))}
        {route.points.length > 1 && ends && (
          <>
            <CircleMarker center={ends.first} radius={8} pathOptions={kept('start', () => ({ color: '#fff', weight: 3, fillColor: '#34c759', fillOpacity: 1, interactive: false }))} />
            <CircleMarker center={ends.last} radius={endsWhereItStarts ? 5 : 8} pathOptions={kept('end', () => ({ color: '#fff', weight: 3, fillColor: '#1c1c1e', fillOpacity: 1, interactive: false }))} />
            {!endsWhereItStarts && <Marker position={ends.first} icon={tagIcon('pin', 'Start', 'top')} interactive={false} keyboard={false} zIndexOffset={1100} />}
            <Marker position={ends.last} icon={tagIcon('pin', endsWhereItStarts ? 'Start & End' : 'End', 'top')} interactive={false} keyboard={false} zIndexOffset={1100} />
          </>
        )}
        {marks?.map((m, i) => (
          <Fragment key={`${i}${m.label}`}>
            {/* One where the route starts would hide the green dot there: it only has its label. */}
            {!(first && haversine(first, m.pos) < 12) && (
              <CircleMarker center={toLatLng(m.pos)} radius={m.on ? 9 : 7} pathOptions={{ color: '#fff', weight: 3, fillColor: '#007aff', fillOpacity: 1, interactive: false }} />
            )}
            <Marker position={toLatLng(m.pos)} icon={tagIcon('section', m.label, 'right', !!m.on)} interactive={false} keyboard={false} zIndexOffset={900} />
          </Fragment>
        ))}
        {pin && (
          <>
            <CircleMarker center={toLatLng(pin.pos)} radius={9} pathOptions={{ color: pin.color, weight: 5, fillColor: '#fff', fillOpacity: 1, interactive: false }} />
            {/* Below the pin, because the route's Start and End labels sit above theirs. */}
            <Marker position={toLatLng(pin.pos)} icon={tagIcon('pin', pin.label, 'bottom')} interactive={false} keyboard={false} zIndexOffset={1100} />
          </>
        )}
        {route.stops.map((s, i) => {
          const on = active?.includes(s.id) ?? false
          const number = on ? houseNumber(s) : null
          // The number goes on the side of the house away from the road, so it doesn't hide the road or the houses along it.
          const away = number ? screenPlace(awayBearing(route.points, s), turnedBy) : 'right'
          // A house that never alerts (nothing is thrown on its side) is no job to do or to have done: small and muted, as just a place on the map. Done is faded.
          const quiet = alerting?.quiet.has(s.id) ?? false
          const muted = quiet || (finished?.get(s.id) ?? false)
          return (
            <Fragment key={s.id}>
              {active?.[0] === s.id && (
                // The ring is clear of the corners of a block's square, which reach further than a circle's edge.
                <CircleMarker
                  center={stopAt[i]}
                  radius={s.type === 'block' ? 24 : 20}
                  pathOptions={kept(`ring ${s.type}`, () => ({ color: STOP_COLOR[s.type], weight: 4, fill: false, className: 'stop-ring', interactive: false }))}
                />
              )}
              {/* An apartment block is not a circle: it is the marker in its own pane, further up. */}
              {s.type !== 'block' && (
                <CircleMarker
                  center={stopAt[i]}
                  radius={quiet ? QUIET_RADIUS : 12}
                  pathOptions={kept(`stop ${s.type} ${muted}`, () => ({
                    color: '#fff',
                    weight: 3,
                    fillColor: STOP_COLOR[s.type],
                    fillOpacity: muted ? 0.3 : 1,
                    opacity: muted ? 0.6 : 1,
                    interactive: false,
                  }))}
                />
              )}
              {number && <HouseTag at={s} text={number} place={away} next={active?.[0] === s.id} />}
            </Fragment>
          )
        })}
        {position && (
          <>
            <CircleMarker center={toLatLng(position)} radius={22} pathOptions={{ stroke: false, fillColor: '#007aff', fillOpacity: 0.16, interactive: false }} />
            <CircleMarker center={toLatLng(position)} radius={9} pathOptions={{ color: '#fff', weight: 3.5, fillColor: '#007aff', fillOpacity: 1, interactive: false }} />
          </>
        )}
        {playback && <PlaybackMarker {...playback} />}
        {editable && <EditHandles points={route.points} selected={selectedPoint} events={handleEvents} />}
        <MapEvents onTap={onTap} onMoveStart={onMoveStart} />
        <UserMoves input={input} onUserMove={onUserMove} />
        {opensOnDefault && <FitRegion cover={cover} street={street} />}
        <ViewController view={view} cover={cover} street={street} />
        <ZoomAbout centre={!!follow && (headingUp || !paused)} />
        <HeadingUp on={headingUp && !!follow} heading={heading} clip={clip} cover={coverKnown ? cover : null} />
        {follow ? (
          <Follow pos={position} mode={headingUp ? 'heading' : 'north'} paused={paused} street={street} input={input} />
        ) : (
          fit && (
            <Fit
              points={opensOn ?? (fitPosition && position ? [...route.points, position] : route.points)}
              cover={cover}
              street={street}
              overview={overview}
              onFitted={opensOn ? () => setOpensOn(null) : undefined}
            />
          )
        )}
      </MapContainer>
    {headingUp && follow && heading !== null && <div className="heading-chevron" aria-hidden="true" />}
    </div>
  )
}
