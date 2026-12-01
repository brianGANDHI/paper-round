import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { addedOffRouteNote } from './addedStops'
import { alertable, quietReachFor, sideNote, stopsWithoutSide, unthrownBlocks, unthrownNote } from './alerts'
import { useDialogs } from './confirm'
import { useGps } from './device'
import { sideChangeSentence } from './driveEdit'
import { SIDE_COLOR, SIDE_LABEL } from './colors'
import { alongPath, cumulativeDistances, haversine, occurrences, pathBetween, sideAt, simplify } from './geo'
import { searchPlaces } from './geocode'
import { Icon } from './Icon'
import { MapView, type ViewCmd } from './MapView'
import { addSection, MAX_SECTIONS, removeSection, renameSection, resolveSections, SECTION_GAP_M, sectionPoint, sectionStatus } from './namedSections'
import { passesAt, passLabel } from './passChoice'
import { passNote, passViews } from './passes'
import type { Spot } from './placement'
import { RouteTab } from './RouteTab'
import {
  appendPoint,
  blocksToUsual,
  cleanAddress,
  cleanLabel,
  cleanNote,
  deletedNote,
  deletePoint,
  deleteSection,
  deleteWarning,
  formatDistance,
  hasPapers,
  insertPoint,
  movePoint,
  nearestOnRoute,
  ON_ROUTE_M,
  otherSide,
  paintStretch,
  parseQty,
  qtyProblem,
  removeLastPoint,
  removeSplit,
  repeatSection,
  routeLength,
  sections,
  segmentCount,
  setSectionSide,
  stopAt,
  unusualBlocks,
  updateStop,
  USUAL_BLOCK_PAPERS,
  type RepeatMode,
} from './routeEdit'
import { ZoomGlyph } from './RoundBar'
import { clearMiddle, fitCover, SHEET_SETTLE_MS, sheetCover, sheetCoverGuess, toolHint, type SetupTool, type SheetSize } from './setupView'
import { SidePopover } from './SidePopover'
import { SectionsTab } from './SectionsTab'
import { SidesTab } from './SidesTab'
import { StopsTab } from './StopsTab'
import { loadAlertDistance, loadFollowRoads, saveFollowRoads } from './storage'
import { ToolBar } from './ToolBar'
import { transitNotice, type TransitResult } from './transit'
import { TransitDialog } from './TransitDialog'
import { Banner, Segmented, Sheet } from './ui'
import { useRoadFollow } from './useRoadFollow'
import type { NamedSection, Pt, Route, Side, Stop, StopType, TurnStreet } from './types'

type Tab = 'route' | 'sides' | 'stops' | 'sections'
/** What a tap on the map does. */
type Tool = SetupTool

const TAB_OPTIONS: { value: Tab; label: string }[] = [
  { value: 'route', label: 'Route' },
  { value: 'sides', label: 'Throw Side' },
  { value: 'stops', label: 'Stops' },
  { value: 'sections', label: 'Sections' },
]

const MIN_STEP_M = 5
const MAX_ACCURACY_M = 30
const SIMPLIFY_M = 3

interface Props {
  route: Route
  onChange: (r: Route) => void
  /** The route's named sections, and a change to them. Naming parts of the route doesn't touch the route or the round. */
  sections: readonly NamedSection[]
  onSections: (next: NamedSection[]) => void
  /** The street names found for the route's turns, and a change to them. */
  streets: readonly TurnStreet[]
  onStreets: (next: TurnStreet[], forPoints?: Pt[]) => void
  /** The order the driver drops the bundles in (stop ids), and a change to it. It is not part of the route, so editing the route keeps it. */
  bundleOrder?: readonly string[]
  onBundleOrder: (order: string[]) => void
  /** Setup opens on the Throw Side step with this stretch picked and in view, as Edit in Setup from Preview the Drive asks. */
  stretch?: number | null
  /** Back to the preview of the drive that was left for Setup, where it was. Left out when none was. */
  onBackToPreview?: () => void
}

export function Setup({
  route,
  onChange,
  sections: named,
  onSections,
  streets,
  onStreets,
  bundleOrder,
  onBundleOrder,
  stretch: openAt = null,
  onBackToPreview,
}: Props) {
  const [tab, setTab] = useState<Tab>(openAt !== null ? 'sides' : 'route')
  const [tool, setTool] = useState<Tool>('none')
  /** How tall the panel over the map is. It opens at half, with the map above it. */
  const [size, setSize] = useState<SheetSize>('half')
  const [notice, setNoticeNow] = useState<string | null>(null)
  /** A note shows at the top of the panel, which comes up from just its step names so it is seen. */
  const setNotice = useCallback((note: string | null) => {
    setNoticeNow(note)
    if (note) setSize((s) => (s === 'peek' ? 'half' : s))
  }, [])
  const [view, setView] = useState<ViewCmd>()
  const [focus, setFocus] = useState<number | null>(openAt)
  const [recording, setRecording] = useState(false)
  const [trace, setTrace] = useState<Pt[]>([])
  const [stopType, setStopType] = useState<StopType>('nothrow')
  const [stopQty, setStopQtyNow] = useState('')
  /** Whether the Papers box holds the two filled in for an apartment block, not typed in since: only that two goes when another kind is chosen (see `papersFor`). */
  const [stopQtyFilled, setStopQtyFilled] = useState(false)
  const setStopQty = (q: string, filled = false) => {
    setStopQtyNow(q)
    setStopQtyFilled(filled)
  }
  const [stopNote, setStopNote] = useState('')
  const [stopLabel, setStopLabel] = useState('')
  const [stopAddress, setStopAddress] = useState('')
  /** The side new points are drawn on, and the side painted onto a stretch. */
  const [brush, setBrush] = useState<Side>('both')
  /** Taps follow roads instead of joining with straight lines. Needs internet, so it is the drawer's choice. */
  const [follow, setFollow] = useState(loadFollowRoads)
  /** The dialog that routes between two typed addresses. */
  const [addressOpen, setAddressOpen] = useState(false)
  /** The section tapped on the map, and where, while the box for choosing its side is open. */
  const [pick, setPick] = useState<{ index: number; at: Spot; route: Route } | null>(null)
  const [selectedPoint, setSelectedPoint] = useState<number | null>(null)
  /** A point being dragged: shown at its new place until it is dropped. */
  const [drag, setDrag] = useState<{ index: number; pos: Pt } | null>(null)
  /** Where the stretch being painted starts, once its first end is tapped. */
  const [paintStart, setPaintStart] = useState<Pt | null>(null)
  /** How far from the route a no-throw house can be kept quiet, as on the round: it goes with the alert distance chosen there (see `quietReachFor`). */
  const [reachM] = useState(() => quietReachFor(loadAlertDistance()))
  const { fix, error } = useGps(true)
  /** The named section picked, in the list or on the map. */
  const [sectionFocus, setSectionFocus] = useState<string | null>(null)
  const { confirm, choose, prompt, dialog } = useDialogs()
  const roads = useRoadFollow({ route, side: brush, active: tool === 'draw' && follow, onRoute: onChange, onNotice: setNotice })
  const lastRef = useRef<Pt | null>(null)
  const viewKey = useRef(0)
  const moved = useRef(false)
  const dragFrame = useRef(0)
  const dragNext = useRef<{ index: number; pos: Pt } | null>(null)
  /** Whether the handles to move points are on the map while drawing: not when it is zoomed out too far for them. */
  const [handlesShown, setHandlesShown] = useState(true)
  const screenRef = useRef<HTMLDivElement>(null)
  const sheetRef = useRef<HTMLElement>(null)
  /** The screen's size, and how many pixels of the bottom of the map the panel covers: guessed at first, then measured. */
  const [layout, setLayout] = useState(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
    cover: sheetCoverGuess(window.innerWidth, window.innerHeight),
  }))
  /** The map moving to something picked in a list, waiting for the panel to come down to half. */
  const settling = useRef(0)
  /**
   * False while the panel is coming down from full height for something picked in a list: the list waits until it has, then brings what was
   * picked into view, since the panel coming down could hide it again.
   */
  const [settled, setSettled] = useState(true)
  /**
   * True for a moment after drawing ends or recording stops, while the panel changes height (a tool's panel is shorter): the whole route is
   * fitted once it has, so it is fitted above the panel as it then is, not as it was.
   */
  const [fitHeld, setFitHeld] = useState(false)
  const fitHold = useRef(0)

  useEffect(
    () => () => {
      cancelAnimationFrame(dragFrame.current)
      clearTimeout(settling.current)
      clearTimeout(fitHold.current)
    },
    [],
  )

  // How much of the map the panel covers, kept up to date as it changes height or the phone is turned, so the route is fitted, a place is
  // centred and the zoom buttons zoom in the part of the map that can be seen, and those buttons sit just above the panel. The first reading
  // comes before the map is first fitted.
  useLayoutEffect(() => {
    const screen = screenRef.current
    const sheet = sheetRef.current
    if (!screen || !sheet) return
    const measure = () => {
      const at = screen.getBoundingClientRect()
      const next = { width: Math.round(at.width), height: Math.round(at.height), cover: sheetCover(at.width, at.bottom, sheet.getBoundingClientRect().top) }
      setLayout((was) => (was.width === next.width && was.height === next.height && was.cover === next.cover ? was : next))
    }
    measure()
    const watcher = new ResizeObserver(measure)
    watcher.observe(screen)
    watcher.observe(sheet)
    return () => watcher.disconnect()
  }, [])

  const goTo = (cmd: Omit<ViewCmd, 'key'>) => {
    moved.current = true
    setView({ ...cmd, key: (viewKey.current += 1) })
  }

  /** Up from just its step names (or the tool's bar), so what is in the panel can be seen. */
  const raise = () => setSize((s) => (s === 'peek' ? 'half' : s))
  /** Down from full height, so the map can be seen for a tool's taps. */
  const lower = () => setSize((s) => (s === 'full' ? 'half' : s))

  /**
   * Moves the map to something picked in a list, or to the whole route. From full height the panel comes down to half first, and the map moves
   * once it has, so what was picked is fitted in the part of the map the panel leaves clear rather than behind it; unless it is to `stay` where
   * it is, when the map moves at once (see `fitCover` for where it puts things then).
   */
  const showOnMap = (cmd: Omit<ViewCmd, 'key'>, stay = false) => {
    clearTimeout(settling.current)
    if (stay || size !== 'full') {
      setSettled(true)
      return goTo(cmd)
    }
    setSize('half')
    setSettled(false)
    settling.current = window.setTimeout(() => {
      setSettled(true)
      goTo(cmd)
    }, SHEET_SETTLE_MS)
  }

  /** The whole route is fitted (as drawing ends or recording stops) only once the panel has settled at its new height. */
  const holdFit = () => {
    clearTimeout(fitHold.current)
    setFitHeld(true)
    fitHold.current = window.setTimeout(() => setFitHeld(false), SHEET_SETTLE_MS)
  }

  /** A step in or out from the zoom buttons: about the middle of the part of the map the panel leaves clear, or about the phone while the map follows it. */
  const zoomBy = (by: 1 | -1) =>
    goTo({ zoomBy: by, about: recording || layout.cover <= 0 ? undefined : clearMiddle(layout.width, layout.height, layout.cover) })

  // With no route yet, start the map where the phone is rather than a default city.
  useEffect(() => {
    if (fix && !moved.current && route.points.length === 0) goTo({ center: fix, zoom: 17 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fix])

  useEffect(() => {
    if (!recording || !fix || fix.accuracy > MAX_ACCURACY_M) return
    if (lastRef.current && haversine(lastRef.current, fix) < MIN_STEP_M) return
    lastRef.current = { lat: fix.lat, lng: fix.lng }
    setTrace((t) => [...t, { lat: fix.lat, lng: fix.lng }])
  }, [fix, recording])

  /**
   * What a tap on the map does. Changing it closes the box on the map, which only makes sense while taps do nothing else. When drawing ends the
   * whole route is fitted, once the panel has grown back from the tool's shorter one.
   */
  const changeTool = (t: Tool) => {
    if (tool === 'draw' && t !== 'draw') holdFit()
    setTool(t)
    setPick(null)
  }

  const switchTab = (t: Tab) => {
    setTab(t)
    raise()
    changeTool('none')
    setNotice(null)
    setSelectedPoint(null)
    setPaintStart(null)
  }

  const secs = sections(route)
  const views = useMemo(() => passViews(route), [route])
  // The named sections as they lie along the route now, and how many stops are along each.
  const resolved = useMemo(() => resolveSections(route.points, named), [route.points, named])
  const stopCounts = useMemo(() => {
    const occs = alertable(route, occurrences(route), reachM)
    return new Map(sectionStatus(resolved.list, occs, new Set()).map((s) => [s.id, s.total]))
  }, [route, resolved, reachM])
  const focused = resolved.list.find((s) => s.id === sectionFocus)
  const marks = useMemo(
    () => resolved.list.filter((s) => !s.lead).map((s) => ({ pos: sectionPoint(route.points, s), label: s.name, on: s.id === sectionFocus })),
    [resolved, route.points, sectionFocus],
  )
  const hasRoute = route.points.length > 1
  const showing: Route = recording
    ? { ...route, points: trace, sideChanges: [], stops: [] }
    : drag
      ? movePoint(route, drag.index, drag.pos)
      : route
  const highlight = focus !== null ? views[focus]?.points : undefined
  /** The section whose box is open, for as long as nothing has changed since it was tapped. */
  const picking = pick && pick.route === route && tool === 'none' && !recording && (tab === 'route' || tab === 'sides') ? pick : null
  const pickedSection = picking ? secs[picking.index] : undefined
  /** When a road is driven twice both passes lie under a tap, so a picked section says which one is meant. */
  const overlapping = views.some((v) => v.repeatOf !== null)

  // Route tab
  const startDraw = () => {
    // Carry on with the side the route already ends on.
    const segs = segmentCount(route)
    if (segs) setBrush(sideAt(route, segs - 1))
    changeTool('draw')
    lower()
    setNotice(null)
    setSelectedPoint(null)
  }

  const finishDraw = () => {
    changeTool('none')
    setSelectedPoint(null)
  }

  const undo = () => {
    setSelectedPoint(null)
    // A road lookup is cancelled, and a stretch of road comes off in one go.
    if (roads.undo()) return
    onChange(removeLastPoint(route))
  }

  const changeFollow = (on: boolean) => {
    setFollow(on)
    saveFollowRoads(on)
    setNotice(null)
  }

  /** A note sits at the top of the sheet, which may have been scrolled down to reach the control that made it. */
  const showNoteAtTop = () => requestAnimationFrame(() => document.querySelector('.sheet-body')?.scrollTo({ top: 0, behavior: 'smooth' }))
  /**
   * A note from a control that can be well down the panel (placing a stop with Tap on the Map, the Add button under the addresses looked up, a stop's
   * side picked in the list), brought into view (see `showNoteAtTop`): the panel keeps where it was scrolled to, and the note would be above what shows.
   */
  const noteAtTop = (note: string | null) => {
    setNotice(note)
    if (note) showNoteAtTop()
  }

  const openAddress = () => {
    setSelectedPoint(null)
    setNotice(null)
    setAddressOpen(true)
  }

  /** A road between two typed addresses has been worked out: it joins the route, whole, and Undo takes it off whole. */
  const addTransit = (result: TransitResult) => {
    roads.remember({ added: result.added, replaced: null })
    onChange(result.route)
    setAddressOpen(false)
    // Include the point it joins, so there is always a line to fit.
    goTo({ bounds: result.route.points.slice(Math.max(0, result.route.points.length - result.added.length - 1)) })
    setNotice(transitNotice(result))
    showNoteAtTop()
  }

  const tapPoint = (index: number) => {
    // A point picked has Delete Point in the panel, so the panel comes up for it.
    if (selectedPoint !== index) raise()
    setSelectedPoint((now) => (now === index ? null : index))
  }

  // Dragging redraws the route as it moves, at most once a frame, and saves it only when dropped.
  const dragPoint = (index: number, pos: Pt) => {
    dragNext.current = { index, pos }
    if (dragFrame.current) return
    dragFrame.current = requestAnimationFrame(() => {
      dragFrame.current = 0
      setDrag(dragNext.current)
    })
  }

  const dropPoint = (index: number, pos: Pt) => {
    cancelAnimationFrame(dragFrame.current)
    dragFrame.current = 0
    dragNext.current = null
    setDrag(null)
    onChange(movePoint(route, index, pos))
  }

  const removePoint = () => {
    if (selectedPoint === null) return
    onChange(deletePoint(route, selectedPoint))
    setSelectedPoint(null)
  }

  const addPointInside = (segment: number) => {
    const added = insertPoint(route, segment)
    if (!added) return
    onChange(added.route)
    setSelectedPoint(added.vertex)
  }

  const startRecord = async () => {
    if (hasRoute) {
      const ok = await confirm({
        title: 'Replace Your Route?',
        message: 'Recording a new route replaces the current route, its throw sides, its named sections, its street names and its stops.',
        confirmLabel: 'Replace',
        destructive: true,
      })
      if (!ok) return
    }
    lastRef.current = null
    setTrace([])
    changeTool('none')
    setNotice(null)
    setRecording(true)
  }

  const stopRecord = () => {
    // The panel changes to the route that was recorded, which can change its height: the route is fitted once it has.
    holdFit()
    setRecording(false)
    const points = simplify(trace, SIMPLIFY_M)
    setTrace([])
    if (points.length < 2) return setNotice('Not enough movement was recorded. Try again, or draw the route on the map.')
    onChange({ points, sideChanges: [{ idx: 0, side: 'both' }], stops: [] })
    // A new route has none of the old one's named sections or street names.
    onSections([])
    onStreets([])
  }

  const clearRoute = async () => {
    const ok = await confirm({
      title: 'Clear Route?',
      message: 'This removes the route, its side settings, its named sections, its street names and all of its stops.',
      confirmLabel: 'Clear Route',
      destructive: true,
    })
    if (!ok) return
    changeTool('none')
    setFocus(null)
    onChange({ points: [], sideChanges: [], stops: [] })
    onSections([])
    onStreets([])
    setSectionFocus(null)
  }

  const find = async (query: string) => {
    if (!query.trim()) return
    setNotice('Searching...')
    try {
      const [hit] = await searchPlaces(query.trim(), { near: route.points, limit: 1 })
      if (!hit) return setNotice('No place found. Try adding the town or postcode.')
      goTo({ center: hit, zoom: 17 })
      setNotice(null)
    } catch {
      setNotice('Searching needs an internet connection.')
    }
  }

  // Throw side tab
  const changeSide = (index: number, side: Side) => {
    const next = { ...route, sideChanges: setSectionSide(route, index, side) }
    onChange(next)
    // A no-throw house only alerts for a side that is thrown: on transit none are, and on Port or Starboard the ones on the other side of the road stay quiet. Say how many change, rather than let it be a surprise.
    const note = sideChangeSentence(route, next, reachM)
    setNotice(note || null)
    return note
  }

  /** A section's line was tapped on the map: pick it, and open the box for choosing its side where it was tapped. */
  const tapSection = (index: number, at: Spot, pos: Pt) => {
    // Adding a named section: the line tapped says which pass of a road driven twice is meant.
    if (tool === 'split') return void startSectionAt(pos, secs[index])
    setFocus(index)
    setPick({ index, at, route })
  }

  const closePick = useCallback(() => setPick(null), [])

  /** A side chosen in the box on the map: the whole stretch takes it. */
  const chooseSide = (side: Side) => {
    if (!picking || !pickedSection) return
    closePick()
    if (pickedSection.side !== side && changeSide(picking.index, side)) showNoteAtTop()
  }

  /** Delete a stretch once the person has seen what it takes with it: the stretch of route, and the stops along it. */
  const deleteSectionAt = async (index: number) => {
    const deletion = deleteSection(route, index)
    if (!deletion) return
    const ok = await confirm({
      title: `Delete Stretch ${index + 1}?`,
      message: deleteWarning(deletion),
      confirmLabel: 'Delete Stretch',
      destructive: true,
    })
    if (!ok) return
    closePick()
    // Stretches are renumbered, so none stays picked, and a stretch half painted no longer fits the route.
    setFocus(null)
    setPaintStart(null)
    onChange(deletion.route)
    setNotice(deletedNote(deletion, index))
    showNoteAtTop()
  }

  /** From the box on the map: paint just part of the stretch, starting from a side it doesn't have already. */
  const paintPart = () => {
    if (!picking || !pickedSection) return
    if (brush === pickedSection.side) setBrush(otherSide(pickedSection.side))
    setFocus(picking.index)
    switchTab('sides')
    setPainting(true)
  }

  const merge = (index: number) => {
    setFocus(null)
    onChange({ ...route, sideChanges: removeSplit(route, index) })
  }

  /**
   * A stretch picked in the list, shown on the map. A tap on its side buttons (`bySide`) picks it too, but leaves the panel at the height it is,
   * so a long list can be gone down at full height setting sides; the map is still moved to the stretch, placed for when the panel comes down.
   */
  const focusSection = (index: number, bySide = false) => {
    setFocus(index)
    const view = views[index]
    if (view) showOnMap({ bounds: view.points }, bySide)
  }

  /** Add another pass over a stretch: back along it, or along it again the same way. */
  const repeat = async (index: number) => {
    const mode = await choose<RepeatMode>({
      title: `Repeat Stretch ${index + 1}`,
      message: 'Adds this stretch to the end of your route as another pass, with a side of its own.',
      choices: [
        { value: 'back', label: 'Drive it back', detail: 'The same road, the other way' },
        { value: 'again', label: 'Drive it again', detail: 'The same way, with a link back to its start' },
      ],
    })
    if (!mode) return
    const next = repeatSection(route, index, mode)
    if (!next) return setNotice("That stretch can't be repeated.")
    onChange(next)
    const added = sections(next)
    const last = added.length - 1
    setFocus(last)
    const pass = added[last]
    goTo({ bounds: next.points.slice(pass.idx, pass.endIdx + 1) })
    setNotice(`Added stretch ${last + 1}, ${mode === 'back' ? 'back along' : 'again along'} stretch ${index + 1}. Choose which side to throw on for this pass.`)
  }

  /** Paint with a side: tap where the part to paint starts, then where it ends. */
  const paintTap = (p: Pt) => {
    const picked = focus !== null ? secs[focus] : undefined
    const range = overlapping && picked ? { from: picked.idx, to: picked.endIdx } : undefined
    if (!paintStart) {
      const snap = nearestOnRoute(route, p, range)
      if (!snap || snap.dist > ON_ROUTE_M) return setNotice('Tap on the route to mark where the part to paint starts.')
      setNotice(null)
      return setPaintStart(snap.point)
    }
    const result = paintStretch(route, paintStart, p, brush, range)
    setPaintStart(null)
    if (!result) return setNotice('Tap on the route, away from where you started painting, to mark where it ends.')
    onChange(result.route)
    // Stretches have been renumbered, so no stretch stays picked.
    setFocus(null)
    const length = routeLength(result.route.points.slice(result.from, result.to + 1))
    const quiet = sideChangeSentence(route, result.route, reachM)
    setNotice(`Painted ${formatDistance(length)} for ${SIDE_LABEL[brush].toLowerCase()}.${quiet ? ` ${quiet}` : ''}`)
  }

  const setPainting = (on: boolean) => {
    changeTool(on ? 'paint' : 'none')
    setPaintStart(null)
    setNotice(null)
    if (on) lower()
  }

  // Sections tab
  const setAdding = (on: boolean) => {
    if (on && recording) return setNotice('Finish recording the route first, then add sections.')
    changeTool(on ? 'split' : 'none')
    setNotice(null)
    if (on) lower()
  }

  /** Where a named section starts, tapped on the route: ask what to call it, then add it. */
  const startSectionAt = async (pos: Pt, within?: { idx: number; endIdx: number }) => {
    const snap = nearestOnRoute(route, pos, within ? { from: within.idx, to: within.endIdx } : undefined)
    if (!snap || snap.dist > ON_ROUTE_M) return setNotice('Tap on the route to mark where the section starts.')
    setNotice(null)
    let metres = alongPath(cumulativeDistances(route.points), snap.idx, snap.t)
    // A road driven more than once may lie on one line: which time through it is has to be asked.
    const passes = passesAt(route.points, snap.point, within)
    if (passes.length > 1) {
      const choice = await choose<string>({
        title: 'Which Time Through?',
        message: 'The route goes along this road more than once.',
        choices: passes.map((p, i) => ({ value: String(i), ...passLabel(i, p.at) })),
      })
      const pass = passes[Number(choice)]
      if (choice === null || !pass) return
      metres = pass.at
    }
    await nameSectionAt(metres)
  }

  const nameSectionAt = async (metres: number) => {
    // Whether a section can start here is settled before asking what to call it.
    if (metres > routeLength(route.points) - SECTION_GAP_M) return setNotice('That is too close to the end of the route for a section to start there.')
    if (!addSection(route.points, named, metres, 'Name')) {
      return setNotice(
        named.length >= MAX_SECTIONS
          ? 'A route can have no more sections than that.'
          : "A section can't start there: another one starts within 25 m, or it is at the turn of a road that is driven out and back.",
      )
    }
    const name = await prompt({ title: 'Name This Section', message: 'A street or an estate, for example.', confirmLabel: 'Add', placeholder: 'Oak Estate' })
    if (!name) return
    const added = addSection(route.points, named, metres, name)
    if (!added) return setNotice("That name can't be used.")
    onSections(added.sections)
    setSectionFocus(added.added.id)
    setNotice(`Added ${added.added.name}.`)
  }

  const focusNamed = (id: string) => {
    setSectionFocus(id)
    const s = resolved.list.find((x) => x.id === id)
    if (s) showOnMap({ bounds: pathBetween(route.points, s.startM, s.endM) })
  }

  const renameNamed = async (id: string) => {
    const current = named.find((s) => s.id === id)
    if (!current) return
    const name = await prompt({ title: 'Rename Section', confirmLabel: 'Rename', defaultValue: current.name })
    if (name) onSections(renameSection(named, id, name))
  }

  const deleteNamed = async (id: string) => {
    const current = named.find((s) => s.id === id)
    if (!current) return
    const placed = resolved.list.some((s) => s.id === id)
    const ok = await confirm({
      title: `Delete ${current.name}?`,
      message: placed
        ? 'The route stays as it is: the section just loses its name, and the one before it carries on to the next.'
        : "This section isn't on the route any more, so deleting it changes nothing on the map.",
      confirmLabel: 'Delete',
      destructive: true,
    })
    if (!ok) return
    if (sectionFocus === id) setSectionFocus(null)
    onSections(removeSection(named, id))
  }

  // Stops tab
  /** Tap on the Map: each tap on the map places a stop. The panel comes down from full height and is shorter, as for the other tools. */
  const setPlacing = (on: boolean) => {
    changeTool(on ? 'place' : 'none')
    if (on) lower()
  }

  const addStops = (stops: Stop[]) => {
    const next = { ...route, stops: [...route.stops, ...stops] }
    onChange(next)
    // An apartment block on no side thrown alerts on its first pass anyway, and is shown in orange: the driver is told at once.
    // With several added at once, each note says which of them it means ("1 of them"), not "it".
    return [sideNote(stopsWithoutSide(next, stops, reachM).length, stops.length), unthrownNote(unthrownBlocks(next, stops, reachM).length, stops.length)].filter(Boolean).join(' ')
  }

  /** Every apartment block to the usual two papers, once the driver has seen how many it changes: the exceptions can be changed after. */
  const setBlocksToUsual = async () => {
    const count = unusualBlocks(route).length
    if (!count) return
    const ok = await confirm({
      title: `Set Every Apartment Block to ${USUAL_BLOCK_PAPERS} Papers?`,
      message: `${count === 1 ? '1 apartment block changes' : `${count} apartment blocks change`} to ${USUAL_BLOCK_PAPERS} papers. You can change the exceptions after, with the pencil beside each.`,
      confirmLabel: 'Set All',
    })
    if (!ok) return
    onChange(blocksToUsual(route))
    setNotice(`${count === 1 ? '1 apartment block is' : `${count} apartment blocks are`} now on ${USUAL_BLOCK_PAPERS} papers.`)
    showNoteAtTop()
  }

  /** Which side of the road a stop is on, picked by hand: for when the map can't say, or has it wrong. */
  const pickSide = async (id: string) => {
    const stop = route.stops.find((s) => s.id === id)
    if (!stop) return
    const picked = await choose({
      title: 'Which Side of the Road?',
      message: 'As you drive past it the first time. Going the other way it swaps.',
      choices: [
        { value: 'left', label: 'Port' },
        { value: 'right', label: 'Starboard' },
        ...(stop.side ? [{ value: 'map', label: 'Work It Out From the Map', detail: 'Use where it sits beside the road' }] : []),
      ],
    })
    if (picked !== 'left' && picked !== 'right' && picked !== 'map') return
    const stops = route.stops.map((s) => {
      if (s.id !== id) return s
      const next = { ...s }
      if (picked === 'map') delete next.side
      else next.side = picked
      return next
    })
    const next = { ...route, stops }
    onChange(next)
    // The side a house is on decides whether it alerts on a stretch thrown to one side: say if this pick makes it quiet, or wakes it.
    noteAtTop(sideChangeSentence(route, next, reachM) || null)
  }

  const placeStop = (p: Pt) => {
    // A bundle drop and an apartment block both have a number of papers.
    const problem = hasPapers(stopType) ? qtyProblem(stopQty) : null
    if (problem) return noteAtTop(problem)
    const qty = hasPapers(stopType) ? parseQty(stopQty) : undefined
    const request = stopType === 'request'
    const hit = stopAt(route, p, stopType, {
      label: request ? undefined : cleanLabel(stopLabel),
      address: cleanAddress(stopAddress),
      qty,
      note: request ? cleanNote(stopNote) : undefined,
    })
    if (!hit) return noteAtTop('Draw your route first.')
    // A stop can go anywhere: one a long way from the route alerts by where you are, and the note says so (not of a house that is quiet all
    // the same, as it never alerts).
    const note = [addedOffRouteNote(route, [hit], reachM), addStops([hit.stop])].filter(Boolean).join(' ')
    setStopLabel('')
    setStopAddress('')
    setStopNote('')
    noteAtTop(note || null)
  }

  const onTap = (p: Pt) => {
    if (tool === 'draw') {
      // With a point picked, the first tap just puts it down.
      if (selectedPoint !== null) return setSelectedPoint(null)
      if (follow) roads.tap(p)
      else onChange(appendPoint(route, p, brush))
    } else if (tool === 'paint') {
      paintTap(p)
    } else if (tool === 'place') {
      placeStop(p)
    } else if (tool === 'split') {
      void startSectionAt(p)
    } else {
      closePick()
    }
  }

  /** What finishes the tool in use, from its bar at the top of the panel. */
  const finishTool = () => {
    if (tool === 'draw') finishDraw()
    else if (tool === 'paint') setPainting(false)
    else if (tool === 'split') setAdding(false)
    else setPlacing(false)
  }

  return (
    <div className="screen setup-screen" ref={screenRef} style={{ '--sheet-h': `${layout.cover}px` } as CSSProperties}>
      <MapView
        route={showing}
        position={fix}
        follow={recording}
        fit={tool !== 'draw' && !fitHeld}
        bottomPx={fitCover(size, layout.cover, layout.width, layout.height, tool !== 'none')}
        startAt={openAt !== null ? views[openAt]?.points : undefined}
        highlight={picking ? views[picking.index]?.points : tab === 'sides' ? highlight : tab === 'sections' && focused ? pathBetween(route.points, focused.startM, focused.endM) : undefined}
        marks={tab === 'sections' ? marks : undefined}
        editable={tool === 'draw'}
        onHandlesShown={setHandlesShown}
        selectedPoint={selectedPoint}
        onPointTap={tapPoint}
        onPointDrag={dragPoint}
        onPointDrop={dropPoint}
        onMidTap={addPointInside}
        selectable={((tab === 'sides' || tab === 'route') && tool === 'none') || tool === 'split'}
        onSectionTap={tapSection}
        onMoveStart={closePick}
        pin={
          roads.finding
            ? { pos: roads.finding, label: 'Finding road…', color: SIDE_COLOR[brush] }
            : paintStart
              ? { pos: paintStart, label: 'From here', color: SIDE_COLOR[brush] }
              : null
        }
        view={view}
        onTap={onTap}
      />

      <div className="fab-group">
        <button className="fab" aria-label="Show my location" disabled={!fix} onClick={() => fix && goTo({ center: fix, zoom: 17 })}>
          <Icon name="navigation" />
        </button>
        <button className="fab" aria-label="Whole route" disabled={!hasRoute || recording} onClick={() => showOnMap({ bounds: route.points })}>
          <Icon name="map" />
        </button>
      </div>

      {/* Just above the panel, as on the round. When the panel is nearly the whole screen it goes over them. */}
      <div className="setup-zoom">
        <button className="round-btn" aria-label="Zoom in" onClick={() => zoomBy(1)}>
          <ZoomGlyph plus />
        </button>
        <button className="round-btn" aria-label="Zoom out" onClick={() => zoomBy(-1)}>
          <ZoomGlyph plus={false} />
        </button>
      </div>

      <Sheet
        sheetRef={sheetRef}
        size={size}
        onSizeChange={(next) => {
          setSize(next)
          closePick()
        }}
        dragHeader
        // While a tool is in use the panel is shorter, so the map gets the room, and its head is the tool's bar.
        compact={tool !== 'none'}
        header={
          tool !== 'none' ? (
            <ToolBar
              hint={toolHint(tool, { points: route.points.length, handles: handlesShown, finding: roads.finding !== null, paintStarted: paintStart !== null })}
              undo={tool === 'draw' ? { finding: roads.finding !== null, disabled: route.points.length === 0, onClick: undo } : undefined}
              onDone={finishTool}
            />
          ) : (
            <div className="head-stack">
              {onBackToPreview && (
                <button className="btn secondary small" onClick={onBackToPreview}>
                  <Icon name="play" size={14} fill />
                  Back to Preview
                </button>
              )}
              <Segmented tabs label="Setup step" value={tab} options={TAB_OPTIONS} onChange={switchTab} />
            </div>
          )
        }
      >
        {notice && <Banner>{notice}</Banner>}
        {tab === 'route' && (
          <RouteTab
            route={route}
            recording={recording}
            tracePoints={trace.length}
            drawing={tool === 'draw'}
            brush={brush}
            onBrush={setBrush}
            follow={follow}
            onFollow={changeFollow}
            finding={roads.finding !== null}
            canUturnHere={roads.canUturnHere}
            onUturnHere={roads.uturnHere}
            canUturn={roads.canUturn}
            uturn={roads.uturn}
            onUturn={roads.setUturn}
            onAddress={openAddress}
            selectedPoint={selectedPoint}
            onDeletePoint={removePoint}
            gpsError={error}
            onDraw={startDraw}
            onClear={clearRoute}
            onRecord={startRecord}
            onStopRecord={stopRecord}
            onFind={find}
            onNext={() => switchTab('sides')}
            streets={streets}
            onStreets={onStreets}
          />
        )}
        {tab === 'sides' && (
          <SidesTab
            route={route}
            views={views}
            focus={focus}
            painting={tool === 'paint'}
            onPainting={setPainting}
            brush={brush}
            onBrush={setBrush}
            paintStarted={paintStart !== null}
            shown={size !== 'peek' && settled}
            onFocus={focusSection}
            onSide={changeSide}
            onMerge={merge}
            onRepeat={repeat}
            onDelete={deleteSectionAt}
            onBack={() => switchTab('route')}
            onNext={() => switchTab('stops')}
          />
        )}
        {tab === 'stops' && (
          <StopsTab
            route={route}
            type={stopType}
            onType={setStopType}
            qty={stopQty}
            qtyFilled={stopQtyFilled}
            onQty={setStopQty}
            note={stopNote}
            onNote={setStopNote}
            label={stopLabel}
            onLabel={setStopLabel}
            address={stopAddress}
            onAddress={setStopAddress}
            placing={tool === 'place'}
            onPlacing={setPlacing}
            canMark={!!fix}
            onMarkHere={() => fix && placeStop(fix)}
            onAdd={addStops}
            onPickSide={pickSide}
            onEdit={(id, change) => onChange(updateStop(route, id, change))}
            onRemove={(id) => onChange({ ...route, stops: route.stops.filter((s) => s.id !== id) })}
            onFocus={(p) => showOnMap({ center: p, zoom: 18 })}
            onNotice={noteAtTop}
            onBlocksToUsual={() => void setBlocksToUsual()}
            bundleOrder={bundleOrder}
            onBundleOrder={onBundleOrder}
            onBack={() => switchTab('route')}
            onNext={() => switchTab('sections')}
          />
        )}
        {tab === 'sections' && (
          <SectionsTab
            route={route}
            resolved={resolved}
            stopCounts={stopCounts}
            focus={sectionFocus}
            shown={size !== 'peek' && settled}
            adding={tool === 'split'}
            onAdding={setAdding}
            onFocus={focusNamed}
            onNameStart={() => void nameSectionAt(0)}
            onRename={(id) => void renameNamed(id)}
            onDelete={(id) => void deleteNamed(id)}
            onBack={() => switchTab('route')}
          />
        )}
      </Sheet>
      {picking && pickedSection && (
        <SidePopover
          at={picking.at}
          title={`Stretch ${picking.index + 1} · ${formatDistance(pickedSection.endM - pickedSection.startM)}`}
          note={passNote(views[picking.index])}
          side={pickedSection.side}
          onSide={chooseSide}
          onPart={paintPart}
          onDelete={secs.length > 1 ? () => void deleteSectionAt(picking.index) : undefined}
          onClose={closePick}
        />
      )}
      <TransitDialog open={addressOpen} route={route} onAdded={addTransit} onClose={() => setAddressOpen(false)} />
      {dialog}
    </div>
  )
}
