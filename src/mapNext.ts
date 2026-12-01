import { angleBetween, bearing, haversine } from './geo'
import { DRIVEN_STEP_M } from './mapHeading'
import type { LeftAt, OffState } from './offRoute'
import { PASS_OFFSET_M } from './passes'
import { headingOn, markerAt, previewEnd, stretchAt, type DrawnStretch } from './playback'
import { pointAt } from './turns'
import type { Pt } from './types'

/*
 * Where the round's map says you are going. The route is drawn the same everywhere it is still to come, so the street you are on and a later street
 * that crosses it or runs beside it look alike, and the place the app has you was only where the faded part ended. So the map draws the next part of
 * the route from where the app has you as a bold line, with chevrons along it pointing the way to drive, and the turn the card shows drawn big.
 * After a wrong turn the line stays at the place you left, with the guide line back to it, so it is never drawn on from somewhere the app has only
 * guessed, and nor is the turn. Everything here is pure: which part of the drawn lines it covers, where the chevrons go, where the line starts and
 * when there is none. The map draws it (MapView.tsx), and the round says where it starts (Round.tsx).
 */

/** How much of the route the bold line covers, in metres, from where it starts. */
export const NEXT_AHEAD_M = 300
/** The bold line starts at a multiple of this many metres along the route, so it is drawn again only every 10 m, as the faded part is (see `drivenCut`). */
export const NEXT_STEP_M = DRIVEN_STEP_M
/** The chevrons along the bold line are this far apart, in metres, at multiples of it along the route, so as the line moves on the ones on it stay put. */
export const CHEVRON_EVERY_M = 30
/**
 * A chevron within this many metres of an earlier part of the bold line going the other way is on a part drawn over it, and is left off. Where the
 * route goes into a court and back out within one section, both ways are drawn on the one line, and their chevrons would otherwise point in, out,
 * in, out every 10 m or so. It is half the gap a pass driven again in a section of its own is drawn beside the first (`PASS_OFFSET_M`), so the
 * chevrons of such a pass, on a line of its own, stay.
 */
export const CHEVRON_OVER_M = PASS_OFFSET_M / 2
/** How far apart, in metres along the route, the bold line is looked at for a part of it drawn over an earlier part. */
const OVER_STEP_M = 5
/** Zoomed out further than this, the chevrons are left off the map (see `ChevronZoom` in MapView.tsx): 30 m apart is then 7 px or less, and they run together over the side's colour. */
export const NEXT_CHEVRON_MIN_ZOOM = 16
/** The turn the card shows is drawn from this far before its swing starts to this far after it ends, in metres, so the roads in and out of it show. */
export const TURN_LEAD_M = 30
/** The phone's heading agrees with the route when it is within this many degrees of the way the route runs somewhere near the place the app has you. */
export const NEXT_HEADING_DEG = 60
/** ...somewhere within this many metres either side of that place along the route, so a heading that lags a corner, or leads it, still agrees. */
export const NEXT_HEADING_NEAR_M = 20
/** Slower than this, in metres a second, the phone's heading is not weighed: it wanders when the car is stopped or creeping, at a drop say. */
export const NEXT_HEADING_MIN_MPS = 2

/** A part of one section's line as the map draws it: which section (its place in the list), from where to where along the route, in metres, and its points. */
export interface DrawnPiece {
  line: number
  fromM: number
  toM: number
  points: Pt[]
}

/** How far along a section's drawn line a place `m` metres along the route is: the same share of the way along it as along the section (see `markerAt`). */
function drawnAt(d: DrawnStretch, m: number): number {
  const length = d.cum[d.cum.length - 1] ?? 0
  const span = d.endM - d.startM
  return span > 0 ? Math.min(1, Math.max(0, (m - d.startM) / span)) * length : 0
}

/** The first point of a line further along it than `at` metres, by how far along it each point is: the line's length when there is none. */
function firstAfter(cum: readonly number[], at: number): number {
  let lo = 0
  let hi = cum.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (cum[mid] > at) hi = mid
    else lo = mid + 1
  }
  return lo
}

/** The part of a drawn line from `a` to `b` metres along it (not along the route), with the points between: none when it has no length. */
function sliceLine(d: DrawnStretch, a: number, b: number): Pt[] {
  if (!(b > a) || d.points.length < 2) return []
  const out = [pointAt(d.points, d.cum, a)]
  for (let i = firstAfter(d.cum, a); i < d.points.length && d.cum[i] < b; i++) out.push(d.points[i])
  out.push(pointAt(d.points, d.cum, b))
  return out
}

/**
 * The parts of the lines the map draws (see `drawnStretches`) between `fromM` and `toM` metres along the route, one for each section they cover, in
 * order. Each is on its section's line as drawn, so on a road driven twice it is on the pass the place belongs to, beside the other, and not between
 * the two. A section the stretch only touches at an end, or one with no length, gives none.
 */
export function piecesBetween(drawn: readonly DrawnStretch[], fromM: number, toM: number): DrawnPiece[] {
  const out: DrawnPiece[] = []
  if (!(toM > fromM) || !drawn.length) return out
  for (let i = Math.max(0, stretchAt(drawn, fromM)); i < drawn.length; i++) {
    const d = drawn[i]
    if (d.startM >= toM) break
    const from = Math.max(fromM, d.startM)
    const to = Math.min(toM, d.endM)
    if (!(to > from)) continue
    const points = sliceLine(d, drawnAt(d, from), drawnAt(d, to))
    if (points.length > 1) out.push({ line: i, fromM: from, toM: to, points })
  }
  return out
}

/** Less of the route than this, in metres, is nothing to draw: what is left of it past the last multiple of `NEXT_STEP_M` can be a hair, by rounding. */
const NOTHING_M = 1

/**
 * Where the bold line runs, in metres along the route, for a line that starts at `anchor`: from there, rounded down to a multiple of `NEXT_STEP_M`,
 * for `NEXT_AHEAD_M`, and no further than the end of the route (`routeEnd`). Null with nowhere to start (no anchor, or one that is not a number) and
 * at the end of the route, where nothing is left to draw.
 */
export function nextWindow(anchor: number | null | undefined, routeEnd: number): { fromM: number; toM: number } | null {
  if (anchor === null || anchor === undefined || !Number.isFinite(anchor) || !(routeEnd > 0)) return null
  const fromM = Math.min(Math.floor(Math.max(0, anchor) / NEXT_STEP_M) * NEXT_STEP_M, routeEnd)
  const toM = Math.min(fromM + NEXT_AHEAD_M, routeEnd)
  return toM - fromM >= NOTHING_M ? { fromM, toM } : null
}

/** The bold line from `anchor` (see `nextWindow`), as the parts of the drawn lines it covers, with where it runs; null when there is none. */
export function nextPart(drawn: readonly DrawnStretch[], anchor: number | null | undefined): { fromM: number; toM: number; pieces: DrawnPiece[] } | null {
  const window = nextWindow(anchor, previewEnd(drawn))
  if (!window) return null
  return { ...window, pieces: piecesBetween(drawn, window.fromM, window.toM) }
}

/** A chevron on the bold line: `key` is which multiple of `CHEVRON_EVERY_M` along the route it is at, the same however the line has moved on. */
export interface Chevron {
  key: number
  routeM: number
  pos: Pt
  /** The way the route goes there, in degrees clockwise from north: the way the chevron points. */
  bearing: number
}

/** Where the drawn lines are `routeM` metres along the route, and the way the route runs there; null where there is no line, or no way to point. */
function placeOn(drawn: readonly DrawnStretch[], routeM: number): { pos: Pt; bearing: number } | null {
  const d = drawn[stretchAt(drawn, routeM)]
  if (!d || d.points.length < 2) return null
  const at = drawnAt(d, routeM)
  const heading = headingOn(d.points, d.cum, at)
  return heading === null ? null : { pos: pointAt(d.points, d.cum, at), bearing: heading }
}

/**
 * The chevrons along the bold line from `fromM` to `toM` metres along the route: one at each multiple of `every` metres in it, on the drawn line, pointing
 * the way the route runs there. They are at the same places along the route whatever the line's start, so as it moves on 10 m only one goes at its
 * start and one comes at its end now and then. None where the line has no way to point. One on a part of the line drawn over an earlier part of it
 * going the other way (within `CHEVRON_OVER_M` of it, and more than 90 degrees from it) is left off, so where the line runs into a court and back
 * out over itself only the way in is shown, and the way out once you are on it. The line counts from one spacing before its start, so the chevron
 * pointing back out over the place you have just passed does not come up beside you.
 */
export function chevronsBetween(drawn: readonly DrawnStretch[], fromM: number, toM: number, every = CHEVRON_EVERY_M): Chevron[] {
  const out: Chevron[] = []
  if (!drawn.length || !(every > 0) || !(toM > fromM)) return out
  // The line as it runs, every few metres, to find where it is drawn over itself.
  const line: { routeM: number; pos: Pt; bearing: number }[] = []
  for (let m = Math.max(0, fromM - every); m < toM; m += OVER_STEP_M) {
    const p = placeOn(drawn, m)
    if (p) line.push({ routeM: m, ...p })
  }
  for (let k = Math.ceil(fromM / every); k * every < toM; k++) {
    const routeM = k * every
    const p = placeOn(drawn, routeM)
    if (!p) continue
    const over = line.some((e) => e.routeM < routeM && angleBetween(e.bearing, p.bearing) > 90 && haversine(e.pos, p.pos) <= CHEVRON_OVER_M)
    if (!over) out.push({ key: k, routeM, ...p })
  }
  return out
}

/** The turn the card shows, drawn big: from `TURN_LEAD_M` before its swing starts to as far after it ends, on the drawn lines, within the route. */
export function turnPieces(drawn: readonly DrawnStretch[], turn: { from: number; to: number }): DrawnPiece[] {
  const end = previewEnd(drawn)
  return piecesBetween(drawn, Math.max(0, turn.from - TURN_LEAD_M), Math.min(end, turn.to + TURN_LEAD_M))
}

/** How far back from the end of a line its last heading is taken, in metres: enough to be clear of a point or two drawn close together. */
const END_BACK_M = 6

/** The way a line heads at its end, in degrees clockwise from north, over its last few metres (where an arrowhead points). Null for one with no length. */
export function endBearing(points: readonly Pt[]): number | null {
  const end = points[points.length - 1]
  if (!end) return null
  let walked = 0
  for (let i = points.length - 2; i >= 0; i--) {
    walked += haversine(points[i], points[i + 1])
    if (walked >= END_BACK_M || i === 0) return walked < 0.5 ? null : bearing(points[i], end)
  }
  return null
}

/** Where on the drawn lines a place `along` metres along the route is: on the pass it belongs to, on a road driven twice. Null with no lines. */
export const drawnPlace = (drawn: readonly DrawnStretch[], along: number): Pt | null => markerAt(drawn, along)?.pos ?? null

/**
 * Where the route was left, while the app is keeping it: off the route, being taken back, back on it somewhere else and waiting to hear what to do,
 * or on it at a place further along than the ground from the place left explains (a jump held until it has gone on long enough to ask about). Null
 * while you are following the route, where the place left is only where you are.
 */
export function heldPlace(off: Pick<OffState, 'phase' | 'near' | 'left'>): LeftAt | null {
  if (!off.left) return null
  return off.phase !== 'on' || off.near > 0 ? off.left : null
}

/** Whether two places left are the same place: offRoute moves the place left only to a new one, from a fix it follows the route from. */
const samePlace = (a: LeftAt, b: LeftAt): boolean => a.along === b.along && a.furthest === b.furthest && a.at.lat === b.at.lat && a.at.lng === b.at.lng

/**
 * The place left that the map keeps (see `heldPlace`), from the one it kept at the fix before (`kept`, null for none) and where offRoute is now. Once a
 * jump along the route is held, the place left is kept as long as offRoute keeps it unchanged with the phone on the route. A fix that offRoute can't
 * put on the route (40 to 50 m out, a poor one, or the tracker in doubt) makes it count the jump's fixes afresh, so for that fix it says nothing is
 * held, but it keeps the place left, which only a fix it follows the route from moves; and the next fix on the route at the new place holds the jump
 * again. Without this the bold line would go for that fix to the place the app has only guessed, and the guide line with it, and then come back.
 * The same one comes back while it is the same place, so the round can tell when it has changed.
 */
export function keptPlace(kept: LeftAt | null, off: Pick<OffState, 'phase' | 'near' | 'left'>): LeftAt | null {
  const held = heldPlace(off)
  const left = held ?? (off.phase === 'on' ? off.left : null)
  if (kept && left && samePlace(kept, left)) return kept
  return held
}

/**
 * Whether the phone's heading agrees with the way the route runs at `along` metres along it (`track`: how far along the route each point is, and the
 * bearing of each piece between). It agrees when it is within `NEXT_HEADING_DEG` of the bearing of any piece of route within `NEXT_HEADING_NEAR_M`
 * either side, so a car coming into a corner, or out of it with its heading a little behind, agrees. A heading that is not known, or one given
 * while the phone says it is going slower than `NEXT_HEADING_MIN_MPS`, is not weighed (it agrees): stopped at a drop, it says nothing about where
 * the car is going. So does a route with no pieces to go by.
 */
export function headingAgrees(track: { cum: readonly number[]; bearings: readonly number[] }, along: number, heading: number | null, speed: number | null): boolean {
  if (heading === null || !Number.isFinite(heading) || !Number.isFinite(along)) return true
  if (speed !== null && speed < NEXT_HEADING_MIN_MPS) return true
  let seen = false
  for (let i = Math.max(0, firstAfter(track.cum, along - NEXT_HEADING_NEAR_M) - 1); i < track.bearings.length; i++) {
    const start = track.cum[i]
    const end = track.cum[i + 1]
    if (start > along + NEXT_HEADING_NEAR_M) break
    if (!(end > start) || end < along - NEXT_HEADING_NEAR_M) continue
    seen = true
    if (angleBetween(heading, track.bearings[i]) <= NEXT_HEADING_DEG) return true
  }
  return !seen
}

/** Where the app has you, for the bold line: how far along the route, whether the phone is on the route with a fix good enough to say (as for the turn card), and whether its heading agrees with the route there. */
export interface NextHere {
  along: number
  onTrack: boolean
  agrees: boolean
}

/**
 * Where along the route, in metres, the bold line starts: the place you left the route while the app is keeping it (`held`: by default as `heldPlace`
 * says, and on the round as `keptPlace` does), so after a wrong turn the line stays where you left and the part skipped is not shown as the way on;
 * where the app has you while you are following the route (`here`), on it with a good fix and going its way; and otherwise nowhere (null), as the app
 * does not know where on the route you are.
 */
export function nextAnchor(off: Pick<OffState, 'phase' | 'near' | 'left'>, here: NextHere | null, held: LeftAt | null = heldPlace(off)): number | null {
  if (held) return Number.isFinite(held.along) ? held.along : null
  if (off.phase !== 'on' || !here || !here.onTrack || !here.agrees || !Number.isFinite(here.along)) return null
  return here.along
}

/** How far the map draws the route as driven: as far as you have got, but no further than you had got at the place left while the app is keeping it, so the part skipped stays bright, with its arrows. */
export const mapDrivenM = (driven: number, held: Pick<LeftAt, 'furthest'> | null): number =>
  held && Number.isFinite(held.furthest) ? Math.min(driven, held.furthest) : driven
