import { haversine } from './geo'
import { barCover } from './roundView'
import type { Pt } from './types'

/*
 * How Setup lays out its map and the panel over it, kept apart from the screen so it can be tested: the three heights of the panel and what a
 * drag or a tap on it does, how much of the map it covers, where the zoom buttons zoom about, which of the route's points get handles while it
 * is drawn, and the one line the bar of a tool says.
 */

/** How much of the screen the panel takes: just its step names (or the bar of the tool in use), about half the screen, or nearly all of it. */
export type SheetSize = 'peek' | 'half' | 'full'

/** Every size the panel can be, smallest first. */
export const SHEET_SIZES: readonly SheetSize[] = ['peek', 'half', 'full']

/** How far, in pixels, a finger must go up or down the grabber or the panel's head for it to be a swipe and not a tap. */
export const SWIPE_PX = 24

/** How long the panel takes to change height, in milliseconds: its transition in index.css (0.3 s), with a little to spare. */
export const SHEET_SETTLE_MS = 350

/**
 * The size a swipe or a tap takes the panel to. `dy` is how far the finger went down the screen (less than 0 is up), and `sizes` are the sizes the
 * panel can be, smallest first. A swipe up of more than `SWIPE_PX` is one size up, a swipe down one size down, and at the end there is nowhere to go.
 * Anything shorter is a tap, which from the smallest size is one size up and from any other one size down: peek to half, half to peek, full to half.
 * With only two sizes a tap goes from one to the other. A size it is not allowed to be is taken as the smallest.
 */
export function nextSheetSize(size: SheetSize, dy: number, sizes: readonly SheetSize[] = SHEET_SIZES): SheetSize {
  const at = Math.max(0, sizes.indexOf(size))
  const last = sizes.length - 1
  if (dy < -SWIPE_PX) return sizes[Math.min(last, at + 1)]
  if (dy > SWIPE_PX) return sizes[Math.max(0, at - 1)]
  return tapGrows(size, sizes) ? sizes[Math.min(last, at + 1)] : sizes[Math.max(0, at - 1)]
}

/** Whether a tap on the grabber makes the panel bigger: only from its smallest size. The grabber's name for a screen reader says so (Show more, or Show less). */
export function tapGrows(size: SheetSize, sizes: readonly SheetSize[] = SHEET_SIZES): boolean {
  return Math.max(0, sizes.indexOf(size)) === 0 && sizes.length > 1
}

/** From this width of screen up, the panel is a column down the left of the map (see the end of index.css), and covers none of its bottom. */
export const SIDE_PANEL_MIN_PX = 700

/**
 * How many pixels along the bottom of the map the panel covers, from the width of the screen, where it ends and where the panel's top is. None when
 * the panel is a column at the side, and none when that can't be measured (as before anything is laid out).
 */
export function sheetCover(screenWidth: number, screenBottom: number, sheetTop: number): number {
  if (screenWidth >= SIDE_PANEL_MIN_PX) return 0
  return barCover(screenBottom, sheetTop) ?? 0
}

/** The share of the screen the panel takes at its usual height on a phone, which it opens at (`max-height` of `.sheet` in index.css). */
export const SHEET_HALF_FRAC = 0.52

/** The same while a tool is in use, when the panel is a little shorter (`max-height` of `.sheet.compact` in index.css). */
export const SHEET_COMPACT_FRAC = 0.44

/**
 * A first guess at what the panel covers, before it has been measured: what it takes at its usual height on a screen of this size, the
 * shorter one (`compact`) while a tool is in use. It is only the most it can be (a short panel covers less), and the map is fitted to what is
 * measured as soon as that is known.
 */
export function sheetCoverGuess(width: number, height: number, compact = false): number {
  if (!(width > 0) || !(height > 0) || width >= SIDE_PANEL_MIN_PX) return 0
  return Math.round(height * (compact ? SHEET_COMPACT_FRAC : SHEET_HALF_FRAC))
}

/**
 * How many pixels along the bottom of the map are kept clear when it is fitted to something or centred on it: what the panel covers (`cover`,
 * measured), except at full height, where it is no more than the panel covers at its usual height (`sheetCoverGuess`). At full height the panel
 * leaves only a strip at the top of the map, too small to fit a stretch or the route in (Leaflet would zoom right in), so what is shown then
 * is placed for when the panel comes back down.
 */
export function fitCover(size: SheetSize, cover: number, width: number, height: number, compact = false): number {
  return size === 'full' ? Math.min(cover, sheetCoverGuess(width, height, compact)) : cover
}

/** The middle of the part of a map of this size that `coverPx` pixels along its bottom leave clear, in pixels from its top left corner: where Setup's zoom buttons zoom about. */
export function clearMiddle(width: number, height: number, coverPx: number): { x: number; y: number } {
  const w = Number.isFinite(width) ? Math.max(0, width) : 0
  const h = Number.isFinite(height) ? Math.max(0, height) : 0
  const cover = Number.isFinite(coverPx) ? Math.min(h, Math.max(0, coverPx)) : 0
  return { x: Math.round(w / 2), y: Math.round((h - cover) / 2) }
}

/** Handles to move points and to add them are drawn only at this zoom or closer. Further out they lie on top of one another all along the route. */
export const HANDLE_MIN_ZOOM = 16

/** How far past each edge of the screen handles are still drawn, as a share of its width or height, so a short pan finds them already there. */
export const HANDLE_MARGIN = 0.25

/** Stretches between two points shorter than this, in metres, are too short for a "+" handle. */
export const MID_HANDLE_MIN_M = 30

/** The part of the world on the screen: its south, west, north and east edges, in degrees. */
export interface ViewBox {
  south: number
  west: number
  north: number
  east: number
}

/**
 * Which of the route's points get a handle to drag, and which of the stretches between them (by the index of the point they start at) a "+" to
 * add a point, with the map at `zoom` showing `view`. None at all further out than `HANDLE_MIN_ZOOM` (null, so the screen can say to zoom in);
 * closer in, those in view or within `HANDLE_MARGIN` of it, a "+" by where its middle is, and only on a stretch of `MID_HANDLE_MIN_M` or more.
 */
export function handlesInView(points: readonly Pt[], zoom: number, view: ViewBox): { points: number[]; mids: number[] } | null {
  if (!(zoom >= HANDLE_MIN_ZOOM)) return null
  const padLat = (view.north - view.south) * HANDLE_MARGIN
  const padLng = (view.east - view.west) * HANDLE_MARGIN
  const south = view.south - padLat
  const north = view.north + padLat
  const west = view.west - padLng
  const east = view.east + padLng
  const inside = (lat: number, lng: number) => lat >= south && lat <= north && lng >= west && lng <= east
  const shown: number[] = []
  const mids: number[] = []
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    if (inside(p.lat, p.lng)) shown.push(i)
    const q = points[i + 1]
    if (q && inside((p.lat + q.lat) / 2, (p.lng + q.lng) / 2) && haversine(p, q) >= MID_HANDLE_MIN_M) mids.push(i)
  }
  return { points: shown, mids }
}

/**
 * Whether a tap on a stretch's card in the Throw Side list was on its side buttons (the card's only segmented control), which change its side,
 * rather than on the card to see the stretch on the map. `target` is what the tap landed on.
 */
export function onSideButtons(target: EventTarget | null): boolean {
  const at = target as { closest?: (selector: string) => unknown } | null
  return typeof at?.closest === 'function' && at.closest('.segmented') != null
}

/** What a tap on Setup's map does: nothing of its own, add to the route, paint a side along it, place a stop, or start a named section. */
export type SetupTool = 'none' | 'draw' | 'paint' | 'place' | 'split'

/** What is going on with the tool, for its bar to say. */
export interface ToolState {
  /** The route has this many points. */
  points: number
  /** The handles to move points are on the map (see `handlesInView`). */
  handles: boolean
  /** A road is being looked up for the last tap. */
  finding: boolean
  /** The part being painted has had its first end tapped. */
  paintStarted: boolean
}

/**
 * The one short line the bar of a tool says, at the top of the panel, beside its Done button: so with the panel down to just that bar the tool can
 * still be used and finished. More of what to do is in the panel itself.
 */
export function toolHint(tool: SetupTool, state: ToolState): string {
  switch (tool) {
    case 'draw':
      if (state.finding) return 'Finding the road…'
      return state.points > 0 && !state.handles ? 'Zoom in to move points' : 'Tap the map to add points'
    case 'paint':
      return state.paintStarted ? 'Now tap the route where it ends' : 'Tap the route where it starts'
    case 'place':
      return 'Tap the map to place the stop'
    case 'split':
      return 'Tap the route where the section starts'
    case 'none':
      return ''
  }
}
