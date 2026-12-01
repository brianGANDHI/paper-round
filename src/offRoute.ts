import { plural } from './format'
import { angleBetween, bearing, distToSegment, haversine, project, screenPlace, sideAt } from './geo'
import { POOR_ACCURACY_M, type Track } from './progress'
import { spokenMetres } from './turns'
import type { Pt, Route, Side } from './types'

/**
 * Noticing a wrong turn. The tracker (see progress.ts) says where along the route the driver is, and how far the phone is
 * from it, but it does not mind: off the route it goes quiet, and the next piece of route it meets it adopts as the place the
 * driver has got to. This is the part that minds. It watches each fix for the phone being away from the route, says so once it
 * is sure, reminds while it lasts, and says when the driver is back. Coming back at the place the route was left is nothing to
 * remark on; coming back somewhere else, further on or earlier, is the driver's to choose, since carrying on from there skips
 * stops, and going back for them is a decision, not a guess. So is a jump to another part of the route that the tracker made
 * without the phone ever being far enough away to call it off (a cross street between two streets of the route), and a big one
 * that it made with the phone on the route all the time (a turn missed into a loop that comes back to the street, or one onto a
 * street already driven). A court passed by, which the route goes into and out of again, is not that: it is skipped in silence. Nor is
 * a big jump that the phone made unseen (no fix to go by, for a while), if the time since the place last followed can explain it; nor
 * one on the way to where the round was started, skipped to or carried on from, which is the driver's own way there.
 *
 * The round never carries on from the new place by itself: it waits for the driver to tap, to drive back, or to come back where they left,
 * and reminds them where that is. That goes for a rejoining that is shaky, which makes a false one the likelier (the phone was dark, or gave a
 * run of poor fixes, not long before, see `shakyAt`, or it was off the route only by a drift of the GPS that the tracker followed along the
 * route all the while, see `OffState.tracked`), and for a part skipped with nothing thrown and no stop to do. Being shaky only changes what the
 * banner says, and keeps the pass left by the ground from counting (see `watchesPass`), for as long as the same place left is kept: through being
 * taken back and asked again, and through going off the route again and coming back somewhere else (see `OffState.fromShaky`).
 *
 * It is a plain function from one state and one fix to the next state, and what should be told to the driver (if
 * anything), so that a drive can be played through it in a test.
 */

/** Further than this from the route, and further than twice the fix's accuracy, is far from it, in metres. */
export const OFF_ROUTE_M = 50
/** Nearer than this to the route is on it, in metres. */
export const ON_ROUTE_M = 40
/** A fix less accurate than this, in metres, says nothing either way. */
export const OFF_MAX_ACCURACY_M = 40
/** How many fixes in a row far from the route, and how many seconds from the first of them, before the driver is off it. */
export const OFF_FIXES = 3
export const OFF_SECONDS = 4
/** How many fixes in a row near the route, while off it, before the driver is back. */
export const BACK_FIXES = 2
/** How often to remind the driver that they are still off the route, in seconds. */
export const REMIND_SECONDS = 30
/** Back on the route within this many metres along it of where it was left is back where it was left. */
export const REJOIN_NEAR_M = 150
/** Back on the route in a new place is only told once the fixes near the route cover this much ground, in metres: more than a street crossed straight. */
export const REJOIN_RUN_M = 120
/** Fixes in a run, far from the route, are at most this many seconds apart on average, or it is not a run. */
export const RUN_GAP_SECONDS = 10
/** A reminder is only given to a phone that doesn't say how fast it is going when it has gone this far, in metres, since the last. */
export const REMIND_MOVE_M = 50
/** Further than this from the route, in metres, is straying: a jump along the route is only believed after some of that. */
export const AWAY_M = 30
/** A move along the route that this many metres exceeds the ground between the two places is a jump, not driving. */
export const LEAP_M = 150
/**
 * A jump bigger than this, in metres (as LEAP_M measures it), is a wrong turn onto another part of the route even when the phone was never away
 * from it: a turn missed into a loop that comes back to the street, or one onto a street already driven. A smaller one is a court, or a street
 * driven out and back, that the driver went by without driving, up to 150 m deep (twice that of route, and the 25 to 35 m the tracker holds
 * its junction for once the car has driven on past it): the driver is on the route all the time, and that is not to be asked about. Nor is a
 * bigger one that the phone made unseen, when the time since the place last followed explains it (see BLIND_MPS), or one on the way to where
 * the round was started, skipped to or carried on from (see `RouteFix.approaching`).
 */
export const BIG_LEAP_M = 2 * 150 + LEAP_M
/**
 * Unseen for a while (see `RouteFix.blind`), the phone may have driven the route at up to this many metres a second (72 km/h) in between: a jump
 * along the route from the place last followed that the time since then explains at this pace is the driver having followed it, not a wrong turn.
 */
export const BLIND_MPS = 20
/** The phone is unseen once no fix it could go by (OFF_MAX_ACCURACY_M or better) has come for more than this many milliseconds. */
export const BLIND_GAP_MS = 10_000
/** On the way to where the round was started, skipped to or carried on from, the phone is there once it is on the route within this many metres along it of that spot, or past it. */
export const ARRIVE_NEAR_M = 100
/**
 * Being taken back, a driver this many metres further along the route from the place left than they got has gone on instead: the round asks
 * again, as on coming back onto the route somewhere else, and waits for the driver as it did then.
 */
export const RETURN_GIVE_UP_M = 500
/**
 * A rejoining is shaky, and so may be the tracker's mistake rather than the driver's, when the phone came back from a dark spell (a fix to go by more
 * than BLIND_GAP_MS after the last) within this many seconds before it, or gave a run of poor fixes (see POOR_RUN_FIXES) that ended within
 * SHAKY_POOR_SECONDS before it. Either alone will do, as some of the faults after a dark spell have only one. In made-up drives played on the round
 * screen, false rejoinings after a dark spell beside a later street came 35 to 47 s after the spell; on simulated whole rounds of a real round with
 * dark spells, up to 120 s after it in 16 rounds (70 of them) and 135 s in others, the latest after a wake of a minute or more of weak fixes, whose
 * last poor fix came up to 65 s before; and a lap behind on a block driven twice, up to 133 s after it. So 4 minutes, with room to spare, and 90 s.
 * Real wrong turns with the phone awake had neither; a real wrong turn made within 4 minutes of a dark spell, or on poor GPS, is shaky too. Either way
 * the round waits for the driver: shaky only changes the banner's words, and keeps the pass left by the ground from counting (see `watchesPass`).
 */
export const SHAKY_DARK_SECONDS = 240
export const SHAKY_POOR_SECONDS = 90
/**
 * A run of poor fixes is this many fixes worse than POOR_ACCURACY_M within POOR_RUN_SECONDS of each other (good ones between them or not): one stray
 * poor fix, as a phone gives now and then under trees, is not a run, and says nothing of the tracker having lost the driver.
 */
export const POOR_RUN_FIXES = 3
export const POOR_RUN_SECONDS = 20
/**
 * Off the route, the tracker may have kept a place on the route for the phone all along (see `OffState.tracked`): it only loses it, or doubts it,
 * for up to this many fixes in a row. The phone was then never further from the route than the tracker reaches (60 m, or three times the accuracy),
 * which is a drift of the GPS beside the street, or a street that close to it.
 */
export const TRACKED_GAP_FIXES = 3
/** Back on the pass the route was left on, by the ground: the phone heading within this many degrees of the way the route runs there. */
export const BACK_HEADING_DEG = 60
/** The way the route runs at a place, for being back on the pass left by the ground, is taken over this many metres either side of it (see `routeWay`), so that a corner counts for little. */
export const PASS_WAY_M = 20
/**
 * Back on the route somewhere else, or being taken back, the reminders of where the route was left come every REMIND_SECONDS for the first this
 * many, then every REMIND_LATER_SECONDS: a driver who has heard it three times and drives on has chosen not to go back.
 */
export const REMIND_BACK_TIMES = 3
export const REMIND_LATER_SECONDS = 180
/** Thrown street shorter than this, in metres, between two places is none: the few metres a place can be off at a change of side. */
export const THROWN_NONE_M = 5

/** The phone is going nowhere when it says it is going slower than this, in metres a second (as the tracker has it). */
const MOVING_MPS = 1.5
/** A fix is only far from the route when it is further than this many times its own accuracy, since it can be out by that much. */
const ACCURACY_FACTOR = 2
/** A phone has only gone somewhere when it is further than this many times its own accuracy from where it was, since jitter can carry it that far. */
const JITTER_FACTOR = 4

/** What the machine needs from each fix: the tracker's answer and the fix's own numbers. */
export interface RouteFix {
  /** When the fix was taken, in milliseconds, or null when it doesn't say. */
  time: number | null
  at: Pt
  accuracy: number
  /** How fast the phone says it is going, in metres a second, or null when it can't say. */
  speed: number | null
  /** How far the phone is from the route, in metres. */
  gap: number
  /** How far along the route the tracker puts the driver, in metres, and the furthest reached. */
  along: number
  furthest: number
  /** True when the phone is too far from the route for the tracker to say where along it the driver is. */
  lost: boolean
  /**
   * True while the tracker holds the driver's old place, waiting to be sure of a jump (its `doubt` is not null): `gap` is then
   * the distance of the place it doubts, so the fix is not taken as being on the route. Left out, it is false. (Sent as `lost` instead,
   * it is read the same way: a lost fix with a gap of a few metres can only be this.)
   */
  doubt?: boolean
  /**
   * True when the screen had no fix it could go by (none at all, or none of OFF_MAX_ACCURACY_M or better) for more than BLIND_GAP_MS since the
   * place last followed, or did not ask the machine about one (beside a stop away from the route): the place last followed is stale, and a jump
   * from it that the time since explains (see BLIND_MPS) is the driver having driven the route unseen. Left out, it is false. (See `OffWatch`.)
   */
  blind?: boolean
  /**
   * True on the way to where the round was started, skipped to or carried on from, until the phone has been on the route within ARRIVE_NEAR_M
   * along it of that spot, or past it. A jump along the route bigger than BIG_LEAP_M without straying is then the tracker following the driver's
   * own way there, past a loop or a street driven out and back that lies before the spot: it is taken up without a word. Left out, it is false.
   * (See `OffWatch`.)
   */
  approaching?: boolean
  /**
   * True when the phone came back from a dark spell, or gave a run of poor fixes, not long before this fix (see `shakyAt`): a rejoining told now is kept
   * as shaky, as it is likelier the tracker's mistake than a wrong turn. It still waits for the driver; the banner says why the question may be a false
   * one. Left out, it is false. (See `OffWatch`.)
   */
  shaky?: boolean
  /**
   * How far along the route the phone is on the pass the route was left on, within REJOIN_NEAR_M along it of the place left, when the ground says it
   * is there and the tracker has it elsewhere, on a pass that runs another way (another pass of the same street, say): within ON_ROUTE_M of the pass
   * left, heading its way (see `onPassLeft`). From the second such fix in a row (BACK_FIXES) the fix is taken as one there, so that coming back where
   * the route was left is back, not somewhere else. The round screen works it out while off, being taken back, back on the route somewhere else, or
   * holding back a jump, and only then; the machine goes by it then, but not after a shaky rejoining, whose place left is the one in doubt. Left out
   * (or null), there is none.
   */
  passLeft?: number | null
}

export type OffPhase = 'on' | 'off' | 'returning' | 'rejoined'

/** Where the route was last followed, to guide back to. */
export interface LeftAt {
  along: number
  furthest: number
  at: Pt
}

export interface OffState {
  /**
   * On the route; off it; on it again somewhere else and waiting for the driver to say what to do about that
   * ('rejoined'); or being taken back to where it was left ('returning').
   */
  phase: OffPhase
  /** Where the route was last followed (null before the first fix on it). Kept while off. */
  left: LeftAt | null
  /**
   * When the fix that gave the place last followed was taken (ms), on the route: how long the phone has had to drive on from it, unseen. Null
   * when that is not known (a place from a button, or nowhere), and then no jump is put down to that.
   */
  followedAt: number | null
  /** Fixes in a row far from the route, and when the first was (ms), while counting towards 'off'. */
  far: { fixes: number; since: number | null }
  /**
   * Fixes in a row near the route, while off or returning, counting towards 'back'; or, while on the route, near it but a jump along it
   * from where it was last followed. And where the first of those fixes was: the ground they cover is what tells a rejoining from a crossing.
   */
  near: number
  nearFrom: Pt | null
  /** While on the route: whether any fix since the place last followed was away from it (lost, or beyond AWAY_M), which a jump needs unless it is bigger than BIG_LEAP_M. */
  away: boolean
  /** When the driver was last reminded (ms), and where they were, while off. */
  remindedAt: number | null
  remindedFrom: Pt | null
  /**
   * While 'rejoined': where the driver came back onto the route, and when (ms). While 'returning': the nearest to the place left, along
   * the route, that they have got on the new part of it (and when), once they have been on it. `shaky` is set when the rejoining came not long
   * after a dark spell or a run of poor fixes (see `RouteFix.shaky`), or after being off the route only as far as the tracker followed (see
   * `tracked`): the question may be a false one, and the banner says why. It waits for the driver all the same. It stays set for a question
   * asked again with the same place left, after being taken back or going off again (see `fromShaky`). Left out, it was not shaky.
   */
  rejoin: { along: number; furthest: number; at: Pt; time: number | null; shaky?: boolean } | null
  /**
   * While off: how many fixes in a row the tracker has had no place on the route for the phone (lost, or doubting a jump), as long as that has never
   * been more than TRACKED_GAP_FIXES since going off. Then the tracker has followed the phone along the route all the while, and the phone was never
   * further from it than the tracker reaches: a drift of the GPS beside the street (fixes 50 to 70 m out for a few seconds, the tracker moving on along
   * the street with them), not a wrong turn onto another street, and coming back further on is shaky. Left out once the tracker has lost the phone
   * for longer, and when not off.
   */
  tracked?: number
  /** While watching for the pass left (see `RouteFix.passLeft`): how many fixes in a row the ground has put on it. Left out, none. */
  passRun?: number
  /** Back on the route somewhere else, or being taken back: how many reminders of where the route was left have been given (see `remindBack`). Left out, none. */
  reminded?: number
  /**
   * While off: it went off again from waiting after a shaky rejoining, or from being taken back from one, so the place left is still the one likelier
   * wrong. Coming back somewhere else is shaky too (see `rejoin.shaky`), and the pass left is not gone by meanwhile (see `watchesPass`). Left out
   * otherwise.
   */
  fromShaky?: true
}

const noFar: OffState['far'] = Object.freeze({ fixes: 0, since: null })

/** Nothing seen yet: on the route, with nowhere left behind. Shared, so frozen. */
export const startOffRoute: OffState = Object.freeze({ phase: 'on', left: null, followedAt: null, far: noFar, near: 0, nearFrom: null, away: false, remindedAt: null, remindedFrom: null, rejoin: null })

/**
 * What the driver should be told: the moment they went off, a reminder (of being off the route, or, back on it somewhere else or being taken back,
 * of where they left it), the moment they are back, or back but elsewhere.
 */
export type OffEvent = 'went-off' | 'remind' | 'back' | 'rejoined-elsewhere' | null

/**
 * On the route, with the place last followed (whether the fix it came from was away from it, and when it was taken, if that is known).
 * Everything that was being counted is forgotten.
 */
const onAt = (left: LeftAt | null, away = false, time: number | null = null): OffState => ({ ...startOffRoute, left, away, followedAt: time })

/** Whether the tracker has no place on the route for the phone at a fix: it has lost it, or is doubting a jump. */
const untracked = (fix: RouteFix): boolean => fix.lost || fix.doubt === true

/**
 * Off the route, with the place it was left, reminding from `time` and from where the driver is (`fix`), and followed by the tracker so far unless it has
 * no place for this fix (see `OffState.tracked`). `fromShaky` when it goes off from waiting after a shaky rejoining, or being taken back from one (see
 * `OffState.fromShaky`).
 */
const offFrom = (left: LeftAt | null, time: number | null, fix: RouteFix, fromShaky = false): OffState => ({
  ...startOffRoute,
  phase: 'off',
  left,
  remindedAt: time,
  remindedFrom: fix.at,
  tracked: untracked(fix) ? 1 : 0,
  ...(fromShaky ? { fromShaky: true as const } : {}),
})

/** The `tracked` count after one more fix while off (see `OffState.tracked`): undefined once the tracker has lost the phone for too long. */
function trackedAfter(state: OffState, fix: RouteFix): number | undefined {
  if (state.tracked === undefined) return undefined
  const run = untracked(fix) ? state.tracked + 1 : 0
  return run > TRACKED_GAP_FIXES ? undefined : run
}

/** A state with an optional count set, or left out when it is none (`undefined`), so that a state with none looks as it always has. */
function withCount<K extends 'tracked' | 'passRun' | 'reminded'>(state: OffState, key: K, value: number | undefined): OffState {
  if (state[key] === value) return state
  const next = { ...state }
  if (value === undefined) delete next[key]
  else next[key] = value
  return next
}

/** Back on the route in a new place, waiting to hear what to do, and whether the rejoining was shaky (see `RouteFix.shaky`). */
const rejoinedAt = (left: LeftAt | null, here: LeftAt, time: number | null, shaky: boolean): OffState => ({
  ...startOffRoute,
  phase: 'rejoined',
  left,
  rejoin: shaky ? { ...here, time, shaky } : { ...here, time },
})

const real = (n: number) => Number.isFinite(n)

/** The place a fix puts the driver, or null when the tracker's numbers for it are not real. */
function placeOf(fix: RouteFix): LeftAt | null {
  if (!real(fix.along) || !real(fix.furthest) || !real(fix.at.lat) || !real(fix.at.lng)) return null
  return { along: fix.along, furthest: fix.furthest, at: fix.at }
}

/** When a fix was taken, or null when that isn't known. */
const timeOf = (fix: RouteFix): number | null => (typeof fix.time === 'number' && real(fix.time) ? fix.time : null)

/** How many milliseconds from one time to another, none if time went backwards, or null when either is not known. */
const elapsed = (from: number | null, to: number | null): number | null => (from === null || to === null ? null : Math.max(0, to - from))

/** A time something was counted from, once the clock has gone backwards past it: counted from the earlier time, so that it doesn't wait for the clock to catch up. */
const anchored = (from: number | null, now: number | null): number | null => (from !== null && now !== null && now < from ? now : from)

/** Whether the phone is going somewhere: it says it is, or doesn't say. */
const moving = (fix: RouteFix): boolean => fix.speed === null || !(fix.speed < MOVING_MPS)

/**
 * What a fix says about where the phone is. A fix that says too little to go by (poor, or its distance from the route is not
 * a real distance, or it claims to be on the route at a place that is not one) is 'unheard'. 'far' is well away from the route and
 * moving; 'near' is on it; anything else is 'between', such as 40 to 50 metres out, standing still, or a place the tracker is doubting.
 */
type Reading = 'unheard' | 'far' | 'near' | 'between'

function read(fix: RouteFix): Reading {
  const { accuracy, gap } = fix
  if (!(accuracy >= 0 && accuracy <= OFF_MAX_ACCURACY_M) || !(gap >= 0)) return 'unheard'
  if (moving(fix) && gap > Math.max(OFF_ROUTE_M, ACCURACY_FACTOR * accuracy)) return 'far'
  if (!fix.lost && gap <= ON_ROUTE_M) return fix.doubt ? 'between' : placeOf(fix) ? 'near' : 'unheard'
  return 'between'
}

/**
 * Whether a fix is out of the route enough to count as having strayed from it. A phone the tracker has lost is further than that from it;
 * the gap of a place the tracker is merely doubting (whatever the fix is called) is a distance from the place it doubts, and for a street
 * driven twice that is a few metres, so only a gap of its own counts.
 */
const strays = (fix: RouteFix): boolean => fix.gap > AWAY_M

/**
 * Whether the phone is on its way somewhere, as far as a reminder goes: it says it is going, or (when it doesn't say how fast) it has got
 * somewhere new since `from` (where the last reminder was, or where the clock for one started), by more than the error of a fix would carry it.
 */
function going(from: Pt | null, fix: RouteFix): boolean {
  if (fix.speed !== null) return moving(fix)
  return from === null || !(haversine(from, fix.at) < Math.max(REMIND_MOVE_M, JITTER_FACTOR * fix.accuracy))
}

/** Whether a near fix is at the place the route was left, or near enough to it: always, when there is nowhere it was left. */
const nearLeft = (left: LeftAt | null, fix: RouteFix): boolean => left === null || Math.abs(fix.along - left.along) <= REJOIN_NEAR_M

/**
 * How much further along the route a fix is than the ground from the place last followed can explain, in metres (either way along it): more
 * than LEAP_M is a jump, and more than BIG_LEAP_M a big one.
 */
const leap = (left: LeftAt, fix: RouteFix): number => Math.abs(fix.along - left.along) - haversine(left.at, fix.at)

/** Whether the fixes near the route have covered ground enough to be driving along it rather than across it. */
const ranFar = (from: Pt | null, fix: RouteFix): boolean => from === null || !(haversine(from, fix.at) < REJOIN_RUN_M)

/**
 * Whether a move along the route from the place last followed is the driver having driven it unseen (see `RouteFix.blind`): the time since that
 * place was followed explains it, at BLIND_MPS. Not when that time is not known.
 */
function drivenUnseen(state: OffState, fix: RouteFix): boolean {
  const span = elapsed(state.followedAt, timeOf(fix))
  return fix.blind === true && state.left !== null && span !== null && Math.abs(fix.along - state.left.along) <= (span / 1000) * BLIND_MPS
}

/**
 * One more far fix in a run of them, and whether the run is long enough to be off the route. A run whose fixes are far apart in time
 * is not a run (a far fix, a long pause, and two more are not three in a row), so it starts again; and a clock gone backwards
 * counts from the earlier time.
 */
function countFar(run: OffState['far'], time: number | null): { run: OffState['far']; due: boolean } {
  const span = elapsed(run.since, time)
  const fresh = run.fixes === 0 || (span !== null && span > run.fixes * RUN_GAP_SECONDS * 1000)
  const fixes = fresh ? 1 : run.fixes + 1
  const since = fresh ? time : anchored(run.since, time)
  const waited = elapsed(since, time)
  // With no times to go by, the fixes alone will do.
  return { run: { fixes, since }, due: fixes >= OFF_FIXES && (waited === null || waited >= OFF_SECONDS * 1000) }
}

type Step = { state: OffState; event: OffEvent }

/**
 * On the route: count the fixes far from it, and go off when there have been enough, for long enough. A jump along the route after straying
 * (a fix on the route much further along it than the ground from the place last followed explains) is held back like a rejoining: told once it
 * has gone on for some distance, since a street crossed would otherwise be told too, and until then the place last followed is kept. So is a
 * jump bigger than BIG_LEAP_M without straying, and the run it starts goes on to the end, as one after straying does: but not on the way to where
 * the round was started, skipped to or carried on from (`approaching`), nor when the phone was unseen and the time since the place last followed
 * explains it (`blind`), which are the driver's own way along the route.
 */
function stepOn(state: OffState, fix: RouteFix, reading: Reading): Step {
  const time = timeOf(fix)
  if (reading === 'near') {
    const here = placeOf(fix)!
    const jump = state.left ? leap(state.left, fix) : 0
    if (jump > LEAP_M && (state.away || state.near > 0 || (jump > BIG_LEAP_M && !fix.approaching && !drivenUnseen(state, fix)))) {
      const near = state.near + 1
      const nearFrom = state.near === 0 ? fix.at : state.nearFrom
      // (A single fix covers no ground, so this is never the first.)
      if (ranFar(nearFrom, fix)) return { state: rejoinedAt(state.left, here, time, fix.shaky === true), event: 'rejoined-elsewhere' }
      return { state: { ...state, far: noFar, near, nearFrom }, event: null }
    }
    return { state: onAt(here, fix.gap > AWAY_M, time), event: null }
  }
  const away = state.away || strays(fix)
  const quiet = state.far.fixes === 0 && state.near === 0 && away === state.away
  if (reading !== 'far') return { state: quiet ? state : { ...state, far: noFar, near: 0, nearFrom: null, away }, event: null }
  const counted = countFar(state.far, time)
  if (counted.due) return { state: offFrom(state.left, time, fix), event: 'went-off' }
  return { state: { ...state, far: counted.run, near: 0, nearFrom: null, away }, event: null }
}

/**
 * Off the route: count the fixes near it, and say when the driver is back, or somewhere else on the route. Otherwise remind now and then. Somewhere else
 * is shaky when the tracker followed the phone along the route all the while (see `OffState.tracked`): it was a drift of the GPS, and the driver drove
 * the part in between. And when it went off from waiting after a shaky rejoining (see `OffState.fromShaky`): the place left is still the one likelier wrong.
 */
function stepOff(state: OffState, fix: RouteFix, reading: Reading): Step {
  const time = timeOf(fix)
  const near = reading === 'near' ? state.near + 1 : 0
  const nearFrom = near === 0 ? null : near === 1 ? fix.at : state.nearFrom
  const tracked = trackedAfter(state, fix)
  if (near >= BACK_FIXES) {
    if (nearLeft(state.left, fix)) return { state: onAt(placeOf(fix), false, time), event: 'back' }
    // Somewhere else on the route: not a street crossed, but driven along.
    if (ranFar(nearFrom, fix))
      return { state: rejoinedAt(state.left, placeOf(fix)!, time, fix.shaky === true || tracked !== undefined || state.fromShaky === true), event: 'rejoined-elsewhere' }
  }
  const since = anchored(state.remindedAt, time)
  const quiet = elapsed(since, time)
  // A phone going nowhere is not reminded, however long: the clock waits, and the reminder comes when it has gone somewhere. Nor is one that
  // is on the route as this is said, since it may be back: the reminder waits to see.
  if (quiet !== null && quiet >= REMIND_SECONDS * 1000 && going(state.remindedFrom, fix) && near === 0)
    return { state: withCount({ ...state, near, nearFrom, remindedAt: time, remindedFrom: fix.at }, 'tracked', tracked), event: 'remind' }
  // Went off with no time to go by, and one has come: the reminders count from here.
  return { state: withCount({ ...state, near, nearFrom, remindedAt: since ?? time }, 'tracked', tracked), event: null }
}

/** The clock of a rejoining, once the first fix with a time has come, and once it has gone backwards: counted from the earlier time. */
function clocked(state: OffState, time: number | null): OffState {
  const { rejoin } = state
  if (!rejoin) return state
  const from = rejoin.time === null ? time : anchored(rejoin.time, time)
  return from === rejoin.time ? state : { ...state, rejoin: { ...rejoin, time: from } }
}

/** The later of two times, either of which may not be known. */
const later = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.max(a, b))

/**
 * Back on the route somewhere else and waiting, or being taken back: a reminder of where the route was left, on a fix on the route, every
 * REMIND_SECONDS that the driver has gone somewhere without getting nearer to it. The time is counted from the last reminder or from `rejoin.time`,
 * whichever is later: while waiting that is when they came back onto the route, and while being taken back when they last got nearer along it to the
 * place left, so a driver on their way there is not told. Being taken back, it counts from the first fix on the route after they asked that gets them
 * no nearer, as the time they asked is not the machine's. Nor is one `closer` told (waiting, but nearer along the route to the place left than where
 * they came back, by REMIND_MOVE_M): the time starts again from there. A phone going nowhere is not reminded, however long: the reminder comes once
 * it has gone somewhere. After REMIND_BACK_TIMES reminders they come every REMIND_LATER_SECONDS instead.
 */
function remindBack(state: OffState, fix: RouteFix, time: number | null, closer = false): Step {
  if (state.phase === 'returning' && state.remindedAt === null) return time === null ? { state, event: null } : { state: { ...state, remindedAt: time, remindedFrom: fix.at }, event: null }
  const from = later(anchored(state.remindedAt, time), anchored(state.rejoin?.time ?? null, time))
  const quiet = elapsed(from, time)
  const given = state.reminded ?? 0
  const every = given >= REMIND_BACK_TIMES ? REMIND_LATER_SECONDS : REMIND_SECONDS
  if (quiet === null || quiet < every * 1000 || !going(state.remindedFrom ?? state.rejoin?.at ?? null, fix)) return { state, event: null }
  if (closer) return { state: { ...state, remindedAt: time, remindedFrom: fix.at }, event: null }
  return { state: { ...state, remindedAt: time, remindedFrom: fix.at, reminded: given + 1 }, event: 'remind' }
}

/**
 * Back on the route in a new place, waiting to hear what to do: back if they return to where it was left, off again if they stray. It never carries on
 * from here by itself, however long the driver goes on, after a shaky rejoining or over a part with nothing thrown and no stop to do as much as after a
 * real wrong turn: it waits for the driver (a tap, driving back, or coming back where they left), reminding them where that is. The clock of the
 * reminders is of time on the new part of the route, so a fix that is not near doesn't stop it.
 */
function stepRejoined(state: OffState, fix: RouteFix, reading: Reading): Step {
  const time = timeOf(fix)
  if (reading === 'near' && nearLeft(state.left, fix)) return { state: onAt(placeOf(fix), false, time), event: 'back' }
  const ticking = clocked(state, time)
  if (reading === 'far') {
    const counted = countFar(ticking.far, time)
    if (counted.due) return { state: offFrom(ticking.left, time, fix, ticking.rejoin?.shaky === true), event: 'went-off' }
    return { state: { ...ticking, far: counted.run }, event: null }
  }
  const calm = ticking.far.fixes === 0 ? ticking : { ...ticking, far: noFar }
  if (reading !== 'near' || !calm.left || !calm.rejoin) return { state: calm, event: null }
  return remindBack(calm, fix, time, Math.abs(fix.along - calm.left.along) <= Math.abs(calm.rejoin.along - calm.left.along) - REMIND_MOVE_M)
}

/**
 * Being taken back to where the route was left: quiet while the driver gets nearer, until they are there, or stray; reminded where it is while they
 * do not (see `remindBack`). A driver who goes on along the route instead, RETURN_GIVE_UP_M further from the place left than they got, is asked again,
 * as on coming back onto the route somewhere else, whatever the rejoining was: it never carries on from there by itself.
 */
function stepReturning(state: OffState, fix: RouteFix, reading: Reading): Step {
  const time = timeOf(fix)
  if (reading === 'far') {
    const counted = countFar(state.far, time)
    if (counted.due) return { state: offFrom(state.left, time, fix, state.rejoin?.shaky === true), event: 'went-off' }
    return { state: { ...state, far: counted.run }, event: null }
  }
  const calm = state.far.fixes === 0 ? state : { ...state, far: noFar }
  if (reading === 'near') {
    const here = placeOf(fix)!
    if (nearLeft(state.left, fix)) {
      const near = calm.near + 1
      if (near >= BACK_FIXES) return { state: onAt(here, false, time), event: 'back' }
      return { state: { ...calm, near }, event: null }
    }
    // On the new part of the route, going to where it was left: nothing changes, unless they are getting nowhere.
    const away = Math.abs(fix.along - state.left!.along)
    const closest = calm.rejoin ? Math.abs(calm.rejoin.along - state.left!.along) : null
    if (closest === null || away < closest) return { state: { ...calm, rejoin: calm.rejoin?.shaky ? { ...here, time, shaky: true } : { ...here, time } }, event: null }
    if (away - closest >= RETURN_GIVE_UP_M) {
      // (The question asked again is as shaky as the rejoining the driver asked to be taken back from, as the place left is the same one: a dark spell or
      // poor fixes since, on the way, say nothing of it.)
      return { state: rejoinedAt(state.left, here, time, calm.rejoin?.shaky === true), event: 'rejoined-elsewhere' }
    }
    return remindBack(calm, fix, time)
  }
  return { state: calm.near === 0 ? calm : { ...calm, near: 0 }, event: null }
}

/**
 * The next state after a fix, and what to tell the driver. A fix that says too little to go by (see `read`) changes nothing: the
 * same state comes back. The state it is given is never changed.
 */
export function stepOffRoute(state: OffState, given: RouteFix): { state: OffState; event: OffEvent } {
  const heard = read(given)
  if (heard === 'unheard') return { state, event: null }
  // The ground puts the phone on the pass left: from the second fix in a row, the fix is taken as one there.
  const onPass = onPassLeftFix(state, given, heard)
  const run = onPass ? (state.passRun ?? 0) + 1 : 0
  const there = run >= BACK_FIXES ? onPass : null
  // (Being taken back, the fixes of the run are near the place left, as it counts them towards being back: the last of them makes BACK_FIXES.)
  const from = there && state.phase === 'returning' && state.near < BACK_FIXES - 1 ? { ...state, near: BACK_FIXES - 1 } : state
  const step = stepPhase(from, there ?? given, there ? 'near' : heard)
  // The run goes on only while the machine still watches for the pass left.
  return { ...step, state: withCount(step.state, 'passRun', run > 0 && watchesPass(step.state) ? run : undefined) }
}

function stepPhase(state: OffState, fix: RouteFix, reading: Reading): Step {
  switch (state.phase) {
    case 'on':
      return stepOn(state, fix, reading)
    case 'off':
      return stepOff(state, fix, reading)
    case 'rejoined':
      return stepRejoined(state, fix, reading)
    case 'returning':
      return stepReturning(state, fix, reading)
    default:
      return { state, event: null }
  }
}

/**
 * Whether the machine goes by the pass left (see `RouteFix.passLeft`): while off, being taken back, back on the route somewhere else, or holding back a
 * jump, with a place left; but not after a shaky rejoining, whose place left is the one likelier wrong (the tracker kept it while the phone was dark),
 * nor while off again from waiting after one, or being taken back from one, with that place left still (see `OffState.fromShaky`).
 */
const watchesPass = (state: OffState): boolean =>
  state.left !== null && !(state.phase === 'on' && state.near === 0) && state.rejoin?.shaky !== true && state.fromShaky !== true

/**
 * A fix that the ground puts on the pass the route was left on (see `RouteFix.passLeft`), as a fix there: on the route, at that place along it, and
 * no further on than the place left or that place, whatever the tracker made of it. Only while the machine watches for it (see `watchesPass`), and not
 * for one that is far from the route. Null for any other.
 */
function onPassLeftFix(state: OffState, fix: RouteFix, reading: Reading): RouteFix | null {
  const along = fix.passLeft
  const { left } = state
  if (typeof along !== 'number' || !real(along) || left === null || reading === 'far' || !watchesPass(state)) return null
  if (!real(fix.at.lat) || !real(fix.at.lng)) return null
  return { ...fix, along, furthest: Math.max(left.furthest, along), gap: Math.min(fix.gap, AWAY_M), lost: false, doubt: false }
}

/**
 * The driver chose to carry on from here: the round is on the route again from this place. Nothing to do when it already is. When the
 * fix has no place on the route to give (the phone is lost or the tracker is in doubt), it is where the driver came back onto it.
 */
export function carryOnHere(state: OffState, fix: RouteFix): OffState {
  if (state.phase === 'on') return state
  const here = fix.lost || fix.doubt ? null : placeOf(fix)
  const back = state.rejoin ? { along: state.rejoin.along, furthest: state.rejoin.furthest, at: state.rejoin.at } : null
  return onAt(here ?? back ?? state.left)
}

/** The driver chose to be taken back to where the route was left: keep guiding there. Back on the route if there is nowhere to go back to. */
export function takeMeBack(state: OffState): OffState {
  if (state.phase === 'on') return state
  if (state.left === null) return onAt(null)
  // Where they came back onto the route is where they are nearest, so far, to where it was left.
  return { ...startOffRoute, phase: 'returning', left: state.left, rejoin: state.phase === 'rejoined' ? state.rejoin : null }
}

/**
 * What the Round screen keeps beside the machine's state, from fix to fix, to tell it what a fix alone does not: whether the phone has been
 * unseen since the place last followed (`RouteFix.blind`), and whether it is still on its way to where the round was started, skipped to or
 * carried on from (`RouteFix.approaching`). It is kept by the plain functions below, so that a drive played through the machine in a test keeps
 * it just as the screen does.
 */
export interface OffWatch {
  /** When the last fix that the machine could go by (OFF_MAX_ACCURACY_M or better) was taken, in milliseconds, or null before the first. */
  goodAt: number | null
  /** The phone has been unseen since the place last followed: more than BLIND_GAP_MS without a fix to go by, or a fix the machine was not asked about. */
  blind: boolean
  /** The phone has been on the route within ARRIVE_NEAR_M along it of where the round was started, skipped to or carried on from, or past it. */
  arrived: boolean
  /**
   * When the phone last came back from a dark spell: the time of a fix to go by that came more than BLIND_GAP_MS after the one before it, in
   * milliseconds. Unlike `blind` it is kept when the machine follows the route from a new place, and through a start, a skip or a carry-on, as it
   * is of the phone, and a rejoining soon after it is shaky (see `shakyAt`). Left out before the first.
   */
  darkAt?: number
  /**
   * When the phone last gave a fix worse than POOR_ACCURACY_M that ended a run of them (POOR_RUN_FIXES within POOR_RUN_SECONDS), in milliseconds, whatever
   * the tracker or the machine made of them; kept as `darkAt` is. Left out before the first run.
   */
  poorAt?: number
  /** When the last few fixes worse than POOR_ACCURACY_M were (up to POOR_RUN_FIXES of them, oldest first), for telling a run of them. Left out before the first. */
  poorTimes?: readonly number[]
}

/** Nothing seen yet, and on the way to where the round starts. Shared, so frozen. */
export const startOffWatch: OffWatch = Object.freeze({ goodAt: null, blind: false, arrived: false })

/**
 * Every fix the phone gives, before the tracker has it, whatever it makes of it (taken in, set aside, or standing still). One the machine could go
 * by, more than BLIND_GAP_MS after the last, leaves the phone unseen since the place last followed, until the machine follows the route from a new
 * place (`stepWatched`): a phone in the background, or under poor sky, has had time to drive on unseen. It is noted as the end of a dark spell
 * (`darkAt`), and a fix worse than POOR_ACCURACY_M that makes a run of them as the end of a poor one (`poorAt`). A fix with no time to go by changes
 * nothing.
 */
export function watchFix(watch: OffWatch, fix: { accuracy: number; time?: number | null }): OffWatch {
  const time = typeof fix.time === 'number' && real(fix.time) ? fix.time : null
  if (time === null) return watch
  const noted = fix.accuracy > POOR_ACCURACY_M ? notePoor(watch, time) : watch
  if (!(fix.accuracy >= 0 && fix.accuracy <= OFF_MAX_ACCURACY_M)) return noted
  const since = elapsed(watch.goodAt, time)
  const dark = since !== null && since > BLIND_GAP_MS
  return { ...noted, goodAt: time, blind: watch.blind || dark, ...(dark ? { darkAt: time } : {}) }
}

/** One more fix worse than POOR_ACCURACY_M, at `time`: the end of a run of them (see `OffWatch.poorAt`) once there are POOR_RUN_FIXES within POOR_RUN_SECONDS. */
function notePoor(watch: OffWatch, time: number): OffWatch {
  const poorTimes = [...(watch.poorTimes ?? []), time].slice(-POOR_RUN_FIXES)
  const run = poorTimes.length >= POOR_RUN_FIXES && (elapsed(poorTimes[0], time) ?? Infinity) <= POOR_RUN_SECONDS * 1000
  return run ? { ...watch, poorTimes, poorAt: time } : { ...watch, poorTimes }
}

/**
 * Whether a rejoining told at `time` is shaky: the phone came back from a dark spell within SHAKY_DARK_SECONDS before it, or a run of poor fixes ended
 * within SHAKY_POOR_SECONDS before it (see `OffWatch`). Then it is likelier the tracker's mistake than the driver's: the round still waits for the driver,
 * and the banner says the phone lost GPS, or had a poor signal, just before. Not when the time is not known.
 */
export function shakyAt(watch: OffWatch, time: number | null): boolean {
  if (time === null) return false
  const dark = elapsed(watch.darkAt ?? null, time)
  const poor = elapsed(watch.poorAt ?? null, time)
  return (dark !== null && dark <= SHAKY_DARK_SECONDS * 1000) || (poor !== null && poor <= SHAKY_POOR_SECONDS * 1000)
}

/**
 * Ask the machine about a fix, as the Round screen does once the route has been reached, telling it what the watch knows: whether the phone has
 * been unseen, and whether it is still on its way to `from` (how far along the route the round was started, skipped to or carried on from). That
 * goes by the fixes before this one, so that a jump that lands at the spot or past it is taken up as well. The watch comes back with this fix in
 * it: there, once the phone is on the route within ARRIVE_NEAR_M along it of the spot or past it; and seen again, once the machine follows the
 * route from a new place (its doubting fixes, which keep the old place, keep the phone unseen). And the fix as the machine was given it.
 */
export function stepWatched(watch: OffWatch, state: OffState, fix: RouteFix, from: number): { watch: OffWatch; state: OffState; event: OffEvent; fix: RouteFix } {
  const told: RouteFix = { ...fix, blind: watch.blind, approaching: !watch.arrived, shaky: shakyAt(watch, timeOf(fix)) }
  const step = stepOffRoute(state, told)
  const arrived = watch.arrived || (read(fix) === 'near' && fix.along >= from - ARRIVE_NEAR_M)
  const blind = watch.blind && !(step.state.phase === 'on' && step.state.left !== state.left)
  return { ...step, watch: arrived === watch.arrived && blind === watch.blind ? watch : { ...watch, arrived, blind }, fix: told }
}

/**
 * A fix the machine would have been asked about, and was not (the phone is beside a stop away from the route, on the app's own errand): the place
 * last followed is not kept up to date by it, so the phone is as good as unseen.
 */
export const unasked = (watch: OffWatch): OffWatch => (watch.blind ? watch : { ...watch, blind: true })

/**
 * The round was started, skipped to or carried on from somewhere (the machine starting afresh with it): on the way there, with no place followed
 * yet. When the last fix to go by was taken, and when the last dark spell and poor fix were, are the phone's, and are kept.
 */
export const restartWatch = (watch: OffWatch): OffWatch => ({ ...watch, blind: false, arrived: false })

/** Which way, as it is said to a driver. */
export type GuideWhere = 'ahead' | 'behind' | 'on your left' | 'on your right'

const WHERE: Record<ReturnType<typeof screenPlace>, GuideWhere> = { top: 'ahead', bottom: 'behind', left: 'on your left', right: 'on your right' }

/**
 * How far it is to where the route was left, to the nearest metre, and which way, for the way the phone is heading (null when
 * it can't say, or when the driver is already there).
 */
export function guideToLeft(driver: Pt, left: LeftAt, heading: number | null): { metres: number; where: GuideWhere | null } {
  const apart = haversine(driver, left.at)
  const metres = real(apart) ? Math.round(apart) : 0
  if (!(metres > 0) || heading === null || !real(heading)) return { metres, where: null }
  return { metres, where: WHERE[screenPlace(bearing(driver, left.at), heading)] }
}

/**
 * A distance as it is said: to the nearest 10 m under 100 m and the nearest 50 m above (see `spokenMetres`), and from a thousand metres, or what is
 * said as one, in kilometres to a tenth, a whole number of them without the point, which a voice reads out. Null for one said as nothing.
 */
function spokenFar(m: number): string | null {
  const metres = real(m) ? Math.abs(m) : 0
  const spoken = spokenMetres(metres)
  if (metres >= 1000 || spoken >= 1000) {
    const km = Math.round(metres / 100) / 10
    return Number.isInteger(km) ? `${km} ${km === 1 ? 'kilometre' : 'kilometres'}` : `${km.toFixed(1)} kilometres`
  }
  return spoken > 0 ? `${spoken} metres` : null
}

/** How a way to where the route was left is said after the distance: "behind you", "on your left"; "away" when which way is not known. */
const SAID_WHERE: Record<GuideWhere, string> = { ahead: 'ahead of you', behind: 'behind you', 'on your left': 'on your left', 'on your right': 'on your right' }

/** What the words for an event are told besides the event: where the place the route was left is (see `guideToLeft`), and whether the driver is on the route, somewhere else. */
export interface OffWords {
  guide?: { metres: number; where: GuideWhere | null } | null
  /** A reminder to a driver back on the route somewhere else, or being taken back, rather than off it. */
  onRoute?: boolean
}

/**
 * What to say aloud for each event. When the route is picked up somewhere else, `deltaM` is how far along the route from where it was left:
 * positive for further on, negative for earlier on. Going off, and the reminders, say where the place left is when it is known: "Off route. Where
 * you left it is 150 metres behind you." A reminder on the route (back on it somewhere else, or being taken back) is that alone.
 */
export function offRouteSpeech(event: Exclude<OffEvent, null>, deltaM = 0, { guide = null, onRoute = false }: OffWords = {}): string {
  const far = guide ? spokenFar(guide.metres) : null
  const there = far && guide ? `${far} ${guide.where ? SAID_WHERE[guide.where] : 'away'}` : null
  switch (event) {
    case 'went-off':
      return there ? `Off route. Where you left it is ${there}.` : 'Off route.'
    case 'remind':
      if (onRoute) return there ? `Where you left the route is ${there}.` : 'You are not where you left the route.'
      return there ? `Still off route. Where you left it is ${there}.` : 'Still off route.'
    case 'back':
      return 'Back on route.'
    case 'rejoined-elsewhere': {
      const said = spokenFar(deltaM)
      return said ? `Back on the route, ${said} ${deltaM >= 0 ? 'further on' : 'earlier on'}.` : 'Back on the route.'
    }
  }
}

/*
 * What the round screen works out from the route itself: the thrown street a carry-on would skip, for the banner, and, for the machine (see `RouteFix`),
 * whether the phone is back on the pass the route was left on. Plain functions of the route, so that a drive played through the machine in a test can
 * tell it the same.
 */

/** A throw side that throws. */
export type ThrownSide = Exclude<Side, 'transit'>

/** The stretch of the route `along` metres along it is on: the last whose start is at or before it (the first, before the start). */
function stretchAt(cum: readonly number[], along: number): number {
  let lo = 0
  let hi = Math.max(0, cum.length - 2)
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (cum[mid] <= along) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** How much of the route between two places along it, either way round, is thrown, in metres, by the side thrown (port, starboard and both). */
export function thrownBetween(route: Pick<Route, 'sideChanges'>, cum: readonly number[], a: number, b: number): Record<ThrownSide, number> {
  const out: Record<ThrownSide, number> = { left: 0, right: 0, both: 0 }
  if (!real(a) || !real(b)) return out
  const lo = Math.min(a, b)
  const hi = Math.max(a, b)
  for (let i = stretchAt(cum, lo); i < cum.length - 1 && cum[i] < hi; i++) {
    const over = Math.min(hi, cum[i + 1]) - Math.max(lo, cum[i])
    if (!(over > 0)) continue
    const side = sideAt(route, i)
    if (side !== 'transit') out[side] += over
  }
  return out
}

/** The spot `along` metres along the route, in the track's local metres (at an end, past it). */
function spotAt(track: Pick<Track, 'cum' | 'xy'>, along: number): [number, number] {
  const { cum, xy } = track
  const i = stretchAt(cum, along)
  const span = cum[i + 1] - cum[i]
  const t = span > 0 ? Math.min(1, Math.max(0, (along - cum[i]) / span)) : 0
  return [xy[i][0] + t * (xy[i + 1][0] - xy[i][0]), xy[i][1] + t * (xy[i + 1][1] - xy[i][1])]
}

/**
 * The way the route heads from `from` to `to` metres along it, in degrees clockwise from north, as the line between the two spots: so a bend of a
 * few metres in between counts for little. Null where there is too little route for it (at either end), or the two spots are as good as one (it
 * turns round in between).
 */
export function routeWay(track: Pick<Track, 'cum' | 'xy'>, from: number, to: number): number | null {
  const { cum, xy } = track
  if (xy.length < 2 || !real(from) || !real(to)) return null
  const end = cum[cum.length - 1]
  const a = Math.max(0, from)
  const b = Math.min(end, to)
  if (b - a < (to - from) / 2) return null
  const p = spotAt(track, a)
  const q = spotAt(track, b)
  const dx = q[0] - p[0]
  const dy = q[1] - p[1]
  if (Math.hypot(dx, dy) < 1) return null
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360
}

/** How far past either end of a stretch of the route the phone can be and still be on it, in metres, as at a corner. */
const PASS_OVERSHOOT_M = 10
/** How much further from the pass left than from the place the tracker has, in metres, the phone can be and still be on the pass left. */
const PASS_SLACK_M = 10

/**
 * Where along the route the phone is on the pass the route was left on, by the ground (see `RouteFix.passLeft`): on a stretch of it within
 * REJOIN_NEAR_M along it of the place left, within ON_ROUTE_M of the stretch and no further from it than PASS_SLACK_M more than from the place the
 * tracker has (`gap`), past neither end of it by more than PASS_OVERSHOOT_M, and heading within BACK_HEADING_DEG of the way the route runs there (over
 * PASS_WAY_M either side too, so that neither a short stretch at a junction nor the corner itself counts). Only for a fix good enough for the tracker
 * to move on by (POOR_ACCURACY_M or better) and a phone going somewhere, with a heading; and only when the place the tracker has (`tracker`, how far
 * along the route) is on a pass that runs another way than the phone is heading (neither its stretch nor the route either side of it within
 * BACK_HEADING_DEG of it), or on the same ground as the place on the pass left, running the same way (a street driven twice the same way, which the
 * ground can't choose between, so the place left does: see `sameGround`). Where both fit the heading on different ground (a car turning at a junction
 * that the pass left also uses, or going on along the street past a court whose mouth it left), the tracker's place stands. The nearest such place, or
 * null.
 * So a car back on its own street, which the tracker has on the other pass of it, the way back, is back where it left.
 */
export function onPassLeft(
  track: Pick<Track, 'cum' | 'xy' | 'bearings' | 'refLat'>,
  left: LeftAt,
  fix: { at: Pt; accuracy: number; speed: number | null; heading: number | null; gap: number },
  tracker: number | null = null,
): number | null {
  const { cum, xy, bearings, refLat } = track
  const { heading } = fix
  if (!(fix.accuracy <= POOR_ACCURACY_M) || heading === null || !real(heading) || (fix.speed !== null && !(fix.speed >= MOVING_MPS))) return null
  if (!real(left.along) || !real(fix.at.lat) || !real(fix.at.lng) || bearings.length < 1) return null
  /** Whether the route at a place along it, on its stretch `i`, runs the phone's way: that stretch, and the route over PASS_WAY_M either side. */
  const runsWay = (along: number, i: number, both: boolean): boolean => {
    const own = angleBetween(bearings[i], heading) <= BACK_HEADING_DEG
    const way = routeWay(track, along - PASS_WAY_M, along + PASS_WAY_M)
    const near = way === null ? own : angleBetween(way, heading) <= BACK_HEADING_DEG
    return both ? own && near : own || near
  }
  const trackerFits = tracker !== null && real(tracker) && runsWay(tracker, Math.min(stretchAt(cum, tracker), bearings.length - 1), false)
  const lo = left.along - REJOIN_NEAR_M
  const hi = left.along + REJOIN_NEAR_M
  const reach = Math.min(ON_ROUTE_M, (real(fix.gap) ? fix.gap : Infinity) + PASS_SLACK_M)
  const p = project(fix.at, refLat)
  let best: number | null = null
  let bestDist = Infinity
  for (let i = stretchAt(cum, lo); i < bearings.length && cum[i] <= hi; i++) {
    const span = cum[i + 1] - cum[i]
    if (!(span > 0)) continue
    const a = xy[i]
    const b = xy[i + 1]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (!(len > 0)) continue
    const s = ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / len
    if (s < -PASS_OVERSHOOT_M || s > len + PASS_OVERSHOOT_M) continue
    const { dist, t } = distToSegment(p, a, b)
    const along = cum[i] + t * span
    if (dist > reach || dist >= bestDist || along < lo || along > hi) continue
    if (!runsWay(along, i, true)) continue
    best = along
    bestDist = dist
  }
  // The tracker's place runs the phone's way too: it stands, unless it is on the same ground as the pass left (a street driven twice the same way), where
  // the ground can't choose between them and the place left does.
  if (best !== null && trackerFits && !sameGround(track, best, tracker!)) return null
  return best
}

/** Two places along the route are on the same ground when the route at each, and every PASS_WAY_M up to twice that before and after each, are within this many metres of each other. */
const SAME_GROUND_M = 10

/**
 * Whether two places along the route are on the same ground: a street driven twice the same way, over 80 m of it. Not a fork where two streets part at
 * a narrow angle, nor a junction that both use.
 */
function sameGround(track: Pick<Track, 'cum' | 'xy'>, a: number, b: number): boolean {
  return [-2, -1, 0, 1, 2].every((k) => {
    const p = spotAt(track, a + k * PASS_WAY_M)
    const q = spotAt(track, b + k * PASS_WAY_M)
    return Math.hypot(p[0] - q[0], p[1] - q[1]) <= SAME_GROUND_M
  })
}

/** A length of thrown street as the banner says it: to the nearest 10 m, and in kilometres to a tenth from 1,000 m. */
const streetLength = (m: number): string => {
  const tens = Math.round(m / 10) * 10
  return tens < 1000 ? `${tens} m` : `${(tens / 1000).toFixed(1)} km`
}

/** Things in a list, as written: "a", "a and b", "a, b and c". */
const listed = (items: readonly string[]): string => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)

/** The thrown street, by side, as the banner names it. */
const THROWN_WORDS: Record<ThrownSide, string> = { left: 'port-side houses', right: 'starboard-side houses', both: 'houses on both sides' }

/**
 * What carrying on from here does, for the banner back on the route somewhere else. Further on (`thrown` given, the street between the place left and
 * here, see `thrownBetween`): the thrown street it skips, by side, and the stops not done that count as done (`newly`), "Carrying on from here skips
 * 680 m of port-side houses and 1 stop."; and the stops done after it that come up again (`back`), if any. Bundle drops are not among the stops, as
 * carrying on leaves every bundle as it was, but one not done that it leaves behind in the part in between is named (`bundles`, the name of each, or
 * null for one with none), as it is still to do back there: "Carrying on from here skips no houses and no stops (bundle drop M stays to do).", by
 * its name; two or more are counted. Earlier on (no `thrown`): what it does to the stops, as a skip back says it (the part in between is driven again).
 */
export function carryOnWords(thrown: Record<ThrownSide, number> | null, newly: number, back: number, bundles: readonly (string | null)[] = []): string {
  const again = back > 0 ? `${plural(back, 'stop', 'stops')} after it will come up again.` : ''
  if (!thrown) {
    const parts = [newly > 0 ? `${plural(newly, 'stop', 'stops')} before it will count as done` : '', back > 0 ? `${plural(back, 'stop', 'stops')} after it will come up again` : ''].filter(Boolean)
    return parts.length ? `If you carry on from here, ${parts.join(' and ')}.` : 'Carrying on from here changes no stops.'
  }
  const skipped = [
    ...(['left', 'right', 'both'] as const).filter((side) => thrown[side] >= THROWN_NONE_M).map((side) => `${streetLength(thrown[side])} of ${THROWN_WORDS[side]}`),
    ...(newly > 0 ? [plural(newly, 'stop', 'stops')] : []),
  ]
  const head = skipped.length ? `Carrying on from here skips ${listed(skipped)}` : 'Carrying on from here skips no houses and no stops'
  const left = bundles.length > 1 ? `${bundles.length} bundle drops in between stay to do` : bundles.length ? (bundles[0] ? `bundle drop ${bundles[0]} stays to do` : 'a bundle drop in between stays to do') : ''
  return [`${head}${left ? ` (${left})` : ''}.`, again].filter(Boolean).join(' ')
}
