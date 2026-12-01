import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlertBanner } from './AlertBanner'
import { AlertPhoto } from './AlertPhoto'
import { barBundle, caughtUp, dropAllowed, freshStart, leftBehindNotice, missedAmong, missedNotice, nextRoundRows, restartedRound, restartEffect, restoreBundle, savedRound, stillNextNotice } from './bundleFlow'
import { bundleList, bundleNameOf, bundleRows, bundlesBehind, bundlesLeft, earlierPasses, firstLink, gatedOccurrences, markDropped, NEXT_BEHIND_SPEECH, nextBundleId, nextBundleSpeech, nextHoldsUp, nextInOrder, nextLeftBehind, nextStillAhead, notNextAlerts, otherPasses, passStates, stillNextSpeech, wentByUnseen, type PassStates } from './bundles'
import { BundlesSheet } from './BundlesSheet'
import { blockOthers, blocksUpBehind, keptBefore, passedBlocks, roundDone } from './blockPasses'
import { aheadOf, alertable, alertRadius, ALERT_DISTANCES, courtLegsOf, houseRow, isAlertDistance, isGoneBy, keepAlertsAhead, keepUnthrownAhead, legsOnResume, pickCurrent, quietReachFor, resumedLegs, roundCounts, zoneExit, type AlertDistance } from './alerts'
import { bannerBlock, bannerBundle, bannerWaiting, shownSide } from './bannerBlock'
import { SIDE_LABEL, SIDE_PILL, SIDE_SHORT } from './colors'
import { useDialogs } from './confirm'
import { useGps, useWakeLock } from './device'
import { plural } from './format'
import { angleBetween, approachingOccurrences, byPosition, haversine, keepPlaced, occurrences, POSITION_MAX_ACCURACY_M, sideAt, snapAtDistance, type Occurrence } from './geo'
import { guidedTurn } from './guidance'
import { pushTrail, trailHeading, type TrailPoint } from './heading'
import { HeadingBadge } from './HeadingBadge'
import { Icon } from './Icon'
import { LoadCard } from './LoadCard'
import { MapCredit } from './MapCredit'
import {
  carryOnWords,
  guideToLeft,
  OFF_MAX_ACCURACY_M,
  ON_ROUTE_M,
  offRouteSpeech,
  onPassLeft,
  REJOIN_NEAR_M,
  restartWatch,
  RETURN_GIVE_UP_M,
  startOffRoute,
  startOffWatch,
  stepWatched,
  takeMeBack,
  thrownBetween,
  unasked,
  watchFix,
  type LeftAt,
  type OffEvent,
  type OffState,
  type OffWatch,
  type RouteFix,
} from './offRoute'
import { OffRouteBanner } from './OffRouteBanner'
import { holdHeading } from './mapHeading'
import { headingAgrees, keptPlace, mapDrivenM, nextAnchor } from './mapNext'
import { MapView, type ViewCmd } from './MapView'
import { resolveSections } from './namedSections'
import { SectionBanner } from './SectionBanner'
import { noVisit, stepVisit, stillSeen, visitOver, type StopVisit } from './stopVisit'
import { carriedOn, NOTHING_WATCHED, RESUMED_WATCH, SECTION_ROAD_M, sectionAgain, sectionSpeech, startedAt, watchSection, type SectionNote, type SectionWatch } from './sectionWatch'
import { photoFor, stillPutAway } from './photos'
import { advance, makeTrack, offRouteGap, OUTLIER_ACCURACY_M, rebaseProgress, standsStill, startProgress, type Progress } from './progress'
import { keptBeforeDrop } from './dropMemory'
import { continueFrom, sameCourtLegs, slackFor, withCourtLegs } from './resume'
import { RoundBar, RoundButtons, type Notice } from './RoundBar'
import { RoundMenu } from './RoundMenu'
import { afterUserMove, barCover, FREE_LOOK_MS } from './roundView'
import { formatDistance, paintMetres, routeLength } from './routeEdit'
import { markTurnSaid } from './saidTurns'
import { loadAlertDistance, loadHeadingUp, loadKeepAudioAwake, loadPhotoNoThrow, loadRecordDrive, loadVoiceTurns, saveAlertDistance, saveHeadingUp, saveKeepAudioAwake, savePhotoNoThrow, saveRecordDrive, saveVoiceTurns } from './storage'
import { logFix, startDrive } from './driveLog'
import { RouteChip, Segmented } from './ui'
import { sideChangeNote, sideExtents, type ExtentKey } from './driveEdit'
import { createSideCue, sideAtAlong, sideLookAheadM, sideWords, testVoice } from './sideVoice'
import { sound } from './sound'
import { say, speechAvailable, stopSpeaking, unlockSpeech } from './speech'
import { Preview } from './Preview'
import { FIRST_SPEED, type PreviewSpeed } from './playback'
import { StartPicker } from './StartPicker'
import { missingQueries, nameTurns } from './streets'
import { cueToSay, guidanceToShow, turnKey } from './transitView'
import { TurnCard } from './TurnCard'
import { doneNow, endTurnHold, heldKeys, holdGoneBy, holdLeftBehind, judgedAt, NOTHING_HELD, reachedAt, shownQueue, stepForNext, stepTurnHold, type TurnHold } from './turnHold'
import { onTheRoute, routeTurns, TURN_KM_M, TURN_PASSED_M, type TurnCue } from './turns'
import { alertWordsLevel, alertWordsStale, planVoice } from './voicePlan'
import { usePhotoIds } from './usePhotos'
import { SIDES, type LoadList, type NamedSection, type Pt, type RoundState, type Route, type Side, type StopType, type TurnStreet } from './types'

/** The furthest reached is kept with the round this many metres at a time. */
const SAVE_EVERY_M = 100
/** How long a message with a way to undo what it says stays up, and one without, in milliseconds. */
const UNDO_MS = 12000
const NOTE_MS = 6000
/** How long the banner for a named section ending or starting stays up. */
const SECTION_NOTE_MS = 8000
/** How long it waits for the list or the menu to close, after which it is old news. */
const SECTION_HOLD_MS = 30000
/** How long the words for a named section finishing or beginning may wait behind other words before they are too late to be worth saying. */
const SECTION_SAY_MS = 15000
/** What the bar along the bottom covers of the map, in pixels (its height and the gap under it), until it has been measured. */
const BAR_COVER_PX = 64
/** What the small amber button in the bar says when the screen is not being kept awake, which stops the GPS. */
const WAKE_CAUTION = 'Keep the phone awake so GPS keeps updating.'
/** After a round is started or skipped to a spot, stops other than bundles between it and the car, if the car's first good fix on the route is this far or less ahead of it, in metres, count as gone by. */
const CATCH_UP_M = 300
/** Once the furthest reached is this close to the end of the route, in metres, leaving it is going home, not going wrong. */
const END_QUIET_M = 50
/** The route counts as reached at once when the phone is on it within this many metres, along it, of where the round starts. */
const REACH_NEAR_M = 100
/** Anywhere else it counts as reached after this many metres on it (crossing it on the way to the start is not that). */
const REACH_RUN_M = 200
/** The phone is going the way the route runs, not back down it, if its heading is within this many degrees of the route's (a street coming in from the side counts as going the way it runs). */
const FORWARD_DEG = 110
/** Driving this much nearer, in metres, to where the route was left than the place it was rejoined at is going back to it. */
const CLOSING_M = 100
/** A fix is weighed for leaving the route only if the phone has moved this far, in metres, since the last that was, or says it is going. */
const STEP_MOVED_M = 5
/**
 * A next bundle counts as gone by with no alert only over a move along the route the car can have driven: one no more than this many metres beyond the ground
 * between the two fixes. Further than that the tracker has landed on another street of the route, and what lies between was never near the car. A gap on a road with
 * sharp bends can fall outside it too, and then the bundle is told of as left behind (see `nextLeftBehind`), not missed.
 */
const DRIVEN_SLACK_M = 100

const NONE_AWAY: ReadonlySet<string> = new Set()
const NONE_PASSED: ReadonlySet<string> = new Set()

interface Props {
  route: Route
  round: RoundState
  /** Name of the route in use, shown so the wrong round isn't run by mistake. */
  routeName: string
  /** The route's named sections, and the street names found for its turns. */
  sections: readonly NamedSection[]
  streets: readonly TurnStreet[]
  /** The order the driver drops the bundles in (stop ids, see `SavedRoute.bundleOrder`), and a change to it from the Bundles list. */
  bundleOrder?: readonly string[]
  onBundleOrder: (order: string[]) => void
  /** What the driver loads before the round (see `SavedRoute.load`), and a change to it. */
  load?: LoadList
  onLoad: (list: LoadList) => void
  onRound: (r: RoundState) => void
  /** The route was changed from the road, such as the throw side of the part being driven: the round carries on with it. */
  onAdjustRoute: (route: Route) => void
  onGoSetup: () => void
  onGoRoutes: () => void
  /**
   * Where Preview the Drive was left to edit a stretch in Setup, to carry on from there, and whether to open straight into it (Back to Preview in
   * Setup). Null or left out, it starts at the beginning of the route.
   */
  preview?: { along: number; speed: PreviewSpeed; open: boolean } | null
  /** The preview was closed with Done: where it was is forgotten. */
  onPreviewClosed?: () => void
  /** Edit in Setup, from the preview: the stretch the marker is in, and where the preview was. */
  onEditStretch?: (index: number, along: number, speed: PreviewSpeed) => void
}

export function Round({
  route,
  round,
  routeName,
  sections,
  streets,
  bundleOrder,
  onBundleOrder,
  load,
  onLoad,
  onRound,
  onAdjustRoute,
  onGoSetup,
  onGoRoutes,
  preview,
  onPreviewClosed,
  onEditStretch,
}: Props) {
  const [started, setStarted] = useState(false)
  /** Preview the Drive is open, over the start screen. Back to Preview in Setup opens the round screen straight into it. */
  const [previewing, setPreviewing] = useState(() => !!preview?.open)
  const [overview, setOverview] = useState(false)
  // Alerts wait their turn so a bundle prompt can never hide a no-throw warning.
  const [queue, setQueue] = useState<Occurrence[]>([])
  const seen = useRef(new Set<string>())
  /**
   * The passes of apartment blocks driven past with their alerts up while back on the route somewhere else and waiting for the driver, or being
   * taken back from there, or before the round asks (see `reallyPassed` below), and those whose alerts were still up behind the car when it left the
   * route again meanwhile (see `weighOff`): not done then, as nothing the driver passes is until they say, but the other passes of the block stay
   * quiet meanwhile (see `blockUp` below), *Carry on from here* or a skip counts those before the spot as passed, so those passes stay quiet after it
   * too (see `restartAt`), and the banner does not count them as stops it skips (see `carryOnEffect`). Forgotten once the round is on the route again
   * (back where it was left, a jump along it let go, a restart, the end of the round), but for one the car is past by more than its alert distance
   * as a jump along it is let go, which is passed then (see `weighOff`). The ref is the same set, for the fixes, which read it on the fix that
   * changes it.
   */
  const [waitPassed, setWaitPassed] = useState<ReadonlySet<string>>(NONE_PASSED)
  const waitPassedRef = useRef<ReadonlySet<string>>(NONE_PASSED)
  /**
   * The passes of apartment blocks whose alerts were up when the car left the route, and went then, not gone by (see `weighOff`): they came up, so a
   * restart past one does not take it for written off unseen (see `keepUnthrownAhead`). Forgotten at a restart. The ref is the same set, for the fixes.
   */
  const [leftUp, setLeftUp] = useState<ReadonlySet<string>>(NONE_PASSED)
  const leftUpRef = useRef<ReadonlySet<string>>(NONE_PASSED)
  /** The alerts held over a turn round the tracker is not sure of yet, and the stops put by meanwhile (see turnHold.ts). */
  const turnHold = useRef<TurnHold | null>(null)
  /** The keys of the alerts held, for the banner, which does not show one the driver has gone by as passed (see `shownQueue`). */
  const [turnHeld, setTurnHeld] = useState<ReadonlySet<string>>(NOTHING_HELD)
  /** Where the phone has been, for a heading when it has no course of its own. Only fixes that were believed are in it. */
  const trail = useRef<TrailPoint[]>([])
  /** Which way the phone is heading, if it can say: which pass of a street is being driven, which side a stop off the route is on, and the turn that comes up depend on it. */
  const [headingDeg, setHeadingDeg] = useState<number | null>(null)
  /** Whether the map turns to point the way the driver is heading, instead of north. */
  const [headingUp, setHeadingUp] = useState(loadHeadingUp)
  /** Whether the round's fixes are being kept for replaying (Record this round), and the drive they go to once the phone has begun it. */
  const [recordDrive, setRecordDrive] = useState(loadRecordDrive)
  const driveRef = useRef<string | null>(null)
  /** The way the map is turned to, smoothed from fix to fix and held while the phone can't say (unwrapped degrees, so it never turns the long way round). */
  const [mapHeading, setMapHeading] = useState<number | null>(null)
  /** When the fix that last moved the map's heading was taken, for how long it has been since. */
  const mapHeadingTime = useRef<number | null>(null)
  /** Whether the driver is following the route, has left it, or has come back onto it somewhere else (see offRoute.ts). */
  const [off, setOff] = useState<OffState>(startOffRoute)
  const offRef = useRef<OffState>(startOffRoute)
  /** The place the route was left that the map keeps its bold line at, from fix to fix (see `keptPlace` in mapNext.ts): null while you follow the route. */
  const [mapHold, setMapHold] = useState<LeftAt | null>(null)
  /** Whether the route has been reached yet: until then the driver is on the way to it, not off it. */
  const reachedRef = useRef(false)
  /** What is kept beside the off-route machine from fix to fix (see `OffWatch` in offRoute.ts): when the last fix to go by came, whether the phone has been unseen since the place last followed, and whether it has got to where the round starts. */
  const watchRef = useRef<OffWatch>(startOffWatch)
  /** Where the last fix that was weighed for leaving the route was: a phone standing still, jittering, is not weighed again. */
  const lastStepAt = useRef<Pt | null>(null)
  /** How far along the route the round starts from, and where the phone first touched it, for telling reaching the route from crossing it. */
  const reachAlong = useRef(0)
  const reachRun = useRef<Pt | null>(null)
  /** The visit to stops away from the route the phone is on, if any: the drive back from one once it is done is part of it (see stopVisit.ts). */
  const visitRef = useRef<StopVisit>(noVisit)
  /** While being taken back to where the route was left: how far the furthest reached may go, until the driver is back at or before it. */
  const capRef = useRef<number | null>(null)
  /**
   * From being taken back until the round is on the route again (off it on the way, or asked again meanwhile): the nearest the car has been to where the
   * route was left, in a straight line, and how far along the route it got at the end of the route, if it has been there (see the fix effect). Null at
   * any other time.
   */
  const backRef = useRef<{ nearest: number; end: number | null } | null>(null)
  /** Whether the driver has asked to be taken back to where the route was left: leaving the route on the way there is not news. */
  const guidedRef = useRef(false)
  /** What the fix effect needs to know and re-reads on its own schedule. */
  const startedRef = useRef(false)
  const finishedRef = useRef(false)
  const overButBundlesRef = useRef(false)
  const routeEndRef = useRef(0)
  const occsRef = useRef<Occurrence[]>([])
  const allOccsRef = useRef<Occurrence[]>([])
  const radiusRef = useRef<Record<StopType, number>>({ bundle: 40, nothrow: 40, request: 40, block: 40 })
  /** The picker of where to start, or to skip to: on the start screen, or over the road. */
  const [picker, setPicker] = useState<'start' | 'jump' | null>(null)
  // The position is watched from the start screen's map too, so it can show where you are.
  const { fix, error } = useGps(started || picker === 'start')
  const wake = useWakeLock(started)
  const { confirm, choose, dialog } = useDialogs()
  /** A message the bar along the bottom shows for a while, with a way to take back the change it tells of, if there is one (a closure that does it). */
  const [toast, setToast] = useState<Notice | null>(null)
  /** A named section just ended or started, for its banner (see `watchSection`). */
  const [sectionNote, setSectionNote] = useState<SectionNote | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  /** The list of bundle drops is up. */
  const [bundlesOpen, setBundlesOpen] = useState(false)
  /**
   * The list is up from the start screen for the order of the next round, as the round kept is over, or has too few bundles left to move (see `nextRoundRows`).
   * Settled as it opens, so that Mark dropped taking the round down to one left doesn't turn the list into another one under the driver's finger.
   */
  const [orderForNext, setOrderForNext] = useState(false)
  /** Free look: the driver has dragged the north-up map, so it stays where they put it instead of following them. Re-centring, or a quiet spell, ends it. */
  const [freeLook, setFreeLook] = useState(false)
  /** Counts the driver's moves of the map while looking around, so the wait before following starts again begins afresh at each. */
  const [lastMove, setLastMove] = useState(0)
  /** The latest zoom button command: a new key each time, so every tap is a step. */
  const [view, setView] = useState<ViewCmd | undefined>(undefined)
  /** The screen and the bar along its bottom, for measuring how much of the map the bar covers. */
  const [screenEl, setScreenEl] = useState<HTMLDivElement | null>(null)
  const [barEl, setBarEl] = useState<HTMLDivElement | null>(null)
  const [coverPx, setCoverPx] = useState(BAR_COVER_PX)
  /** How close to a stop its alert shows, as the driver chose it. */
  const [alertDistance, setAlertDistance] = useState(loadAlertDistance)
  // Each time the route passes a stop is a separate warning, so a street driven twice warns on both passes.
  const allOccs = useMemo(() => occurrences(route), [route])
  // The stops done, with every pass of an apartment block already driven past: it alerts only until it has been passed once (see blockPasses.ts).
  const handled = useMemo(() => roundDone(round, allOccs), [round, allOccs])
  // How far from the route a no-throw house can be kept quiet: out to where it is met by where the driver is, which goes with the alert distance.
  const reachM = useMemo(() => quietReachFor(alertDistance), [alertDistance])
  /** Where the driver has got to along the route, judged against where they were a moment ago. Null until the round has begun. */
  const [progress, setProgress] = useState<Progress | null>(null)
  const progressRef = useRef<Progress | null>(null)
  const radius = useMemo(() => alertRadius(alertDistance), [alertDistance])
  // The passes that alert, as `alertable` gives them for the route as it is: a no-throw house on a stretch where nothing is thrown at all has nothing to warn about.
  const fresh = useMemo(() => alertable(route, allOccs, reachM), [route, allOccs, reachM])
  /**
   * The passes the round alerts for: `fresh`, with any alert a change part way through the round moved onto a leg of a court the driver has gone by kept on the leg still ahead (see `keepAlertsAhead`). Worked out in the render the route changes in, so no effect ever sees the alert on the leg gone by.
   * Before the round is under way (the start screen, and Continue Round) they are as the change left them, from what is kept with the round (see `resumedLegs`), so nothing is worked out again from where the driver is, until the first fix on the route after Continue Round (see `legsOnResume`).
   */
  const [legs, setLegs] = useState(() => ({ fresh, occs: resumedLegs(route, allOccs, fresh, round.courtLegs, radius, round.startM) }))
  let occs = legs.occs
  if (legs.fresh !== fresh) {
    occs = progress ? keepAlertsAhead(route, allOccs, legs.occs, fresh, progress.along, radius).occs : resumedLegs(route, allOccs, fresh, round.courtLegs, radius, round.startM)
    setLegs({ fresh, occs })
  }
  const track = useMemo(() => makeTrack(route.points), [route.points])
  /** What each bundle drop is called, by occurrence, for saying which was missed. */
  const bundleNames = useMemo(() => new Map(bundleList(occs, { handledStopIds: [] }, 0).map((b) => [b.key, b.name])), [occs])
  /** The furthest reached that has been saved with the round, in metres. */
  const savedFurthest = useRef(round.furthest ?? 0)
  /** How far along the route the driver is, and the furthest they have got (what is behind it is drawn faded), in metres. */
  const along = progress?.along ?? 0
  const driven = progress?.furthest ?? 0
  const snapIdx = progress?.idx ?? 0
  /** Where the phone is, as its latest fix says: how far each bundle drop is, in a straight line. Null before the first fix. */
  const fixLat = fix?.lat
  const fixLng = fix?.lng
  const phoneAt = useMemo<Pt | null>(() => (fixLat === undefined || fixLng === undefined ? null : { lat: fixLat, lng: fixLng }), [fixLat, fixLng])
  /** Every bundle stop in the driver's order with what became of it, the first still to do being the next, for the bar and the list. */
  const rows = useMemo(() => bundleRows(occs, round, bundleOrder, phoneAt), [occs, round, bundleOrder, phoneAt])
  const barNext = useMemo(() => barBundle(rows), [rows])
  const turns = useMemo(() => routeTurns(route.points), [route.points])
  // The turns with the street each leads into, where it is known.
  const named = useMemo(() => nameTurns(route.points, turns, streets), [route.points, turns, streets])
  const resolved = useMemo(() => resolveSections(route.points, sections), [route.points, sections])
  /** How many turns still have no answer to which street they lead into, once some have been looked up: a reminder on the start screen. */
  const missingStreets = useMemo(
    () => (streets.length > 0 && turns.length > 0 ? missingQueries(route.points, turns, streets).length : 0),
    [route.points, turns, streets],
  )
  /** Whether the next turn is said out loud as well as shown. */
  const [voice, setVoice] = useState(loadVoiceTurns)
  /** Whether a near-silent signal keeps the audio link to a car or speaker open while the voice is on. */
  const [keepAudio, setKeepAudio] = useState(loadKeepAudioAwake)
  /** The stops with a photo of the place, whether those of no-throw houses show with their alerts too, and the ones put away while their alert is up (by occurrence). */
  const photoIds = usePhotoIds()
  const [photoNoThrow, setPhotoNoThrow] = useState(loadPhotoNoThrow)
  const [putAway, setPutAway] = useState<ReadonlySet<string>>(NONE_AWAY)
  const noThrowPhotos = useMemo(() => route.stops.filter((s) => s.type === 'nothrow' && photoIds.has(s.id)).length, [route.stops, photoIds])
  /** What has been said about each turn, by how far along the route it is, so each is said once. */
  const saidTurn = useRef(new Map<number, TurnCue>())
  /** The alerts already said out loud, by occurrence, so a row of houses is said once, not house by house. */
  const announced = useRef(new Set<string>())
  const voiceRef = useRef(voice)
  /** Whether the bar has a notice up, or the list, the menu, the picker or a question covers it, as a word for the bar waits for it (see `nextHoldsUp`). */
  const barBusyRef = useRef(false)
  /** The alerts that came up but are not said yet, by occurrence: a no-throw house is named only once the side thrown where the driver is includes its side (see `planVoice`). */
  const heldRef = useRef(new Set<string>())
  /** The words last asked for to say each alert out loud, by occurrence, so words that a tap on Carry on from here cuts off can be said again (see `restartAt`). */
  const alertWords = useRef(new Map<string, string>())
  /** The side last said out loud, so each change of the side thrown is said once (see `createSideCue`). */
  const sideCueRef = useRef(createSideCue())
  /** How fast the phone said it was going at the fix the driver's place is from, for how far ahead the side is said. */
  const speedRef = useRef<number | null>(null)
  /** Stops the words still to come from Test Voice on the start screen. */
  const stopVoiceTest = useRef<(() => void) | null>(null)
  const side = sideAt(route, snapIdx)
  // The effect below reads what is showing, and the latest way to save progress, without re-running for them.
  const queueRef = useRef(queue)
  const onRoundRef = useRef(onRound)
  const handledRef = useRef(handled)
  /** Where the round was started or last skipped to, which is kept with it. */
  const startMRef = useRef(round.startM ?? 0)
  /** Where the round was started or skipped to, until the first good fix on the route after that: see CATCH_UP_M. */
  const restartRef = useRef<number | null>(null)
  /**
   * How far the driver had got at the last fix that could say so, where the car was, and the bundle next in the list as things stood after it, for a next bundle
   * gone by with no alert (see `wentByUnseen`). Null with nothing to go by: until the first fix after a start, a skip or *Continue Round*, and after a fix that says nothing
   * of what the car drove past. So the first fix after one of those counts nothing. A fix too poor to go by leaves it as it is, for the next good one to judge the whole stretch.
   */
  const lastJudged = useRef<{ reach: number; next: string | null; at: Pt } | null>(null)
  /**
   * The bundles the driver may be told of as holding up the list (see `nextHoldsUp` and `nextLeftBehind`), by stop id: those the list came to by itself, by a drop, a miss, *Mark dropped*,
   * Undo or a skip, and those next with a pass not yet behind the car, on a fix that can say so. Kept through a change of the next and through a skip or a carry-on, so a drop taken back with
   * Undo is still known. A start clears it. The one case left out is a bundle the driver moved to the top of the list when it was already behind the car (see `changeOrder`): that is their own decision.
   * Anything else behind the car holds up every bundle after it, ahead of the car or not, so it must not go unsaid.
   */
  const mayTellBehind = useRef(new Set<string>())
  /**
   * The bundle next in the list at the last look, null with none next, for seeing that the list has come to another by itself; a reorder sets it (see `changeOrder`). Not known until the
   * route is first reached, and again after a start, so the bundle next then counts as come to: after a reload, a killed app opened further on, or a car joining the route past it,
   * nothing else knows of it.
   */
  const listNext = useRef<string | null | undefined>(undefined)
  /** The passes of bundles behind the car at the last good fix (see `bundlesBehind`), for `goneBefore`: a pass gone by on the fix the next changes on did not go by before it. */
  const behindLast = useRef<ReadonlySet<string>>(new Set())
  /**
   * The passes already behind the car when the bundle next became next, by the list or a reorder: what it can't be held to have cost (see `nextHoldsUp`). None when that is not known. A pass
   * the car is put back behind (a skip back, a carry-on, *Take me back*) leaves it, as it can be gone by again.
   */
  const goneBefore = useRef<ReadonlySet<string>>(new Set())
  /** The bundles the driver has been told are holding up the list (see `nextHoldsUp` and `nextLeftBehind`), so each is told once. A start and a restart clear it, and a reorder for the two it changes. */
  const toldBehind = useRef(new Set<string>())
  /** What has been told of the named sections, and the section the car was in at the last look (see `watchSection`). */
  const sectionWatch = useRef<SectionWatch>(NOTHING_WATCHED)
  /** Counts what has been told of the named sections, and the starts and skips, so words still waiting to be said know when they have been overtaken. */
  const sectionTold = useRef(0)
  /** Whether the car was going the way the route runs at the last fix, or can't say. */
  const forwardRef = useRef(true)
  /** Set by *Continue Round* until the first fix on the route after it, where a house at the head of a court the driver is between the two legs of is put on the leg ahead (see `legsOnResume`). */
  const resumeRef = useRef(false)
  /**
   * The round as it was last kept. Every save builds on it, so the bundles dropped and missed are carried along with the stops done and
   * not lost by a save that knows only of those (the screen used to build the round afresh each time). It is set at once when the round
   * is kept, not waiting for the new one to come back as a prop, so two changes in the same moment build on each other.
   */
  const roundRef = useRef(round)
  /**
   * How each pass of a bundle's stop stood just before it was dropped (open, skipped or missed), so that taking the drop back puts every one
   * of them back. A restart keeps it for the drops it keeps (see `keptBeforeDrop`); it is lost only when the driver leaves the Round tab.
   */
  const beforeDrop = useRef(new Map<string, PassStates>())
  /** When Dropped was last tapped on an alert, so that a double tap drops only one bundle. */
  const lastDropAt = useRef(-Infinity)
  const { total, remaining, done, finished } = roundCounts(occs, handled)
  // A round that has been started part way, or driven some way, carries on from there even when no stop has been done.
  const carryOn = continueFrom(round, allOccs, handled)
  // With nothing to carry on, the one button starts afresh (as Start Over does). With nothing done that is where the round would carry on
  // from anyway, but what a change of side made of the passes at the head of a court is forgotten, so a house it left out alerts again on the new drive.
  // A round that got to the end of the route with only bundles still to do would carry on with no house left to alert for: the driver is given a new one first.
  // (The furthest is kept a hundred metres at a time, so the end is that far short of it.)
  const overButBundles = !finished && carryOn > 0 && carryOn >= (track.cum[track.cum.length - 1] ?? 0) - END_QUIET_M - SAVE_EVERY_M && bundlesLeft(rows) > 0 && occs.every((o) => handled.has(o.key) || o.stop.type === 'bundle')
  const partial = !overButBundles && remaining > 0 && (done > 0 || carryOn > 0)
  useLayoutEffect(() => {
    queueRef.current = queue
    onRoundRef.current = onRound
    roundRef.current = round
    handledRef.current = handled
    startMRef.current = round.startM ?? 0
    voiceRef.current = voice
    barBusyRef.current = toast !== null || bundlesOpen || menuOpen || picker !== null || dialog !== null
    startedRef.current = started
    finishedRef.current = finished
    overButBundlesRef.current = overButBundles
    routeEndRef.current = track.cum[track.cum.length - 1] ?? 0
    occsRef.current = occs
    allOccsRef.current = allOccs
    radiusRef.current = radius
  })
  /** Keeps the round, and remembers it as the latest. */
  const commitRound = useCallback((next: RoundState) => {
    roundRef.current = next
    onRoundRef.current(next)
  }, [])

  /**
   * Keeps the stops done and how far the round has got, and where it was started from, with the bundles dropped and missed it had, and
   * what a change of side made of the passes at the head of a court (see `courtLegsOf`).
   * `missedKeys` are bundles driven past with no tap, which must be among the stops done. A bundle marked done any other way (the earlier
   * passes of one of those) is left skipped: neither dropped nor missed. `passedKeys` are passes of apartment blocks just driven past with
   * their alerts up (see `passedBlocks`), which must be among the stops done too, with the other passes they settle.
   */
  const saveRound = useCallback(
    (handledStopIds: string[], furthest?: number, missedKeys: readonly string[] = [], passedKeys: readonly string[] = []) => {
      commitRound(withCourtLegs(savedRound(roundRef.current, handledStopIds, furthest, startMRef.current, missedKeys, passedKeys), roundRef.current.courtLegs))
    },
    [commitRound],
  )

  /**
   * Tells the driver of leaving the route, being back on it, or having come back onto it somewhere else: a tone, and the voice if it is on. Going off,
   * and each reminder, says where the place the route was left is (`guide`), when that is known: "Off route. Where you left it is 150 metres behind you."
   */
  const announceOff = useCallback((event: OffEvent, fix: RouteFix, state: OffState, guide: ReturnType<typeof guideToLeft> | null) => {
    if (!event) return
    // Asked to be taken back, the guide is up already: leaving the route on the way there is not said, nor is being off it. (Being taken back along
    // the route, a driver who gets no nearer to the place left is reminded where it is.)
    if (guidedRef.current && state.phase === 'off' && (event === 'went-off' || event === 'remind')) return
    // Back is only said: a tone would be one more thing to take in.
    const beep = event === 'went-off' || event === 'remind' || event === 'rejoined-elsewhere' ? sound.offRoute() : 0
    if (!voiceRef.current) return
    const delta = state.left ? fix.along - state.left.along : 0
    say(offRouteSpeech(event, delta, { guide, onRoute: state.phase !== 'off' }), { urgent: event !== 'back', afterMs: beep * 1000 })
  }, [])

  /** The furthest reached goes back to `metres`, on the map and in what is kept with the round: it had gone on with a rejoin that is being undone. */
  const lowerFurthest = useCallback(
    (metres: number) => {
      const p = progressRef.current
      if (p && p.furthest > metres) {
        const back = { ...p, furthest: metres, recent: [] }
        progressRef.current = back
        setProgress(back)
      }
      const kept = Math.floor(metres / SAVE_EVERY_M) * SAVE_EVERY_M
      if (kept < savedFurthest.current) {
        savedFurthest.current = kept
        saveRound([...handledRef.current], kept)
      }
    },
    [saveRound],
  )

  /**
   * A fix taken in once the route has been reached, for a visit to stops away from the route (see stopVisit.ts), and whether it is part of one. When
   * a visit is over, the machine, not asked meanwhile, is told where the phone was last on the route, and whether it came back somewhere else (see `visitOver`).
   */
  const seeVisit = useCallback((now: Progress): boolean => {
    const visit = stepVisit(visitRef.current, now, occsRef.current, handledRef.current, radiusRef.current)
    visitRef.current = visit.visit
    offRef.current = visitOver(offRef.current, visit.ended)
    return visit.beside
  }, [])

  /**
   * Weighs a fix that was taken in for leaving the route (see offRoute.ts) and tells the driver what it finds. The route is first
   * reached when the phone is on it near where the round starts, or has stayed on it for a good stretch: crossing it on the way
   * to the start is neither. A trip to a stop that is away from the route is the app's own errand, and is not leaving it, nor is the drive back
   * from it once it is done, until the phone is on the route again or out of reach of the stop (see stopVisit.ts). `course` is the way the phone is
   * heading, if it can say.
   */
  const weighOff = useCallback(
    (now: Progress, speed: number | null, forward: boolean, course: number | null) => {
      if (!reachedRef.current) {
        const on = !now.lost && now.gap <= ON_ROUTE_M && now.accuracy <= OFF_MAX_ACCURACY_M
        if (!on) {
          reachRun.current = null
          return
        }
        reachRun.current ??= now.at
        if (Math.abs(now.along - reachAlong.current) <= REACH_NEAR_M || haversine(reachRun.current, now.at) >= REACH_RUN_M) reachedRef.current = true
        else return
      }
      const radius = radiusRef.current
      if (seeVisit(now)) {
        // The machine is not asked about this fix, so the place it last followed goes stale: the phone is as good as unseen (see `unasked`).
        watchRef.current = unasked(watchRef.current)
        return
      }
      const before = offRef.current
      const left = before.left
      // What the machine can't tell from the fix alone, from the route itself (see `RouteFix`). Off, being taken back, back somewhere else, or holding
      // back a jump, with the tracker somewhere other than the place left: whether the ground puts the phone back on the pass it left, heading its way,
      // where the tracker has it on a pass that runs another way, or on the same street driven again (its own place is the one it doubts, if any).
      const elsewhere = !!left && (now.lost || now.doubt !== null || Math.abs(now.along - left.along) > REJOIN_NEAR_M)
      const trackerAlong = now.doubt?.along ?? (now.lost ? null : now.along)
      const passLeft =
        left && elsewhere && (before.phase !== 'on' || before.near > 0) ? onPassLeft(track, left, { at: now.at, accuracy: now.accuracy, speed, heading: course, gap: now.gap }, trackerAlong) : null
      // While the tracker is weighing up a jump to somewhere else on the route its place is the old one and its gap the new one's: not a fix on the route (`doubt`).
      // How far the phone is from the route is from the nearest part of it, not from the place the tracker holds (see `offRouteGap`).
      const reading: RouteFix = { time: now.time, at: now.at, accuracy: now.accuracy, speed, gap: offRouteGap(now), along: now.along, furthest: now.furthest, lost: now.lost, doubt: now.doubt !== null, passLeft }
      // The machine is told what the watch knows: whether the phone has been unseen, whether it is still on its way to where the round starts, and
      // whether the phone was dark or gave poor fixes not long ago (a rejoining told now is shaky, which the banner says).
      const step = stepWatched(watchRef.current, before, reading, reachAlong.current)
      watchRef.current = step.watch
      let state = step.state
      let event = step.event
      // Back on the pass the route was left on, by the ground, where the tracker had the phone elsewhere (another pass of the same street): the round is
      // put back on that pass, where the phone is along it. Not by a restart: nothing is counted done by it, what is being said goes on, and the side is
      // said only if it is not the one said last. The furthest reached goes back to the place left, or here if that is further on.
      const passBack = left && passLeft !== null && state.phase === 'on' && state.left?.along === passLeft ? passLeft : null
      if (left && passBack !== null) {
        const settle = Math.max(left.furthest, passBack)
        const put = rebaseProgress(track, { ...now, along: passBack, furthest: settle, lost: false, doubt: null, turned: null, recent: [], lately: undefined, folding: undefined, foldAt: undefined, backward: 0 })
        progressRef.current = put
        setProgress(put)
        if (now.furthest > settle) lowerFurthest(settle)
        // Holding back a jump, the stops passed meanwhile on the pass left are caught up as at a 'back' (below).
        if (event !== 'back') restartRef.current = left.along
      }
      // Driving back towards where the route was left, without asking to be taken back, is being taken back: it does not wait to be told. On a fix
      // on the route, whose place along it is where the car is, whenever it comes while back on the route somewhere else.
      const onIt = !now.lost && now.doubt === null && reading.gap <= ON_ROUTE_M
      if (
        before.phase === 'rejoined' &&
        before.left &&
        before.rejoin &&
        state.phase === 'rejoined' &&
        onIt &&
        Math.abs(now.along - before.left.along) <= Math.abs(before.rejoin.along - before.left.along) - CLOSING_M
      ) {
        state = takeMeBack(before)
        event = null
        capRef.current = before.left.furthest
        lowerFurthest(before.left.furthest)
      }
      // Asked again, after being taken back and going on along the route instead (see `stepReturning`), or asked with the furthest reached held for
      // any other reason: it is let go with the new place, as on first coming back onto the route somewhere else, so that it gets to the end of the
      // route with the driver and the wait ends there. Not when asked again after leaving the route on the way back and coming back onto it somewhere
      // else, which may be no more than a drift of the GPS or a detour on the way, as into the start of a round that ends where it starts: the
      // furthest reached stays, and the wait ends at the end of the route only as it does while being taken back (`backRef`, see the fix effect).
      if (state.phase === 'rejoined' && before.phase !== 'rejoined' && (before.phase === 'returning' || backRef.current === null)) capRef.current = null
      // Being guided back lasts until the driver is on the route again.
      guidedRef.current = state.phase === 'returning' || (state.phase === 'off' && guidedRef.current)
      offRef.current = state
      setOff(state)
      // On the route again, the blocks driven past while back on it somewhere else are forgotten: from where it was left, they are still to come. So
      // they are once a jump along it held back is let go, with a fix on the route taken as following it (one off it, or not near it, leaves the
      // count of fixes towards asking to start again, and the blocks with it), as the driver may have gone back for them. But not one the car is past
      // on the part it was following as the jump is let go, by more than its alert distance, as on the route its alert would have gone by then: it was
      // driven past meanwhile, as on a drift of the GPS onto a later street beside it, so it is passed, and its other passes stay quiet. (Not at the
      // jump itself: a real turn onto the later street just before the block, asked about or driven back from, has not passed it, and it alerts again
      // as the car gets to it, as it does when the jump is let go with the car still in its zone.)
      if (state.phase === 'on' && state.near === 0 && (before.phase !== 'on' || state.left !== before.left)) {
        const here = passBack ?? now.along
        const passed = before.phase === 'on' ? allOccsRef.current.filter((o) => waitPassedRef.current.has(o.key) && o.at + radius.block < here && !handledRef.current.has(o.key)).map((o) => o.key) : []
        if (passed.length) saveRound([...handledRef.current, ...passed, ...blockOthers(allOccsRef.current, passed)], savedFurthest.current, [], passed)
        waitPassedRef.current = NONE_PASSED
        setWaitPassed(NONE_PASSED)
      }
      if (event === 'went-off') {
        // An alert that was showing is for a place the driver is no longer at: it goes, and may come up again when they are back. Not one for a stop
        // already behind the place the route was left at: that is gone by, and no longer alerts when they are back. Leaving the route again while the
        // round waits for the driver back on it somewhere else, or takes them back from there, an apartment block whose alert is still waiting to go,
        // that the car is already past there, is kept as one driven past then (see `waitPassed`): *Carry on from here* further on counts it as passed.
        // Any apartment block whose alert goes so is kept as one that came up (see `leftUp`).
        const gone: Occurrence[] = []
        const waiting = before.phase === 'rejoined' || before.phase === 'returning'
        for (const o of queueRef.current) {
          if (state.left && !byPosition(o, radius) && o.at < state.left.along - slackFor(radius)) {
            gone.push(o)
            continue
          }
          if (waiting && o.stop.type === 'block' && seen.current.has(o.key) && !byPosition(o, radius) && o.at < now.along - slackFor(radius) && !waitPassedRef.current.has(o.key)) {
            waitPassedRef.current = new Set([...waitPassedRef.current, o.key])
            setWaitPassed(waitPassedRef.current)
          }
          if (o.stop.type === 'block' && seen.current.has(o.key) && !leftUpRef.current.has(o.key)) {
            leftUpRef.current = new Set([...leftUpRef.current, o.key])
            setLeftUp(leftUpRef.current)
          }
          seen.current.delete(o.key)
          announced.current.delete(o.key)
          heldRef.current.delete(o.key)
        }
        setQueue([])
        // A bundle among them was up with its Dropped button and went by with no tap, so it is missed, as on the road, and the list can still mark it
        // dropped. Earlier passes of it go with it (see `earlierPasses`), as they do when a pass goes by on the road. An apartment block among them was
        // driven past with its alert up, so it takes its other passes with it, as on the road (see blockPasses.ts): it is still in `seen` here.
        if (gone.length) {
          const keys = gone.map((o) => o.key)
          const passed = passedBlocks(gone, seen.current)
          saveRound(
            [...handledRef.current, ...keys, ...earlierPasses(occsRef.current, keys, handledRef.current), ...blockOthers(allOccsRef.current, passed)],
            savedFurthest.current,
            missedAmong(gone),
            passed,
          )
          const bundles = gone.filter((o) => o.stop.type === 'bundle')
          if (bundles.length) setToast({ message: missedNotice(bundles.map((o) => bundleNameOf(o.stop))) })
        }
      }
      if (event === 'back' && before.left) {
        // The turn that was missed is met again, so it is said again, wherever in view of the place the route was left it is: on a stretch of transit that is as far as the first cue, a kilometre.
        for (const key of [...saidTurn.current.keys()]) if (key >= before.left.along - TURN_KM_M) saidTurn.current.delete(key)
        // (Back on the pass left by the ground, the phone is heading its way, whatever the pass the tracker had it on.)
        if (forward || passBack !== null) {
          // Stops in the stretch skipped over, if it was further on, are gone by, but for the bundles (see `caughtUp`); and the furthest reached, if it had gone on with a rejoin, is where the driver is.
          restartRef.current = before.left.along
          capRef.current = null
          const settle = Math.max(before.left.furthest, passBack ?? now.along)
          if (now.furthest > settle) lowerFurthest(settle)
        } else {
          // Coming back down the route, the stretch skipped over is still to be driven.
          restartRef.current = null
          capRef.current = before.left.furthest
          lowerFurthest(before.left.furthest)
        }
      }
      // Going off, and a reminder, say where the place left is, by the route there, as the banner does.
      const guide = (event === 'went-off' || event === 'remind') && state.left ? guideToLeft(now.at, { ...state.left, at: snapAtDistance(track.points, state.left.along)?.point ?? state.left.at }, course) : null
      announceOff(event, reading, state, guide)
    },
    [announceOff, lowerFurthest, saveRound, seeVisit, track],
  )

  // Each fix moves the driver along the route. Which way the phone is heading tells a return pass from the first, which lie on the
  // same road: it is the phone's own course while that is there (only while it is really moving), and otherwise the way it has
  // been going over the last few dozen metres, if that is clear. A fix that was set aside, or seen before, changes nothing.
  useEffect(() => {
    if (!fix) return
    // Every fix the phone gives is watched, whatever the tracker makes of it: a good one more than 10 s after the last means the phone was unseen
    // (in the background, or under poor sky) and may have driven on along the route. Fixes set aside, and those while standing still, count too:
    // they are what keep a stop from looking like a gap.
    watchRef.current = watchFix(watchRef.current, fix)
    const course = fix.heading ?? trailHeading(trail.current, fix.accuracy)
    const before = progressRef.current
    let now = advance(track, before, fix, course)
    // A phone standing still is seen where it was, for a visit to a stop away from the route (see `stillSeen`), though the tracker says nothing new.
    if (now === before && before && standsStill(before, fix) && startedRef.current && reachedRef.current) visitRef.current = stillSeen(visitRef.current, fix.time ?? null)
    // Kept for replaying, while that is on: the fix as the phone gave it, and where the tracker put the driver (nothing, for a fix it set aside).
    if (driveRef.current) logFix(driveRef.current, fix, now && now !== before ? now : null)
    if (!now || now === before) return
    // The way the route runs here, when the phone is on it, and whether the phone is going that way (or can't say).
    const routeBearing = onTheRoute(now.gap, now.accuracy, now.lost) ? (track.bearings[now.idx] ?? null) : null
    const forward = course === null || routeBearing === null || angleBetween(course, routeBearing) <= FORWARD_DEG
    forwardRef.current = forward
    // Being taken back to where the route was left, the furthest reached stays where it was then, until the driver is back there: it
    // would jump on with the place they came back onto the route at, and the turns on the way back would be hidden. Back on the route
    // and going on along it, it is let go. So it is at the end of the route, on a fix the tracker is sure of: a driver taken back who drives on
    // to the end instead, with too little route left to be asked again (see `RETURN_GIVE_UP_M`), has got there, and the furthest reached goes
    // there with them, so the wait ends there (below), as it does for one who never asked. Only where the end of the route is RETURN_GIVE_UP_M or
    // more from the place left, in a straight line, and they are no nearer it than at the nearest they have been to it along the route (`rejoin`,
    // see `stepReturning`): the way back to a place left near the end can run along the end of the route, past the place left to a depot to turn
    // round, or on a round that ends where it starts, round into the start and on, and that is not the end of the round. Nearer than that, a driver
    // who goes on through the end and away has gone home once they are off the route past its end, RETURN_GIVE_UP_M further from the place left
    // than they have been since being taken back (`backRef`): the furthest reached goes to where they got at the end, and the wait ends then, though
    // the furthest reached was let go on the way home, where it passes a part of the route before the place left. So too once asked again after
    // leaving the route on the way and coming back onto it somewhere else, which keeps the furthest reached where it was (see `weighOff`).
    const o = offRef.current
    const away = o.left && (o.phase === 'returning' || (o.phase !== 'on' && backRef.current !== null)) ? haversine(now.at, o.left.at) : null
    const atEnd = !now.lost && now.doubt === null && now.along >= routeEndRef.current - END_QUIET_M
    const was = away === null ? null : backRef.current
    const back = away === null ? null : { nearest: Math.min(was?.nearest ?? away, away), end: atEnd ? Math.max(was?.end ?? 0, now.along) : (was?.end ?? null) }
    backRef.current = back
    const goneOn =
      capRef.current !== null &&
      (o.phase === 'returning' || o.phase === 'rejoined') &&
      atEnd &&
      away !== null &&
      away >= Math.max(RETURN_GIVE_UP_M, o.left && o.rejoin ? haversine(o.rejoin.at, o.left.at) : 0)
    const goneHome = o.phase === 'off' && back !== null && back.end !== null && away !== null && away >= back.nearest + RETURN_GIVE_UP_M
    if (goneOn || goneHome) {
      capRef.current = null
      backRef.current = null
      const reached = goneOn ? now.along : (back?.end ?? now.along)
      if (now.furthest < reached) now = { ...now, furthest: reached }
    } else if (capRef.current !== null) {
      if (now.furthest > capRef.current) now = { ...now, furthest: capRef.current }
      if (now.along <= capRef.current || (offRef.current.phase === 'on' && forward)) capRef.current = null
    }
    progressRef.current = now
    speedRef.current = fix.speed ?? null
    trail.current = pushTrail(trail.current, { lat: now.at.lat, lng: now.at.lng, time: now.time ?? fix.time })
    setHeadingDeg(course)
    // The map's own heading: the course when there is one, held when there isn't, and from the route's own direction at the start.
    const dt = mapHeadingTime.current === null || fix.time === undefined ? 1 : (fix.time - mapHeadingTime.current) / 1000
    mapHeadingTime.current = fix.time ?? null
    setMapHeading((m) => holdHeading(m, course, routeBearing, dt))
    setProgress(now)
    // Off the route? Only for a fix that was taken in (not one the tracker set aside, which comes back as the old position), that moved
    // the phone or says it is going, once the round has started, and not once it is over: at the end of the route, or with every stop
    // done, the driver is going home.
    const stepped = lastStepAt.current
    const moving = (fix.speed ?? 0) >= 1.5 || !stepped || haversine(stepped, now.at) >= STEP_MOVED_M
    if (now.time !== before?.time && moving && startedRef.current) {
      lastStepAt.current = now.at
      if (finishedRef.current || now.furthest >= routeEndRef.current - END_QUIET_M) {
        // Whatever the machine was keeping is let go, once: off the route, back on it somewhere else, being taken back, and a jump along it held
        // back too (on the route, with fixes counted towards asking about it), with the place left the map keeps (see `keptPlace`). Kept, the map
        // would show the line back to the place left and the bold line there for good, and the turn card would stay hidden.
        if (offRef.current !== startOffRoute) {
          offRef.current = startOffRoute
          setOff(startOffRoute)
          setMapHold(null)
          waitPassedRef.current = NONE_PASSED
          setWaitPassed(NONE_PASSED)
        }
      } else {
        weighOff(now, fix.speed ?? null, forward, course)
      }
    } else if (now.time !== before?.time && startedRef.current && reachedRef.current && !finishedRef.current && now.furthest < routeEndRef.current - END_QUIET_M) {
      // Standing still is not weighed for leaving the route, but a visit to a stop away from it still sees where the phone is (see `stepVisit`).
      seeVisit(now)
    }
  }, [fix, track, weighOff, seeVisit])

  // Record this round: a drive is begun when it is turned on, and again for a route edited from the road, so each drive has the line it was driven on.
  useEffect(() => {
    driveRef.current = null
    if (!recordDrive) return
    let gone = false
    void startDrive(routeName, route.points).then((id) => {
      if (!gone) driveRef.current = id
    })
    return () => {
      gone = true
      driveRef.current = null
    }
  }, [recordDrive, routeName, route.points])
  const changeRecordDrive = () => {
    setRecordDrive(!recordDrive)
    saveRecordDrive(!recordDrive)
    setToast({ message: recordDrive ? 'Stopped recording this round.' : 'Recording this round. Save it from Setup.' })
  }

  // After the route is edited from the road its points have new numbers: the driver's place is found again from how far along they are.
  useEffect(() => {
    const p = progressRef.current
    if (!p) return
    const next = rebaseProgress(track, p)
    progressRef.current = next
    setProgress(next)
  }, [track])

  // What is waiting to be shown is looked up again in the edited route, and a stop that no longer alerts goes. One that has just started
  // to alert, behind the driver, is one they have already gone by, so it counts as done and doesn't hold up the count; so is one whose
  // alert moved behind the driver with no leg ahead that it alerts on; one still to be passed on the other leg of a court, where it is
  // quiet, is left out instead, so taking the change back brings it back; and an apartment block the change left on no side thrown, whose
  // first pass is behind, is told of where the route passes it next, so it still alerts once (see `keepAlertsAhead`).
  const alertsBefore = useRef(occs)
  useEffect(() => {
    const before = alertsBefore.current
    alertsBefore.current = occs
    const byKey = new Map(occs.map((o) => [o.key, o]))
    // A stop that stopped alerting, and may alert again (the change is taken back), is forgotten as one already seen and said.
    for (const { key } of before) {
      if (byKey.has(key)) continue
      seen.current.delete(key)
      announced.current.delete(key)
      heldRef.current.delete(key)
    }
    const waiting = queueRef.current
    // An alert up by place stays so (see `keepPlaced`): judged along the route it would be gone by, and missed, at once.
    const live = new Map(keepPlaced(occs, waiting).map((o) => [o.key, o]))
    const next = waiting.flatMap((o) => {
      const now = live.get(o.key)
      return now ? [now] : []
    })
    if (next.length !== waiting.length || next.some((o, i) => o !== waiting[i])) setQueue(next)
    const p = progressRef.current
    if (!p) return
    // What the change made of the passes at the head of a court is kept with the round at once, so Continue Round puts them back as they were (see `resumedLegs`).
    const kept = courtLegsOf(fresh, occs)
    if (!sameCourtLegs(kept, roundRef.current.courtLegs)) commitRound(withCourtLegs(roundRef.current, kept))
    const behind = keepAlertsAhead(route, allOccs, before, occs, p.along, radius).done.flatMap((key) => {
      const o = byKey.get(key)
      return o && !handledRef.current.has(key) ? [o] : []
    })
    // While a turn round is not sure yet, `p.along` is where the turn put the driver, which it may take back: a stop behind that but not behind
    // where it put them from is put by with the hold, as a stop gone by then is (see `holdLeftBehind`), and is done only once the turn is sure.
    const put = holdLeftBehind(turnHold.current, behind, slackFor(radius), radius)
    turnHold.current = put.hold
    const gone = put.now.map((o) => o.key)
    if (gone.length) saveRound([...handledRef.current, ...gone], savedFurthest.current)
  }, [occs, fresh, radius, saveRound, commitRound, route, allOccs])

  // The furthest reached is kept with the round a hundred metres at a time, so that carrying on later starts from there.
  useEffect(() => {
    if (!progress) return
    const far = Math.floor(progress.furthest / SAVE_EVERY_M) * SAVE_EVERY_M
    if (far <= savedFurthest.current) return
    savedFurthest.current = far
    saveRound([...handled], far)
  }, [progress, handled, saveRound])

  // What the driver is near. This runs for every move of the driver, and when the stops done, the route, the distance or the order of the bundles change.
  useEffect(() => {
    if (!progress) return
    // The first fix on the route after Continue Round (the place carried on from is only on paper): a house at the head of a court the driver is
    // between the two legs of, thrown on the leg ahead, is put there, once (see `legsOnResume`). The effect that follows the passes keeps that
    // with the round, and this one runs again with them. The updater keeps the legs' own `fresh`: in here `fresh` is the alerts coming up, declared below.
    if (resumeRef.current && !progress.lost) {
      resumeRef.current = false
      const moved = legsOnResume(route, allOccs, occs, handled, progress.along, radius)
      if (moved !== occs) {
        // Once, at the first fix on the route after Continue Round (the ref is cleared above), which the render cannot tell from the fixes after it.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setLegs((l) => ({ fresh: l.fresh, occs: moved }))
        return
      }
    }
    const driverAt = progress.along
    const pos = progress.at

    // Only the bundle next in the driver's list alerts (see `gatedOccurrences`). One up that no longer is, after a reorder, a drop, a miss or an Undo, goes
    // without a word: not done, not missed, and it may alert again once it is next. It is gone before anything below can take it for driven past.
    const nextAtStart = nextBundleId(occs, roundRef.current, bundleOrder)
    const notNext = notNextAlerts(queueRef.current, nextAtStart)
    for (const o of notNext) {
      seen.current.delete(o.key)
      announced.current.delete(o.key)
      heldRef.current.delete(o.key)
    }
    if (notNext.length) setQueue((q) => q.filter((o) => !notNext.some((n) => n.key === o.key)))
    const up = notNext.length ? queueRef.current.filter((o) => !notNext.includes(o)) : queueRef.current

    // A turn round the tracker is not sure of yet (see turnHold.ts): the alerts up as it began are judged where the driver was put from, and a
    // stop along the route gone by meanwhile is put by, until the turn is sure (they are done) or undone (they are still to come, and may alert again).
    const step = stepForNext(stepTurnHold(turnHold.current, progress, up, track.cum[track.cum.length - 1] ?? 0), nextAtStart)
    for (const o of step.release) {
      seen.current.delete(o.key)
      announced.current.delete(o.key)
      heldRef.current.delete(o.key)
    }

    // An alert goes when you are away from its stop (only a bundle drop's has a button, Dropped, and it stays up till then). Driving on
    // past a stop counts it as done, and backing away from it first lets it alert again when you come back. A bundle drop driven past
    // like that, without Dropped, is recorded as missed. One fix too poor to say where the car is says nothing of a stop met by where it is.
    const placeFix = progress.accuracy <= POSITION_MAX_ACCURACY_M ? pos : undefined
    // A fix good enough to go by from one fix to the next: as good as the tracker needs to set aside a jump by itself, and with the tracker not doubting where it has put the
    // driver, as a good fix just after a throw leaves it, still at the thrown place. Any other can be thrown ahead of the car or back from it, so it does not end a bundle's alert
    // along the route: that stays up with its Dropped button, and the next good fix judges it.
    const goodFix = progress.accuracy <= OUTLIER_ACCURACY_M && progress.doubt === null
    const left = up.flatMap((o) => {
      const exit = zoneExit(o, judgedAt(o, driverAt, step.hold), radius, placeFix)
      if (exit && !goodFix && o.stop.type === 'bundle' && !byPosition(o, radius)) return []
      return exit ? [{ o, exit }] : []
    })
    const gone = new Set(left.map((l) => l.o.key))
    // While off the route, or on a part of it that is not where it was left, the place along the route is not where the driver is, so
    // going 'past' a stop along it says nothing: it may alert again. A stop away from the route is met by where the driver is, whatever the route says.
    // A bundle back on the route somewhere else is the exception: the phone is on the route and reading near, so its alert going by is a real pass, and
    // left forgotten it would stay next behind the car, and every bundle after it silent. An apartment block is not passed either while a jump along
    // the route is held back (on it, with fixes counted towards asking about it, see `stepOn`): the car is on another part of the route, or turned
    // off just before the block, and the round may ask about it, so the block waits as one driven past while it asks does (below). One the car is
    // past by more than its alert distance on the part it was following when the jump is let go, as after a drift of the GPS onto a later street
    // beside it, is passed then (see `weighOff`).
    const offAt = offRef.current
    const phase = offAt.phase
    const jumped = phase === 'on' && offAt.near > 0
    const onRoute = phase === 'on'
    const backOn = phase === 'rejoined'
    const reallyPassed = (o: Occurrence) => (onRoute && !(jumped && o.stop.type === 'block')) || byPosition(o, radius) || (backOn && o.stop.type === 'bundle')
    let goneBy: Occurrence[] = []
    if (left.length) {
      setQueue((q) => q.filter((o) => !gone.has(o.key)))
      for (const l of left) {
        if (l.exit === 'back' || (l.exit === 'passed' && !reallyPassed(l.o))) {
          // An apartment block driven past with its alert up, back on the route somewhere else or being taken back from there, is kept for *Carry on
          // from here* (see `waitPassed`); so is one driven past before the round asks, back on the route but still off it, or with a jump along it
          // held back, while the fixes on it are counted towards asking (see `stepOff` and `stepOn`). Driving back along the route towards the place
          // left, it is backed away from, which is not kept.
          const asking = backOn || jumped || phase === 'returning' || (phase === 'off' && offAt.near > 0)
          if (asking && l.exit === 'passed' && l.o.stop.type === 'block' && seen.current.has(l.o.key) && !waitPassedRef.current.has(l.o.key)) {
            waitPassedRef.current = new Set([...waitPassedRef.current, l.o.key])
            setWaitPassed(waitPassedRef.current)
          }
          seen.current.delete(l.o.key)
          announced.current.delete(l.o.key)
          heldRef.current.delete(l.o.key)
        }
      }
      goneBy = left.filter((l) => l.exit === 'passed' && !handled.has(l.o.key) && reallyPassed(l.o)).map((l) => l.o)
    }
    const put = holdGoneBy(step.hold, goneBy, radius)
    turnHold.current = put.hold
    setTurnHeld(heldKeys(put.hold))
    // The stops done now, and those put by over a turn round that stood, in one save: `handled` is this render's, so a second save would undo the first.
    const settled = doneNow(put.now, step.settle, handled, onRoute || backOn, radius)
    const nameOf = (key: string) => bundleNames.get(key) ?? 'a bundle drop'
    let done: ReadonlySet<string> = handled
    if (settled.done.length) {
      // A pass of a bundle that goes by takes the earlier passes of the stop with it: those driven by while it was not next would keep it to do for ever.
      // An apartment block driven past with its alert up takes every other pass of it: it alerts only until it has been passed once (see blockPasses.ts).
      const keys = settled.done.map((o) => o.key)
      const passed = passedBlocks(settled.done, seen.current)
      done = new Set([...handled, ...keys, ...earlierPasses(occs, keys, handled), ...blockOthers(allOccs, passed)])
      saveRound([...done], savedFurthest.current, settled.missed, passed)
      if (settled.missed.length) setToast({ message: missedNotice(settled.missed.map(nameOf)) })
    }

    // A round just started or skipped to is at that spot only on paper, until the first fix says where the phone really is.
    if (progress.lost && progress.time === null) return
    // A next bundle the car has gone by with no alert (see `wentByUnseen`) is judged from one fix to the next, but not on the way to the route, off it, on a jump
    // along it that the off-route machine has yet to believe, or over a turn round not sure yet: where the driver is put along the route then says nothing of what they drove past.
    // Nor on a fix too poor to go by, thrown forward past a bundle the car has not got to: that says nothing of the stretch, which the next good fix judges whole.
    const reach = reachedAt(progress, put.hold)
    const offNow = offRef.current
    const judged = reachedRef.current && offNow.phase === 'on' && offNow.near === 0 && !put.hold
    // The first good fix on the route after the round was started or skipped to a spot finds the car some way past it, by the time it was
    // confirmed: the stops in between would be neither done nor alerting, so they count as gone by (if the car is not far from the spot). It builds on the stops
    // just done, for the same reason. A poorer fix waits for the next: it can be thrown past a house the car has not got to. No bundle counts: that fix is no proof the car
    // drove the stretch, as one crossing the road on the way to the spot has not, so a next bundle in it stays next, alerts by place if the car comes to it, and is told of below if it is left behind.
    // Nor does a stop whose alert is up: it goes as the car leaves its zone, and an apartment block is passed then (one kept up by a carry-on, see `restartAt`).
    const from = restartRef.current
    let unseen: string[] = []
    if (from !== null && !progress.lost && goodFix) {
      restartRef.current = null
      const ahead = progress.along - from
      if (ahead > 0 && ahead < CATCH_UP_M) {
        const gone = caughtUp(occs, done, progress.along, radius).filter((key) => !seen.current.has(key))
        if (gone.length) {
          done = new Set([...done, ...gone])
          saveRound([...done], savedFurthest.current)
        }
      }
    } else if (judged && goodFix && lastJudged.current && Math.abs(reach - lastJudged.current.reach) - haversine(lastJudged.current.at, pos) <= DRIVEN_SLACK_M) {
      unseen = wentByUnseen(occs, roundRef.current, bundleOrder, lastJudged.current.reach, reach, pos, radius, seen.current, firstLink(occs, lastJudged.current.next, settled.missed))
    }
    if (unseen.length) {
      done = new Set([...done, ...unseen, ...earlierPasses(occs, unseen, done)])
      saveRound([...done], savedFurthest.current, unseen)
      setToast({ message: missedNotice([...settled.missed, ...unseen].map(nameOf)) })
    }
    const next = nextBundleId(occs, roundRef.current, bundleOrder)
    lastJudged.current = !judged ? null : goodFix ? { reach, next, at: pos } : lastJudged.current
    // The passes that may alert, with the list as it stands after the stops done just now: a bundle next from this fix on alerts on this fix, if the car is beside it.
    const gated = gatedOccurrences(occs, next, done, reach, radius)
    // A pass of an apartment block that comes into reach while another pass of it has come up and is not settled yet (the two ends of a court, close
    // together, each thrown) waits: that pass, driven past, settles it (see blockPasses.ts), and one backed away from or written off leaves it free to
    // come up. It goes by `seen`, not by what is up, as a pass put by over a turn round not sure yet is in `seen` until the turn settles or undoes it.
    // Of two passes of one block that come into reach on the same fix, only the first comes up. So, too, for a block driven past with its alert up while
    // the round waits for the driver back on the route somewhere else, or takes them back from there (see `waitPassed`): its other passes wait with it,
    // until *Carry on from here* settles them, or the driver is back where the route was left and it is still to come.
    const blockUp = new Set([
      ...occs.filter((o) => o.stop.type === 'block' && seen.current.has(o.key) && !done.has(o.key)).map((o) => o.stop.id),
      ...allOccs.filter((o) => waitPassedRef.current.has(o.key)).map((o) => o.stop.id),
    ])
    const fresh = approachingOccurrences(driverAt, pos, gated, done, radius, progress.accuracy).filter((o) => {
      if (seen.current.has(o.key)) return false
      if (o.stop.type !== 'block') return true
      if (blockUp.has(o.stop.id)) return false
      blockUp.add(o.stop.id)
      return true
    })
    let beepSeconds = 0
    if (fresh.length) {
      fresh.forEach((o) => seen.current.add(o.key))
      setQueue((q) => [...q, ...fresh])
      // A bundle alert is the thing to answer, and its Dropped button is where a sheet's Done is, so the sheets make way for it.
      if (fresh.some((o) => o.stop.type === 'bundle')) {
        setMenuOpen(false)
        setBundlesOpen(false)
      }
      const has = (type: StopType) => fresh.some((o) => o.stop.type === type)
      beepSeconds = has('nothrow') ? sound.noThrow() : has('request') ? sound.request() : has('block') ? sound.block() : sound.bundle()
    }
    // A next bundle the car has gone by, and not counted missed, stays next: the driver may mean to go back, or to take it on a later pass, and it alerts then. But every bundle after it
    // is silent while it is, even those still ahead, so the list must not stand still with nothing said: they are told once, as soon as it costs them a bundle (see `nextHoldsUp`), which
    // can be many kilometres before it is left behind for good (see `nextLeftBehind`), with nothing else said. That goes for one the list came to by itself as much as one that went by
    // while it was next: a first pass gone by with no tap leaves that stop next while the car goes by the bundles after it, and the list then comes to them behind it. Not for one the
    // driver moved to the top of the list when it was already behind the car (see `changeOrder`). Only on a fix that can say so, once the route has been reached. The memory (see
    // `mayTellBehind`) outlasts a skip or a carry-on, which is how a carry-on past the bundle is told of.
    if (reachedRef.current) {
      if (next !== null && (next !== listNext.current || (judged && goodFix && nextStillAhead(occs, next, done, driverAt, radius)))) mayTellBehind.current.add(next)
      if (next !== listNext.current) goneBefore.current = listNext.current === undefined ? new Set() : behindLast.current
      listNext.current = next
    }
    // Only from a fix that says where the car is: a poor one, thrown back, would have a pass gone by again when it never was.
    if (goodFix) {
      const behindNow = bundlesBehind(occs, driverAt, radius)
      if (judged) goneBefore.current = new Set([...goneBefore.current].filter((key) => behindNow.has(key)))
      behindLast.current = behindNow
    }
    // It waits its turn: for the bar, as it would push off a notice (Undo after a drop, or the name of a bundle just missed), and for the words of any alert, which would take its place:
    // those on this fix, and with the voice on those of a no-throw row held for the side, which can be named on any fix.
    const free = !barBusyRef.current && !settled.missed.length && !unseen.length && !fresh.length && (!voiceRef.current || heldRef.current.size === 0)
    if (judged && goodFix && free && next !== null && mayTellBehind.current.has(next) && !toldBehind.current.has(next) && !up.some((o) => o.stop.id === next && !gone.has(o.key))) {
      const behindCar = nextLeftBehind(occs, next, done, driverAt, pos)
      if (behindCar || nextHoldsUp(occs, next, done, driverAt, radius, goneBefore.current)) {
        toldBehind.current.add(next)
        const name = bundleNameOf(occs.find((o) => o.stop.id === next)?.stop ?? {})
        setToast({ message: behindCar ? leftBehindNotice(name) : stillNextNotice(name) })
        if (voiceRef.current) say(behindCar ? NEXT_BEHIND_SPEECH : stillNextSpeech(name))
      }
    }
    // The car into another named section, or out of the last. Only a fix that can say where the car is, as a thrown one would tell of a section it is nowhere near. A round over
    // needs none: the section ends where the last stop is done, wherever the car then goes.
    let sectionWords = ''
    let sectionShort: string | undefined
    if ((judged && goodFix && progress.gap <= SECTION_ROAD_M) || finishedRef.current) {
      const step = watchSection(sectionWatch.current, resolved.list, { along: driverAt, time: progress.time ?? 0, forward: forwardRef.current, routeEnd: track.cum[track.cum.length - 1] ?? 0, over: finishedRef.current })
      sectionWatch.current = step.watch
      if (step.note) {
        setSectionNote(step.note)
        sectionWords = sectionSpeech(step.note)
        sectionShort = sectionAgain(step.note)
        sectionTold.current++
      }
    }
    if (!voiceRef.current) return
    // With the voice on, the side thrown is said as it changes, a few metres before the change so the word is done by then, and once
    // where the round starts. It is queued: it breaks in on another alert's words being said, which are said again in full after it (see
    // `CUT_GRACE_MS`), and a no-throw row and it are said in the order asked, neither cutting the other off (see `SayOptions.warning`).
    // The cue is stepped on every fix, but the word is asked for after the alerts' words of this fix, so a no-throw row that comes up as
    // the side changes is said first, before the house, and the side word right after it.
    const word = progress.lost ? null : sideCueRef.current.update(sideAt(route, progress.idx), sideAtAlong(route, track.cum, progress.along + sideLookAheadM(speedRef.current)), progress.along)
    const saySide = () => {
      if (word) say(sideWords(word), { queue: true, afterMs: beepSeconds * 1000, stale: () => sideCueRef.current.last() !== word })
      // Last of all: a section is not worth holding up a warning, a turn or the side for, so it waits for them, and is said again if they cut it off,
      // for a while. Newer words for a section, or a start or a skip, overtake it.
      if (sectionWords) {
        const told = sectionTold.current
        const askedAt = Date.now()
        say(sectionWords, { minor: true, again: sectionShort, afterMs: beepSeconds * 1000, stale: () => sectionTold.current !== told || Date.now() - askedAt > SECTION_SAY_MS })
      }
    }
    if (!fresh.length && heldRef.current.size === 0) {
      saySide()
      return
    }
    // The house numbers are said once the beep is over: a row of no-throw houses all together, the first time any of it comes up, and
    // only once the side thrown where the driver is takes in their side (until then they are held). Other stops are said as they come up.
    const plan = planVoice({
      route,
      allOccs,
      occs,
      handled: done,
      radius,
      queue: up.filter((o) => !gone.has(o.key)),
      fresh,
      announced: announced.current,
      held: heldRef.current,
      driver: { idx: progress.idx, along: progress.along, driven: progress.furthest, pos, heading: headingDeg },
    })
    for (const key of plan.announce) {
      announced.current.add(key)
      alertWords.current.set(key, plan.text)
    }
    heldRef.current = new Set(plan.held)
    // Said whole, so the next alert waits for them instead of cutting them short; a no-throw row is a warning, which cuts off any other
    // alert's words and goes before them, but waits for a side word being said or asked before it (see `SayOptions.warning`); on this fix
    // it is asked for before the side word. Left out if the driver has gone by all they name before their turn comes.
    // (`gated`, as a bundle up by place is never gone by: judged along the route its words would be dropped for being behind the car.)
    // A no-throw row that failed gets no second try once the car is level with it: named over the next houses it could be taken for one of them.
    // Other alerts keep theirs, as their words are of use for longer and missing words are what drivers notice.
    if (plan.text) say(plan.text, { urgent: true, whole: true, warning: plan.noThrow, afterMs: beepSeconds * 1000, stale: alertWordsStale(plan.announce, gated, () => progressRef.current, radius), retryStale: plan.noThrow ? alertWordsLevel(plan.announce, gated, () => progressRef.current, radius) : undefined })
    saySide()
  }, [progress, handled, occs, allOccs, route, track, radius, headingDeg, saveRound, bundleNames, bundleOrder, resolved])

  // The alert showing is for the nearest no-throw house still ahead, or else the nearest of the others. For a no-throw house it is for
  // the whole row it is in, numbers and all, so the driver sees at once which houses to leave out, with an apartment block still to come
  // in it (its papers are not hidden by the house), and the others that wait are counted (not those already gone by, which are only
  // waiting to go).
  const here0 = progress?.at ?? null
  // Not an alert held over a turn round not sure yet that the driver, put on the way back, has gone by: the banner would show it as passed (see `shownQueue`).
  const shown = shownQueue(queue, turnHeld, driven, along, here0, radius)
  const current = pickCurrent(shown, driven, along, here0, radius)
  const row = current ? houseRow(route, allOccs, occs, handled, current, radius) : []
  const blockAhead = bannerBlock(shown, current, driven, along, here0, radius)
  // A bundle's alert up behind another stop's banner keeps its Dropped button, in that banner.
  const bundleUp = bannerBundle(shown, current)
  const toDrop = current?.stop.type === 'bundle' ? current : bundleUp
  const waiting = bannerWaiting(shown, [...row, ...(blockAhead ? [blockAhead] : []), ...(bundleUp ? [bundleUp] : [])], driven, along, here0, radius)
  // The photo of the place, if the driver has taken one: of the stop the alert is for, the next house of a row of them.
  const picture = photoFor({ current, bundleUp, blockAhead }, photoIds, photoNoThrow, putAway)
  // One put away comes back with the stop's next alert.
  const stillAway = stillPutAway(putAway, queue)
  if (stillAway !== putAway) setPutAway(stillAway)
  // On the map, the houses the alert is for stand out, with their numbers.
  const activeStops = row.map((o) => o.stop.id)
  // Off the route: how far and which way it is to where the route was left (the map's line there is further down).
  const leftAt = off.left
  const guiding = (off.phase === 'off' || off.phase === 'returning') && progress && leftAt
  const leftPoint = guiding ? (snapAtDistance(route.points, leftAt.along)?.point ?? leftAt.at) : null
  const guideInfo = guiding && leftPoint ? guideToLeft(progress.at, { ...leftAt, at: leftPoint }, headingDeg ?? mapHeading) : null
  // A stop off the route is met by where the driver is: its distance is how far off it is, and its side is the side it is on
  // as the driver comes up to it. One along the route has a distance and a side along the route.
  const ahead = current ? aheadOf(current, along, here0, radius) : 0
  const currentSide = current ? shownSide(route, allOccs, current, radius, headingDeg, here0) : null
  const blockSide = blockAhead ? shownSide(route, allOccs, blockAhead, radius, headingDeg, here0) : null

  // What the turn card shows, while the phone is on the route (and no Off the route banner is up) and its fix is good enough to say how
  // far along it is. Anywhere but a stretch of transit it is the next turn, once it is within 200 m. On transit it is always something:
  // the next turn however far off, or a straight that leads to it (or to the end of the route). A turn that comes up the other way to
  // the way the phone is heading is passed over for one that agrees with it, and one already passed does not return, so on a street
  // driven twice it is the turn for the pass being driven that shows (the next turn by place only when none agrees with the heading).
  // The turns are the named ones, so the street each leads into comes with it.
  const transit = side === 'transit'
  // Holding back a jump to another part of the route (see `stepOn` in offRoute.ts), the place along the route is the new one, which is not believed
  // yet: that is a part of the route that is not where the route was left, and the turns would be for it. The hold is the map's (see `keptPlace` in
  // mapNext.ts), so a fix in the middle of it that can't be put on the route does not bring the turns from the guessed place back for a fix or two.
  const heldAt = keptPlace(mapHold, off)
  if (heldAt !== mapHold) setMapHold(heldAt)
  const holding = off.phase === 'on' && heldAt !== null
  const onTrack = off.phase === 'on' && !holding && !!progress && onTheRoute(progress.gap, progress.accuracy, progress.lost)
  const guidance = guidanceToShow(named, { onTrack, transit, along, routeEnd: track.cum[track.cum.length - 1] ?? 0, heading: headingDeg, after: driven - TURN_PASSED_M, reached: driven })
  // The turn the card is for and the voice speaks of, however it is shown: the turn itself, or the turn a straight leads to.
  const guided = guidance ? guidedTurn(guidance) : null
  const nextAt = guided?.turn.at ?? null
  const nextAngle = guided?.turn.angle ?? 0
  const nextAhead = guided?.ahead ?? 0
  // The street it leads into, when that is known and is not the road already being driven.
  const nextStreet = guided?.turn.street ?? null

  // What the map shows of where the app has you (see mapNext.ts). The bold line of the next part starts where it has you while you are on the route
  // with a good fix (as for the turn card) and the phone's heading agrees with the way the route runs there; and at the place you left the route while
  // that is kept (off it, being taken back, back on it somewhere else, or a jump along it held, through a fix that can't be put on the route too),
  // with the guide line back to it and the part skipped not faded, so it is never drawn on from a place the app has only guessed. The turn the card
  // shows is drawn big, but not while the place left is kept (nor does the card show one then).
  const nextFrom = nextAnchor(off, progress ? { along, onTrack, agrees: headingAgrees(track, along, headingDeg, fix?.speed ?? null) } : null, heldAt)
  const mapDriven = mapDrivenM(driven, heldAt)
  const mapGuide = heldAt && progress ? { from: progress.at, along: heldAt.along } : null
  const mapTurn = !heldAt && guidance?.kind === 'turn' ? guidance.turn : null

  // With the voice on, each turn is said twice: a warning when it comes into view, and the last word as it is reached. On a stretch of
  // transit it is also said at about a kilometre and at 500 m. Only the cue for where the turn is now is said, so a turn first met part
  // way in (as transit begins, or after a skip) is not told of with every cue it missed. With the voice off nothing is said, and
  // nothing is kept as said, so switching it on mid-way (see `changeVoice`) starts from where the turn is.
  const nextAtRef = useRef<number | null>(null)
  useLayoutEffect(() => {
    nextAtRef.current = nextAt
  })
  useEffect(() => {
    if (!voice || nextAt === null) return
    const spoken = cueToSay({ angle: nextAngle, street: nextStreet }, nextAhead, saidTurn.current.get(turnKey(nextAt)) ?? null, transit)
    if (!spoken) return
    // Dropped if the turn has been made, or another has come up, by the time the words would start. Then they were not heard, so the
    // cue is no longer kept as said, and the card coming back to the turn says the cue for where it is then (see `markTurnSaid`).
    say(spoken.text, { stale: markTurnSaid(saidTurn.current, turnKey(nextAt), spoken.cue, () => nextAtRef.current !== nextAt) })
  }, [voice, nextAt, nextAngle, nextAhead, nextStreet, transit])
  // Leaving the round ends anything still being said, and the signal that keeps the audio link open.
  useEffect(
    () => () => {
      stopSpeaking()
      sound.stopKeepAlive()
    },
    [],
  )
  // Test Voice's words still to come go when the start screen does: the round starts, the voice goes off, or the Round tab is left.
  useEffect(
    () => () => {
      stopVoiceTest.current?.()
      stopVoiceTest.current = null
    },
    [started, voice],
  )
  // A call or Siri stops the audio, and with it the signal that keeps the car's audio open. Nothing else would bring it back until the next word was due.
  useEffect(() => {
    if (started && voice && keepAudio && fix) sound.nudge()
  }, [fix, started, voice, keepAudio])

  const changePhotoNoThrow = (on: boolean) => {
    setPhotoNoThrow(on)
    savePhotoNoThrow(on)
  }

  const changeVoice = (on: boolean) => {
    setVoice(on)
    saveVoiceTurns(on)
    if (!on) {
      stopSpeaking()
      sound.stopKeepAlive()
      return
    }
    // Said as the button is tapped, which is also what lets the phone speak later, when a turn comes up. When a
    // turn is due to be said just now, that is what is said, and it is not said again.
    sound.unlock()
    if (keepAudio) sound.startKeepAlive()
    unlockSpeech()
    // The side thrown is said again at the next fix, as it was not said while the voice was off.
    sideCueRef.current.reset()
    // An alert showing as the voice goes on is the first thing said, as it is what the driver needs to hear, whether or not it was said
    // before: a no-throw house only if the side thrown where the driver is takes it in, and otherwise it is held until it does.
    const showing = queue.filter((o) => !isGoneBy(o, driven, along, here0, radius))
    const plan = planVoice({
      route,
      allOccs,
      occs,
      handled,
      radius,
      queue: showing,
      fresh: showing,
      announced: new Set(),
      held: new Set(),
      driver: { idx: snapIdx, along, driven, pos: here0, heading: headingDeg },
    })
    heldRef.current = new Set(plan.held)
    if (plan.text) {
      for (const key of plan.announce) {
        announced.current.add(key)
        alertWords.current.set(key, plan.text)
      }
      const named = keepPlaced(occs, showing)
      say(plan.text, { urgent: true, whole: true, warning: plan.noThrow, stale: alertWordsStale(plan.announce, named, () => progressRef.current, radius), retryStale: plan.noThrow ? alertWordsLevel(plan.announce, named, () => progressRef.current, radius) : undefined })
      return
    }
    // On a stretch of transit that includes the turn a long way off, at the cue for where it is.
    const spoken = guided ? cueToSay({ angle: guided.turn.angle, street: nextStreet }, guided.ahead, saidTurn.current.get(turnKey(guided.turn.at)) ?? null, transit) : null
    if (guided && spoken) {
      saidTurn.current.set(turnKey(guided.turn.at), spoken.cue)
      say(spoken.text)
    } else {
      say('Voice on')
    }
  }

  const changeHeadingUp = (on: boolean) => {
    setHeadingUp(on)
    saveHeadingUp(on)
    // Turning the map to the way you are heading is for following you, so it brings the overview back to following. Either way, the map goes back to the driver.
    setFreeLook(false)
    if (on) setOverview(false)
  }

  const changeKeepAudio = (on: boolean) => {
    setKeepAudio(on)
    saveKeepAudioAwake(on)
    if (on && voice) sound.startKeepAlive()
    else sound.stopKeepAlive()
  }

  /** Test Voice: unlocks sound from the tap, starts the signal if it is on, and says the side words as the road would. */
  const tryVoice = () => {
    stopVoiceTest.current?.()
    sound.unlock()
    if (keepAudio) sound.startKeepAlive()
    unlockSpeech()
    stopVoiceTest.current = testVoice((word) => say(word, { queue: true }))
  }

  const changeAlertDistance = (distance: AlertDistance) => {
    setAlertDistance(distance)
    saveAlertDistance(distance)
  }

  /** On the road: pick another distance without going back to the start screen. */
  const pickDistance = async () => {
    const picked = await choose({
      title: 'Alert Distance',
      message: 'How close to a stop its alert comes up. It goes again once you are further away than this.',
      choices: ALERT_DISTANCES.map((d) => ({ value: String(d), label: `${d} m`, detail: d === alertDistance ? 'Current setting' : undefined })),
    })
    const metres = Number(picked)
    if (picked && isAlertDistance(metres)) changeAlertDistance(metres)
  }

  /**
   * Start, or skip, to `metres` along the route: the stops before it count as done and those after it as not done, and the driver
   * is taken to be there. At 0 it is a fresh start, which forgets everything, bundles dropped and missed included. Skipping while driving
   * keeps the heading the phone has. `keepBundles` is for carrying on from where the driver came back onto the route: the bundles stay as
   * they are (see `restartedRound`).
   */
  const restartAt = (metres: number, skip: boolean, keepBundles = false) => {
    // A turn round not sure yet is taken as it stands (see `endTurnHold`): what it held or put by that the driver has gone by is done, a bundle
    // among it missed and an apartment block among it passed, with its other passes (see blockPasses.ts), before the spot decides the stops (and
    // keeps those before it so).
    const ended = doneNow([], endTurnHold(turnHold.current, progressRef.current?.along ?? 0, queueRef.current, radius), handledRef.current, true, radius)
    if (ended.done.length) {
      const passed = passedBlocks(ended.done, seen.current)
      saveRound([...handledRef.current, ...ended.done.map((o) => o.key), ...blockOthers(allOccs, passed)], savedFurthest.current, ended.missed, passed)
    }
    // Carrying on from where the driver came back onto the route, or skipping, an apartment block they drove past with its alert up while the round
    // waited for them is passed, if it is before the spot (see `waitPassed` and `keptBefore`), so its other passes are done too. Carrying on, so is
    // one whose alert is still waiting to go, that the car is already past (see `blocksUpBehind`); one less far past it than that, or still ahead, the
    // carry-on counts as still to come, so its alert stays up (`stayUp`), and it is passed as the car drives on. A start counts none.
    const slack = slackFor(radius)
    const upNow = queueRef.current.filter((o) => seen.current.has(o.key))
    const passedWaiting = skip ? [...new Set([...keptBefore(occs, waitPassedRef.current, metres, slack), ...(keepBundles ? blocksUpBehind(upNow, metres, slack, radius) : [])])] : []
    const stayUp = keepBundles ? upNow.filter((o) => o.stop.type === 'block' && !byPosition(o, radius) && o.at >= metres - slack) : []
    const stayAnnounced = stayUp.filter((o) => announced.current.has(o.key))
    const stayHeld = stayUp.filter((o) => heldRef.current.has(o.key))
    const cameUp = leftUpRef.current
    waitPassedRef.current = NONE_PASSED
    setWaitPassed(NONE_PASSED)
    leftUpRef.current = NONE_PASSED
    setLeftUp(NONE_PASSED)
    turnHold.current = null
    setTurnHeld(NOTHING_HELD)
    seen.current.clear()
    toldBehind.current.clear()
    // A carry-on is the same drive going on, so what has been told stands; a skip goes somewhere to drive it, and a section is told as it is come to.
    sectionWatch.current = keepBundles ? carriedOn(sectionWatch.current) : startedAt(metres)
    sectionTold.current++
    setSectionNote(null)
    if (!skip) {
      mayTellBehind.current.clear()
      listNext.current = undefined
    }
    // A skip back to a spot behind the car has no stretch to catch up: what is after the spot comes up again, as the question that came before it said.
    const skippedBack = skip && progressRef.current !== null && metres < progressRef.current.along
    const start = startProgress(track, metres)
    progressRef.current = start
    setProgress(start)
    if (!skip) {
      trail.current = []
      setHeadingDeg(null)
    }
    savedFurthest.current = metres
    startMRef.current = metres
    restartRef.current = metres > 0 && !skippedBack ? metres : null
    lastJudged.current = null
    resumeRef.current = false
    // A round started or skipped to a spot has not reached the route yet, and has not left it.
    offRef.current = startOffRoute
    setOff(startOffRoute)
    reachedRef.current = false
    watchRef.current = restartWatch(watchRef.current)
    visitRef.current = noVisit
    reachAlong.current = metres
    reachRun.current = null
    lastStepAt.current = null
    capRef.current = null
    guidedRef.current = false
    saidTurn.current.clear()
    announced.current.clear()
    heldRef.current.clear()
    // The side where the round starts is said once the phone is there.
    sideCueRef.current.reset()
    const lost = new Set(stopSpeaking())
    for (const o of stayUp) seen.current.add(o.key)
    // An alert kept up keeps its words: words waiting for the side to be thrown still wait for it, and words just cut off by the tap, or dropped
    // before their turn, are said once more. It is not come up again, so there is no second beep.
    for (const o of stayAnnounced) {
      const words = alertWords.current.get(o.key)
      if (words !== undefined && lost.has(words)) heldRef.current.add(o.key)
      else announced.current.add(o.key)
    }
    for (const o of stayHeld) heldRef.current.add(o.key)
    setQueue(stayUp)
    // Skipping keeps the bundles dropped or missed before the spot (and forgets those after it, which come up again); carrying on keeps them all; a fresh start forgets all.
    const anew = freshStart(skip, finishedRef.current || overButBundlesRef.current)
    const had = new Set(anew ? [] : (roundRef.current.passedBlocks ?? []))
    const passing = passedWaiting.filter((key) => !had.has(key))
    // A pass kept on the leg of a court still ahead (see `keepAlertsAhead`) is kept so from the spot: a skip back before the court puts it
    // back on the way in, which the car passes again, and a fresh start (at 0) gives the passes as `alertable` has them. An apartment block on
    // no side thrown whose one alerting pass the spot writes off unseen alerts where the route passes it next (see `keepUnthrownAhead`): not one whose
    // alert was up as the car left the route (see `leftUp`), nor one already done, which the spot does not write off.
    const based = keepUnthrownAhead(
      route,
      allOccs,
      keepAlertsAhead(route, allOccs, occs, fresh, metres, radius).occs,
      metres,
      radius,
      new Set([...had, ...passing, ...(anew ? [] : [...cameUp, ...handledRef.current])]),
    )
    setLegs({ fresh, occs: based })
    // What that makes of the passes at the head of a court is kept with the round, in place of what it had (a fresh start has none).
    const kept = passing.length ? { ...roundRef.current, passedBlocks: [...(roundRef.current.passedBlocks ?? []), ...passing] } : roundRef.current
    const next = withCourtLegs(restartedRound(kept, based, metres, slack, anew, keepBundles), courtLegsOf(fresh, based))
    // A drop that is kept can still be taken back whole, with every pass it settled, until the driver leaves the Round tab.
    beforeDrop.current = keptBeforeDrop(beforeDrop.current, next)
    commitRound(next)
  }

  /** Forget this run's progress, so every special stop counts as not done again. */
  const resetRun = () => restartAt(0, false)

  const reset = async () => {
    const ok = await confirm({
      title: 'Reset Round?',
      message: 'Every special stop will count as not done, so you can start the round again.',
      confirmLabel: 'Reset',
      destructive: true,
    })
    if (ok) resetRun()
  }

  /** The round is under way: sound is unlocked (it takes a tap), and the voice and the signal that keeps the car's audio open start. */
  const go = () => {
    sound.unlock()
    if (voice) {
      if (keepAudio) sound.startKeepAlive()
      unlockSpeech()
    }
    setStarted(true)
  }

  /** `fresh` starts a new run; otherwise an unfinished run carries on where it stopped. */
  const begin = (fresh: boolean) => {
    if (fresh) {
      resetRun()
    } else {
      // Carried on, so the driver is taken to be where the last stop done was (or where the round was started from), which tells the passes of a street driven twice apart.
      const carryOn = continueFrom(round, allOccs, handled)
      reachAlong.current = carryOn
      sectionWatch.current = RESUMED_WATCH
      sectionTold.current++
      watchRef.current = restartWatch(watchRef.current)
      const start = startProgress(track, carryOn)
      progressRef.current = start
      setProgress(start)
      trail.current = []
      announced.current.clear()
      heldRef.current.clear()
      sideCueRef.current.reset()
      // The passes at the head of a court are as a change of side left them, from what is kept with the round (see `resumedLegs`). The
      // first fix on the route then puts a house at the head of a court the driver is between the two legs of on the leg ahead (see `legsOnResume`).
      resumeRef.current = true
    }
    go()
  }

  /** Start a round part way along the route, from a spot or a section picked on the map. */
  const beginAt = (metres: number) => {
    restartAt(metres, false)
    setPicker(null)
    go()
  }

  /**
   * The round, the stops done and the passes alerted for, as a skip or a carry-on to `metres` along the route that counts the apartment blocks
   * `passed` as driven past finds them (see `restartAt`), for what the words before it say it does. `anew` for a start that begins a new round
   * (see `freshStart`): no apartment block is taken as passed or done then, so one on no side thrown whose one alerting pass is before the spot
   * alerts where the route passes it next, as the start has it.
   */
  const restartedAt = (metres: number, passed: string[], anew = false) => {
    const asPassed = passed.length
      ? { round: { ...round, passedBlocks: [...(round.passedBlocks ?? []), ...passed] }, handled: new Set([...handled, ...passed, ...blockOthers(allOccs, passed)]) }
      : { round, handled }
    const kept = anew ? new Set(passed) : new Set([...(asPassed.round.passedBlocks ?? []), ...leftUp, ...handled])
    return { ...asPassed, occs: keepUnthrownAhead(route, allOccs, occs, metres, radius, kept) }
  }

  /**
   * How many stops skipping, or carrying on, to `metres` along the route counts as done and how many it brings up again, as `restartAt` does it, for the
   * Skip dialog and the picker's sheet before it (see `skipEffect`).
   */
  const skipCounts = (metres: number, keepBundles = false) => {
    const slack = slackFor(radius)
    const at = restartedAt(metres, [...new Set([...keptBefore(occs, waitPassed, metres, slack), ...(keepBundles ? blocksUpBehind(queue, metres, slack, radius) : [])])])
    return restartEffect(at.round, at.occs, at.handled, metres, slack, false, keepBundles)
  }

  /** The same for a start part way, from Choose Where to Start, which begins a new round on one that is over (see `freshStart`), as `beginAt` does it. */
  const startCounts = (metres: number) => {
    const anew = freshStart(false, finished || overButBundles)
    const at = restartedAt(metres, [], anew)
    return restartEffect(at.round, at.occs, at.handled, metres, slackFor(radius), anew)
  }

  /**
   * What skipping, or carrying on, to `metres` along the route does to the stops: those before it not yet done count as done, and done ones after it come
   * up again, but for the apartment blocks it counts as driven past (see `restartAt`). With `keepBundles`, as carrying on does, no bundle is among them.
   */
  const skipEffect = (metres: number, keepBundles = false): string => {
    const { newly, back } = skipCounts(metres, keepBundles)
    return [newly > 0 ? `${plural(newly, 'stop', 'stops')} before it will count as done.` : '', back > 0 ? `${plural(back, 'stop', 'stops')} after it will come up again.` : ''].filter(Boolean).join(' ')
  }

  /**
   * What carrying on from `to`, where the driver came back onto the route, does, for the banner: further on than `from` (where the route was left), the
   * thrown street between, by side, and the stops it counts as done; earlier on, what it does to the stops. Every bundle is kept as it is, as carrying
   * on keeps them (see `restartedRound`), so none is counted; but further on, a bundle drop not done with a pass in the part in between and none ahead
   * is named, as it stays to do behind the car (see `carryOnWords`). An apartment block driven past with its alert up while the banner waited is passed,
   * with its other passes, as carrying on counts it (see `waitPassed`, and `blocksUpBehind` for one whose alert is still waiting to go), so it is not
   * counted as a stop skipped either.
   */
  const carryOnEffect = (from: number, to: number): string => {
    const slack = slackFor(radius)
    const at = restartedAt(to, [...new Set([...keptBefore(occs, waitPassed, to, slack), ...blocksUpBehind(queue, to, slack, radius)])])
    const { newly, back } = restartEffect(at.round, at.occs, at.handled, to, slack, false, true)
    if (to < from) return carryOnWords(null, newly, back)
    const toDo = occs.filter((o) => o.stop.type === 'bundle' && !handled.has(o.key))
    const ahead = new Set(toDo.filter((o) => o.at > to).map((o) => o.stop.id))
    const behind = new Map(toDo.filter((o) => o.at >= from - slack && o.at <= to && !ahead.has(o.stop.id)).map((o) => [o.stop.id, o.stop]))
    const names = [...behind.values()].map((s) => (s.label?.trim() || s.address?.trim() ? bundleNameOf(s) : null))
    return carryOnWords(thrownBetween(route, track.cum, from, to), newly, back, names)
  }

  /** Skip to a spot while driving, once what it does to the stops done has been seen. */
  const skipTo = async (metres: number, name: string) => {
    const ok = await confirm({ title: `Skip to ${name}?`, message: skipEffect(metres) || 'The round carries on from there.', confirmLabel: 'Skip' })
    if (!ok) return
    restartAt(metres, true)
    setPicker(null)
  }

  /** Back on the route somewhere else, and the driver says to carry on from here: as if that place had been skipped to, but for the bundles, as they may be going back for one. */
  const carryOnHereNow = () => {
    const p = progressRef.current
    if (!p) return
    restartAt(p.along, true, true)
  }

  /** Back on the route somewhere else, and the driver says to be taken back to where it was left: the guide carries on to there. */
  const takeBackNow = () => {
    const state = takeMeBack(offRef.current)
    offRef.current = state
    setOff(state)
    guidedRef.current = true
    capRef.current = state.left ? state.left.furthest : null
    // The furthest reached jumped on with the rejoin: it goes back, or the turns on the way back would not show.
    if (state.left) lowerFurthest(state.left.furthest)
  }

  /** Takes back a drop (Undo, in the bar or the list): the bundle is as it was before, and alerts again if the driver is still at it. */
  const takeBackDrop = (key: string) => {
    const before = beforeDrop.current.get(key)
    beforeDrop.current.delete(key)
    commitRound(restoreBundle(roundRef.current, key, before ?? false))
    // The other passes of the stop that the drop had settled come back too, and may alert again.
    for (const k of before?.keys() ?? [key]) {
      seen.current.delete(k)
      announced.current.delete(k)
      heldRef.current.delete(k)
    }
  }

  /** A bundle is dropped: the pass, and any other pass of the same stop (a street driven twice is one delivery), are done and need no alert. */
  const dropBundle = (key: string) => {
    const others = otherPasses(occs, key)
    beforeDrop.current.set(key, passStates(roundRef.current, [key, ...others]))
    commitRound(markDropped(roundRef.current, key, others))
    const settled = new Set([key, ...others])
    setQueue((q) => q.filter((x) => !settled.has(x.key)))
  }

  /**
   * The driver tapped Dropped on a bundle's alert: it is done and dropped, so the alert goes, a quiet tone says the tap was taken, and the
   * bar says so with a way to undo it. With the voice on, the bundle after it is named once the tone is over.
   */
  const dropFromAlert = (o: Occurrence) => {
    // A second tap straight after the first lands on the alert of the next bundle at the same spot, which is not delivered yet.
    const now = Date.now()
    if (!dropAllowed(lastDropAt.current, now)) return
    lastDropAt.current = now
    const key = o.key
    dropBundle(key)
    const seconds = sound.dropped()
    setToast({ message: 'Dropped', undo: () => takeBackDrop(key) })
    if (!voiceRef.current) return
    // The next is the next in the driver's own order, wherever it is, with how far it is in a straight line.
    const next = nextInOrder(bundleRows(occs, roundRef.current, bundleOrder, phoneAt))
    if (next) say(nextBundleSpeech(next), { afterMs: seconds * 1000 })
  }

  /** "Mark dropped" in the list, for a bundle that was missed or is still to come. The list has its Undo. */
  const markFromList = (key: string) => {
    if (roundRef.current.dropped?.includes(key)) return
    // An alert that was up for it has no more to ask.
    dropBundle(key)
    sound.dropped()
  }

  /**
   * A new order from the Bundles list. One that changes the bundle next is the driver's own decision about both, so nothing from before stands for either. The one taken off the top is
   * forgotten as told of: driven past after that, it is not told of unless the list comes back to it by itself, and then it is, even if it was before. The one put on top does not count as
   * come to by itself: already behind the car it is not told of, and with a pass ahead it goes back in with the next fix (see `mayTellBehind`). It answers only for what the car goes by
   * from here on (see `nextHoldsUp`), so the driver is not told straight back of what they have just decided. Before the route is reached nothing is known of where the car is, so the
   * bundle next then counts as come to, whichever it is.
   */
  const changeOrder = (order: string[]) => {
    const was = nextBundleId(occs, roundRef.current, bundleOrder)
    const now = nextBundleId(occs, roundRef.current, order)
    if (was !== now) {
      if (was !== null) toldBehind.current.delete(was)
      if (now !== null) {
        toldBehind.current.delete(now)
        mayTellBehind.current.delete(now)
      }
      listNext.current = reachedRef.current ? now : undefined
      goneBefore.current = behindLast.current
    }
    onBundleOrder(order)
  }

  // A section's banner has its time on the screen: the list, the menu, the picker and a question cover the map, so it waits for them to close, for a while.
  const sectionCovered = bundlesOpen || menuOpen || picker !== null || dialog !== null
  useEffect(() => {
    if (!sectionNote) return
    const id = setTimeout(() => setSectionNote(null), sectionCovered ? SECTION_HOLD_MS : SECTION_NOTE_MS)
    return () => clearTimeout(id)
  }, [sectionNote, sectionCovered])

  /** Message for a while, or until it is taken back. */
  useEffect(() => {
    if (!toast) return
    const id = setTimeout(() => setToast(null), toast.undo ? UNDO_MS : NOTE_MS)
    return () => clearTimeout(id)
  }, [toast])

  // How much of the map the bar along the bottom covers, kept up to date as it grows (a long notice) or the phone is turned, so the
  // driver's dot in the turned map and the fit of the whole route stay clear of it. The first reading comes before the screen is painted.
  useLayoutEffect(() => {
    if (!screenEl || !barEl) return
    const measure = () => {
      const px = barCover(screenEl.getBoundingClientRect().bottom, barEl.getBoundingClientRect().top)
      if (px !== null) setCoverPx(px)
    }
    const watcher = new ResizeObserver(measure)
    watcher.observe(barEl)
    watcher.observe(screenEl)
    return () => watcher.disconnect()
  }, [screenEl, barEl])

  // Free look ends fifteen seconds after the driver last touched the map: every move of theirs starts the wait again, and leaving free
  // look (re-centring, the whole route, the compass) or leaving the screen puts the wait away.
  useEffect(() => {
    if (!freeLook) return
    const id = setTimeout(() => setFreeLook(false), FREE_LOOK_MS)
    return () => clearTimeout(id)
  }, [freeLook, lastMove])

  /** The driver moved the map themselves: a drag of the north-up map pauses following, and a zoom never does (see `afterUserMove`). */
  const userMoved = (kind: 'drag' | 'zoom') => {
    const change = afterUserMove(kind, { overview, headingUp, freeLook })
    if (change.freeLook !== freeLook) setFreeLook(change.freeLook)
    if (change.restart) setLastMove((n) => n + 1)
  }

  /**
   * A step in or out about the middle of the map, which is the driver's dot while they are followed. The buttons are not on the map, so
   * it doesn't tell of a press as it does of a pinch: a press is the driver's hand on the map all the same, and while they are looking
   * around it starts the wait before following again afresh.
   */
  const zoomBy = (by: 1 | -1) => {
    setView((v) => ({ key: (v?.key ?? 0) + 1, zoomBy: by }))
    userMoved('zoom')
  }

  /** The whole route in view: north up, and no longer looking around. */
  const showWholeRoute = () => {
    setOverview(true)
    setFreeLook(false)
  }

  /** Back to following the driver at the zoom they have (from the whole route it is street level). */
  const followMe = () => {
    setOverview(false)
    setFreeLook(false)
  }

  /** The throw side of the part of the route being driven, when it was put in wrongly: only that part changes, not the whole stretch. */
  const changeSide = async () => {
    if (!progress || !onTheRoute(progress.gap, progress.accuracy, progress.lost)) {
      return setToast({ message: "Can't tell where you are on the route yet, so the side can't be changed here." })
    }
    const { stretch, extents } = sideExtents(route, turns, resolved.list, along)
    if (!stretch || extents.length === 0) return setToast({ message: 'There is no part of the route here to change.' })
    const side = await choose<Side>({
      title: 'Change the Throw Side',
      message: `This stretch is set to ${SIDE_LABEL[stretch.side]}. Change it to:`,
      choices: SIDES.filter((s) => s !== stretch.side).map((s) => ({ value: s, label: SIDE_LABEL[s] })),
    })
    if (!side) return
    const key = await choose<ExtentKey>({
      title: 'How Much of It?',
      message: 'Only the part you pick changes, not the rest of the stretch.',
      choices: extents.map((e) => ({ value: e.key, label: e.label, detail: e.detail })),
    })
    const extent = extents.find((e) => e.key === key)
    if (!extent) return
    // The sheets took a while and the car has moved on: a part that is from here on starts where the car is now, not where the side was tapped.
    const here = progressRef.current?.along ?? extent.fromM
    const fromM = extent.key === 'toTurn' || extent.key === 'toStretchEnd' ? Math.max(extent.fromM, here) : extent.fromM
    const next = paintMetres(route, fromM, extent.toM, side)
    if (!next) return setToast({ message: 'There is not enough of that part left ahead of you to change.' })
    onAdjustRoute(next)
    const said = `${extent.label}: now ${SIDE_LABEL[side]}.`
    // Undo puts the route back as it was.
    const undo = () => onAdjustRoute(route)
    setToast({ message: said, undo })
    // Counting the houses that go quiet or start to alert takes a moment on a long round, so it follows the message rather than holding it up.
    setTimeout(() => {
      const note = sideChangeNote(route, next, reachM)
      // Houses that start to alert behind the car are counted done at once, so the driver is told they won't alert.
      const full = note && /alert/.test(note) ? `${note} (any already behind you count as done)` : note
      if (full) setToast((t) => (t && t.undo === undo ? { ...t, message: `${said} ${full}` } : t))
    }, 0)
  }

  if (route.points.length < 2) {
    return (
      <div className="screen plain">
        <div className="hero">
          <div className="hero-icon muted">
            <Icon name="map" size={42} strokeWidth={1.7} />
          </div>
          <h1>No Route Yet</h1>
          <RouteChip name={routeName} onClick={onGoRoutes} />
          <p>Draw this route on the map in Setup. You don't need to drive it first.</p>
          <button className="btn primary" onClick={onGoSetup}>
            Go to Setup
          </button>
        </div>
      </div>
    )
  }

  if (!started && previewing) {
    return (
      <div className="screen">
        <Preview
          route={route}
          sections={sections}
          streets={streets}
          reachM={reachM}
          from={preview?.along ?? 0}
          speed={preview?.speed ?? FIRST_SPEED}
          onAdjustRoute={onAdjustRoute}
          onEditStretch={(index, along, speed) => onEditStretch?.(index, along, speed)}
          onClose={() => {
            setPreviewing(false)
            onPreviewClosed?.()
          }}
        />
      </div>
    )
  }

  if (!started && picker === 'start') {
    return (
      <div className="screen">
        {/* A start on a round over, or over but for its bundles, is a new round (see `freshStart`), so the picker works out what the spot does from none, or what it said would not be what happens. */}
        <StartPicker route={route} sections={sections} occs={occs} handled={handled} effect={startCounts} slack={slackFor(radius)} position={fix} mode="start" onPick={(m) => beginAt(m)} onClose={() => setPicker(null)} />
        {dialog}
      </div>
    )
  }

  /** Bundle drop order: the list with its Reorder, of the round kept while it has bundles to move and is not over but for them, and otherwise of the next round. */
  const openBundleOrder = () => {
    setOrderForNext(overButBundles || bundlesLeft(rows) < 2)
    setBundlesOpen(true)
  }

  if (!started) {
    const startButtons = (
      <>
        {partial ? (
          <>
            <button className="btn primary block" onClick={() => begin(false)}>
              Continue Round
            </button>
            <button className="btn plain" onClick={() => begin(true)}>
              Start Over
            </button>
          </>
        ) : (
          <>
            <button className="btn primary block" onClick={() => begin(true)}>
              {finished || overButBundles ? 'Start New Round' : 'Start Round'}
            </button>
            {overButBundles && (
              <button className="btn plain" onClick={() => begin(false)}>
                Continue Round
              </button>
            )}
          </>
        )}
        <button className="btn secondary block" onClick={() => setPicker('start')}>
          <Icon name="flag" size={18} />
          Choose Where to Start
        </button>
        <button className="btn secondary block" onClick={() => setPreviewing(true)}>
          <Icon name="play" size={18} fill />
          Preview the Drive
        </button>
        <p className="fine">
          {preview
            ? `Plays the route on the map with the side thrown along each part, carrying on from ${formatDistance(preview.along)}, where you left it.`
            : 'Plays the route on the map from the start, faster than driving it, with the side thrown along each part, to check them with someone before the round.'}
        </p>
      </>
    )
    return (
      <>
        <div className="screen plain">
          <div className="hero">
            <div className="hero-icon">
              <Icon name="navigation" size={42} strokeWidth={1.7} fill />
            </div>
            <h1>Ready to Deliver</h1>
            <RouteChip name={routeName} onClick={onGoRoutes} />
            <p>
              {formatDistance(routeLength(route.points))} · {plural(total, 'special stop', 'special stops')}
              {partial && ` · ${done} of ${total} done`}
              {partial && carryOn > 0 && ` · carries on from ${formatDistance(carryOn)}`}
            </p>
            {/* A round to carry on has these first: nothing alerts until one is tapped, and what to load is for the start of a round. */}
            {partial && startButtons}
            {finished && <p className="fine">Your last round is finished, so this will start a new one.</p>}
            {overButBundles && <p className="fine">Your last round reached the end with {plural(bundlesLeft(rows), 'bundle drop', 'bundle drops')} still to do, so this will start a new one.</p>}
            <p className="fine">
              You'll only be alerted for bundle drops, no‑throw houses, special requests and apartment blocks. Keep the phone unlocked and mounted, because GPS pauses when the screen is off.
            </p>
            <LoadCard load={load} onLoad={onLoad} />
            {rows.length >= 2 && (
              <button className="btn secondary block" onClick={openBundleOrder}>
                <Icon name="list" size={18} />
                Bundle drop order
              </button>
            )}
            <div className="alert-setting">
              <div className="brush-label">Alert distance</div>
              <Segmented
                label="How close to a stop its alert comes up, in metres"
                value={String(alertDistance)}
                options={ALERT_DISTANCES.map((d) => ({ value: String(d), label: String(d) }))}
                onChange={(v) => changeAlertDistance(Number(v) as AlertDistance)}
              />
              <p className="fine">
                In metres. An alert comes up when you are within {alertDistance} m of a stop, and goes by itself once you are further away than that.
              </p>
            </div>
            {noThrowPhotos > 0 && (
              <div className="alert-setting">
                <div className="brush-label">Photos of no-throw houses</div>
                <Segmented
                  label="Whether photos of no-throw houses show with their alerts"
                  value={photoNoThrow ? 'on' : 'off'}
                  options={[
                    { value: 'off', label: 'Off' },
                    { value: 'on', label: 'On' },
                  ]}
                  onChange={(v) => changePhotoNoThrow(v === 'on')}
                />
                <p className="fine">
                  {plural(noThrowPhotos, 'no-throw house has', 'no-throw houses have')} a photo. Photos of special requests, bundle drops and apartment blocks always show with their alerts. Tap one to put it away.
                </p>
              </div>
            )}
            {speechAvailable() && (
              <div className="alert-setting">
                <div className="brush-label">Voice</div>
                <Segmented
                  label="Whether turns, house numbers, and leaving or rejoining the route are said out loud"
                  value={voice ? 'on' : 'off'}
                  options={[
                    { value: 'off', label: 'Off' },
                    { value: 'on', label: 'On' },
                  ]}
                  onChange={(v) => changeVoice(v === 'on')}
                />
                <p className="fine">Turns always show as an arrow on the map. With the voice on it says them out loud too, and the numbers of the houses to look for, and when you leave the route or are back on it.</p>
                {voice && (
                  <>
                    <button className="btn secondary block" data-on={keepAudio || undefined} aria-pressed={keepAudio} onClick={() => changeKeepAudio(!keepAudio)}>
                      <Icon name={keepAudio ? 'check' : 'volume-x'} size={18} />
                      Keep car audio awake
                    </button>
                    <p className="fine">Plays a sound too quiet to hear, so a car or speaker doesn't cut off the start of the voice.</p>
                    <button className="btn secondary block" onClick={tryVoice}>
                      <Icon name="volume-2" size={18} />
                      Test Voice
                    </button>
                    <p className="fine">Says the throw side words one at a time with a silence between them, as they come on the road. Try it over the car's speakers before you set off.</p>
                  </>
                )}
              </div>
            )}
            {missingStreets > 0 && (
              <p className="fine">
                {plural(missingStreets, 'turn has', 'turns have')} no street name yet. Look them up in Setup, under Route, and the turns will say where they lead.
              </p>
            )}
            {!partial && startButtons}
          </div>
          {dialog}
        </div>
        {/* Beside the scrolling screen, not in it: the sheet's scrim fills what it is in, which scrolled would take it off the screen. */}
        {bundlesOpen && (
          <div className="screen">
            <BundlesSheet
              rows={orderForNext ? nextRoundRows(occs, bundleOrder, phoneAt) : rows}
              heading={orderForNext ? 'Bundles, next round' : undefined}
              order={bundleOrder}
              onOrder={changeOrder}
              onClose={() => setBundlesOpen(false)}
              onMark={markFromList}
              onUndo={takeBackDrop}
            />
          </div>
        )}
      </>
    )
  }

  return (
    <div className="screen" ref={setScreenEl}>
      <MapView
        route={route}
        position={fix}
        handled={handled}
        reachM={reachM}
        drivenM={mapDriven}
        active={activeStops}
        follow={!overview}
        paused={freeLook}
        fitPosition
        bottomPx={coverPx}
        headingUp={headingUp}
        heading={mapHeading}
        guide={mapGuide}
        next={nextFrom}
        turn={mapTurn}
        view={view}
        onUserMove={userMoved}
        outsideCredit
      />

      {/* The way the phone is heading, while it can say. It stays when the turn card does not (off the route, say). */}
      {headingDeg !== null && <HeadingBadge heading={headingDeg} turned={headingUp && !overview && mapHeading !== null} />}

      <div className="map-top">
        {/* The side and the next turn stay at the top where they are, and an alert drops in under them, so nothing jumps about. */}
        <div className="hud-row">
          {/* Tapping the side changes it for the part of the route being driven, if it was put in wrongly. */}
          <button
            className="side-pill"
            style={{ background: SIDE_PILL[side] }}
            aria-label={`Throw side: ${SIDE_LABEL[side]}. Tap to change it for the part you are driving.`}
            onClick={() => void changeSide()}
          >
            {side === 'transit' && <Icon name="slash" size={20} strokeWidth={2.5} />}
            {(side === 'left' || side === 'both') && <Icon name="arrow-left" size={20} strokeWidth={2.5} />}
            {SIDE_SHORT[side]}
            {(side === 'right' || side === 'both') && <Icon name="arrow-right" size={20} strokeWidth={2.5} />}
          </button>
          {/* A turn in sight is a card of its own; a straight on a stretch of transit stays one card, counting down. */}
          {guidance && <TurnCard key={guidance.kind === 'turn' ? guidance.turn.at : 'straight'} {...guidance} street={nextStreet} />}
        </div>
        {off.phase !== 'on' && progress && (
          <OffRouteBanner
            phase={off.phase}
            metres={guideInfo?.metres}
            where={guideInfo?.where ?? null}
            moved={off.left ? progress.along - off.left.along : 0}
            leftAt={off.left?.along}
            nowAt={progress.along}
            effect={off.phase !== 'rejoined' ? undefined : off.left ? carryOnEffect(off.left.along, progress.along) : skipEffect(progress.along, true)}
            shaky={off.phase === 'rejoined' && off.rejoin?.shaky === true}
            onCarryOn={carryOnHereNow}
            onTakeBack={takeBackNow}
          />
        )}
        {current && (
          <AlertBanner
            // A row of no-throw houses keeps the one banner as each is passed, instead of it dropping in again at every house.
            key={current.stop.type === 'nothrow' ? 'nothrow' : current.key}
            stops={row.map((o) => o.stop)}
            pass={Number(current.key.split('#')[1] ?? 1)}
            ahead={ahead}
            side={currentSide}
            waiting={waiting}
            onDropped={toDrop ? () => dropFromAlert(toDrop) : undefined}
            blockAhead={blockAhead ? { stop: blockAhead.stop, side: blockSide } : undefined}
            bundleUp={bundleUp?.stop}
          />
        )}
        {sectionNote && !sectionCovered && <SectionBanner {...sectionNote} />}
        {/* Last, under everything the driver has to read, and small, so the map stays in view. Not over a sheet or a question, which it would cover part of.
            Its key is not a stop's bare id, which is the alert's own key on the first pass: two the same here would have React draw the alert again and again. */}
        {picture && !sectionCovered && <AlertPhoto key={`photo ${picture.stop.id}`} stop={picture.stop} onPutAway={() => setPutAway((was) => new Set([...was, picture.key]))} />}
      </div>

      {/* The bottom is kept slim: the few buttons for driving and the map's credit over one bar, which also carries any notice or GPS problem, so the top stays for what the driver is looking out for. */}
      <div className="round-bottom">
        <div className="round-aside">
          <MapCredit compact />
          <RoundButtons
            recentre={freeLook || overview}
            headingUp={headingUp && !overview}
            voice={voice}
            canSpeak={speechAvailable()}
            onZoom={zoomBy}
            onFollow={followMe}
            onCompass={() => changeHeadingUp(overview ? true : !headingUp)}
            onVoice={() => changeVoice(!voice)}
          />
        </div>
        <RoundBar
          ref={setBarEl}
          remaining={remaining}
          alertDistance={alertDistance}
          located={!!fix}
          notice={toast}
          onNoticeDone={() => setToast(null)}
          problem={error}
          caution={wake ? null : WAKE_CAUTION}
          onCaution={(message) => setToast({ message })}
          nextBundle={barNext}
          onBundles={() => setBundlesOpen(true)}
          onMenu={() => setMenuOpen(true)}
        />
      </div>

      {menuOpen && (
        <RoundMenu
          alertDistance={alertDistance}
          onClose={() => setMenuOpen(false)}
          onWholeRoute={showWholeRoute}
          onSkip={() => setPicker('jump')}
          onAlertDistance={() => void pickDistance()}
          onReset={() => void reset()}
          onBundles={() => setBundlesOpen(true)}
          recording={recordDrive}
          onRecording={changeRecordDrive}
          noThrowPhotos={photoNoThrow}
          onNoThrowPhotos={noThrowPhotos > 0 ? () => changePhotoNoThrow(!photoNoThrow) : undefined}
        />
      )}

      {bundlesOpen && <BundlesSheet rows={rows} order={bundleOrder} onOrder={changeOrder} onClose={() => setBundlesOpen(false)} onMark={markFromList} onUndo={takeBackDrop} />}

      {picker === 'jump' && (
        <StartPicker route={route} sections={sections} occs={occs} handled={handled} effect={skipCounts} slack={slackFor(radius)} position={fix} mode="jump" onPick={(m, name) => void skipTo(m, name)} onClose={() => setPicker(null)} />
      )}
      {dialog}
    </div>
  )
}
