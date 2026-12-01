import type { Side } from './types'

/**
 * Route colours on the map. These are the iOS system colours, and the map is always light. Transit is a rose-pink that none of
 * the throw sides, the stops or the guide line use: it reads on the light map tiles and on the dark screens round them, and it is
 * plainly not a side that gets papers.
 */
export const SIDE_COLOR: Record<Side, string> = { both: '#007aff', left: '#34c759', right: '#ff9500', transit: '#d6338a' }

/** Deeper shades of the same colours, so white text on the side pill stays readable at a glance. */
export const SIDE_PILL: Record<Side, string> = { both: '#0a6ae0', left: '#2b9a4a', right: '#cf6100', transit: '#b4246f' }

export const SIDE_LABEL: Record<Side, string> = { both: 'Both Sides', left: 'Port Side', right: 'Starboard Side', transit: 'Transit' }

/** The same in a word, for where there is little room. */
export const SIDE_SHORT: Record<Side, string> = { both: 'Both', left: 'Port', right: 'Starboard', transit: 'Transit' }

/**
 * The colour of each kind of stop on the map and in the list. An apartment block is a blue-green teal: not the blue of a bundle drop, the
 * red of a no-throw house, the purple of a request, nor the green of the left side (that one is a yellower green, and a line). It is drawn as
 * a rounded square with a building in it, not a circle, so it is told by its shape as well as its colour.
 */
export const STOP_COLOR = { bundle: '#007aff', nothrow: '#ff3b30', request: '#af52de', block: '#00897b' } as const

/**
 * An apartment block's glyph, as SVG shapes on the 24-unit grid of `Icon`, which has no building: a tall block with a window or two on
 * each floor and a door. The alert (when the side can't be told) and the map marker both draw it, as lines in the colour of the text.
 */
export const BLOCK_GLYPH =
  '<rect x="5" y="3" width="14" height="18" rx="1.5"/><path d="M8.5 7.5h1.5M14 7.5h1.5M8.5 11.5h1.5M14 11.5h1.5"/><path d="M10 21v-4h4v4"/>'

/** The class of an apartment block's marker on the map (see `block.css`): faded once the block is done. */
export const blockMarkClass = (done: boolean): string => (done ? 'block-mark done' : 'block-mark')

/** What is inside an apartment block's marker: a box (`.block-mark > span`, the rounded square) with the building in it, as lines in the colour of the text. */
export const BLOCK_MARK_HTML = `<span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${BLOCK_GLYPH}</svg></span>`

/** How big the marker's box is, in pixels (it is `.block-mark > span` in `block.css`): the icon is anchored at its middle. */
export const BLOCK_MARK_PX = 28

/**
 * The pane the apartment blocks' markers are drawn in: over the route's lines, and under the overlay pane with the other stops and the
 * driver's dot, so the dot is never hidden by a block as the driver passes it. (They are markers and not circles to
 * have a shape and a glyph, which a circle can't, and so are not in the overlay pane.)
 */
export const BLOCK_PANE = { name: 'block-marks', zIndex: 390 } as const

/** How a section is drawn: a white casing under a coloured line, so the line reads on any map background. */
export interface LineStyle {
  casing: { weight: number; opacity: number }
  line: { weight: number }
}

/**
 * A section is a solid line in its colour. Transit is wider, so the road between the places you deliver stands out and has room
 * for its direction arrows, and solid like the rest, not dotted: it is a road to follow, not something faint to ignore.
 */
export function lineStyle(side: Side): LineStyle {
  return side === 'transit' ? { casing: { weight: 12, opacity: 0.95 }, line: { weight: 8 } } : { casing: { weight: 10, opacity: 0.95 }, line: { weight: 6 } }
}

/** Leaflet's own panes stack by these z-indexes (its stylesheet): the tiles, then everything drawn on the overlay pane (stops, marks, the dot), then the markers (arrows, labels, handles). */
export const LEAFLET_Z = { tiles: 200, overlay: 400, markers: 600 } as const

/**
 * The panes the route's lines are drawn in, bottom to top. Each pane has its own renderer, so the order is the stacking, whatever
 * order the lines were added in: what is behind the driver (drawn faded) can never lie over what is still ahead, even on a road
 * that is driven twice, and every white casing is under every line. All of them are between the tiles and the overlay pane, so the
 * stops, marks and position stay on top of the lines.
 */
export const LINE_PANES = {
  highlight: { name: 'route-highlight', zIndex: 310 },
  driven: { name: 'route-driven', zIndex: 320 },
  aheadCasing: { name: 'route-ahead-casing', zIndex: 330 },
  ahead: { name: 'route-ahead', zIndex: 340 },
  /**
   * The round's own lines, over the route and under the apartment blocks, the stops and the driver's dot: the bold line of the next part of the
   * route, the turn the card shows drawn big on it, and the guide line back to where the route was left (see mapNext.ts). Only the round draws them.
   */
  next: { name: 'route-next', zIndex: 350 },
} as const

/**
 * The pane of the marks on the round's own lines: the chevrons along the bold line, the arrowhead of the turn and the ring where the route was left.
 * Over those lines and under the apartment blocks (`BLOCK_PANE`), the other stops and the driver's dot, so none of them is ever hidden by a mark, as the
 * route's direction arrows (in Leaflet's marker pane, over everything) can hide them. It has markers only: no lines, so no renderer of its own.
 */
export const NEXT_MARK_PANE = { name: 'route-next-marks', zIndex: 380 } as const

/** The dark of the round's own lines' casings: the iOS label colour, which reads on the light map and under every side's colour and white. */
export const NAV_DARK = '#1c1c1e'

/**
 * The colour of the guide line back to where the route was left, and of the ring there: an amber none of the sides, the stops or transit use. It
 * is close to the starboard side's orange, so the guide line is dashed, as no line of the route is (see `GUIDE_LINE`).
 */
export const GUIDE_COLOR = '#d97706'

/** How one of the round's own lines is drawn: a line in `color` (the side's colour, for the bold line), dashed by `dashArray` if given, on a dark casing wider than it. */
export interface NavLineStyle {
  casing: { color: string; weight: number; opacity: number }
  line: { color?: string; weight: number; dashArray?: string }
}

/**
 * The bold line of the next part of the route: the side's colour, wider than the route's own line, on a dark casing wider than any of the route's
 * white ones, so the way on from where the app has you stands out from the streets that cross it or run beside it, which are drawn the same as each other.
 */
export const NEXT_LINE: NavLineStyle = { casing: { color: NAV_DARK, weight: 16, opacity: 0.85 }, line: { weight: 10 } }

/** The turn the card shows, drawn big on the bold line: white on a dark casing, so it reads apart from every side's colour. */
export const TURN_LINE: NavLineStyle = { casing: { color: NAV_DARK, weight: 14, opacity: 0.9 }, line: { color: '#ffffff', weight: 8 } }

/**
 * The guide line back to where the route was left: long amber dashes on a solid dark casing, bold enough to follow at a glance. The dashes tell it
 * from a street of the route on the starboard side, whose orange is near its amber, and from the bold line of the next part, which it meets at the
 * place left (with round ends 6 px wide, each dash shows about 16 px long, with 8 px of the casing between).
 */
export const GUIDE_LINE: NavLineStyle = { casing: { color: NAV_DARK, weight: 10, opacity: 0.85 }, line: { color: GUIDE_COLOR, weight: 6, dashArray: '10 14' } }
