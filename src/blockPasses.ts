import { byPosition, type Occurrence } from './geo'
import type { RoundState, StopType } from './types'

/*
 * An apartment block is told of only until it has been driven past once on a side thrown: on a street whose side it is on is thrown on more
 * than one pass, the papers are thrown on the first of them, and an alert on every pass after that is only clutter. So a pass of a block that
 * came up and was really driven past (on the route, or in its zone for one met by where the driver is) settles every other pass of it, as a
 * drop settles every pass of a bundle (see `markDropped` in bundles.ts). The pass is kept with the round (`RoundState.passedBlocks`), so a
 * reload, *Continue Round*, a skip and a carry-on keep its other passes done, while it stays among the stops done. A pass written off without
 * being driven (by a skip, a start part way, a carry-on, a spell off the route, or a change of side that leaves it behind the car) settles
 * nothing, and nor does backing away from one before reaching it: the block has not been seen, so its next pass still alerts. One that was
 * driven past with its alert up does settle them, though it is written off: as gone by on leaving the route just past it, or by a carry-on (or a
 * skip) past it after it was driven past back on the route somewhere else, or being taken back from there, or before the round asked (see
 * `waitPassed` in Round.tsx and `keptBefore`), its alert gone or, for a carry-on, still up (see `blocksUpBehind`). Kept apart from the round screen
 * so it can be tested.
 */

/**
 * The keys of the passes among `goneBy` (the stops a fix counts as done, see `doneNow` in turnHold.ts: driven past on the route, or in the zone
 * of one met by where the driver is) that are of apartment blocks and came up as alerts (`cameUp`, the keys of the alerts that came up). A pass
 * put by over a turn round that a change of side left behind the car never came up, so it is not among them.
 */
export const passedBlocks = (goneBy: readonly Pick<Occurrence, 'key' | 'stop'>[], cameUp: ReadonlySet<string>): string[] =>
  goneBy.filter((o) => o.stop.type === 'block' && cameUp.has(o.key)).map((o) => o.key)

/**
 * The keys of the passes of apartment blocks among the alerts up (`up`) that a restart from `metres` along the route writes off, as they end more
 * than `slack` before it (see `handledForResume` in resume.ts): the car has gone on past them with their alerts up, which wait to go until it is out
 * of their zones. Carrying on from where the driver came back onto the route counts them as driven past. Not one met by where the driver is (see
 * `byPosition`), as its place along the route says nothing of where the car is; nor one within `slack` of the spot, which the restart counts as
 * still ahead, not done: carrying on keeps its alert up, and it is driven past as the car goes on (see `restartAt` in Round.tsx).
 */
export const blocksUpBehind = (
  up: readonly Pick<Occurrence, 'key' | 'stop' | 'at' | 'off' | 'placed'>[],
  metres: number,
  slack: number,
  radius: Record<StopType, number>,
): string[] => up.filter((o) => o.stop.type === 'block' && !byPosition(o, radius) && o.at < metres - slack).map((o) => o.key)

/**
 * The keys among `kept` (passes of apartment blocks driven past with their alerts up while the round waited for the driver, see `waitPassed` in
 * Round.tsx) whose passes a restart from `metres` along the route writes off, as they end more than `slack` before it (see `handledForResume` in
 * resume.ts): carrying on, or skipping, from there counts them as driven past. One at or after the spot is still to come, and comes up again as it
 * would, so it is not among them. `occs` are the passes the round alerts for, in which each kept key is looked up.
 */
export const keptBefore = (occs: readonly Pick<Occurrence, 'key' | 'at'>[], kept: ReadonlySet<string>, metres: number, slack: number): string[] =>
  kept.size ? occs.filter((o) => kept.has(o.key) && o.at < metres - slack).map((o) => o.key) : []

/**
 * The keys of the other passes, among `occs`, of the blocks whose passes are `passed`: the passes a block driven past settles. The passes given
 * are not among them. None when nothing is passed, or for a block the route goes by once.
 */
export function blockOthers(occs: readonly Pick<Occurrence, 'key' | 'stop'>[], passed: readonly string[]): string[] {
  if (!passed.length) return []
  const keys = new Set(passed)
  const stops = new Set(occs.filter((o) => keys.has(o.key) && o.stop.type === 'block').map((o) => o.stop.id))
  return occs.filter((o) => stops.has(o.stop.id) && !keys.has(o.key)).map((o) => o.key)
}

/**
 * The keys of the passes the blocks driven past in this round settle (see `blockOthers`), by the passes kept with it (`passedBlocks`) that are
 * still among the stops done: those to count as done though the car has not driven them. Empty with none kept.
 */
export function settledByBlocks(round: Pick<RoundState, 'handledStopIds' | 'passedBlocks'>, occs: readonly Pick<Occurrence, 'key' | 'stop'>[]): string[] {
  if (!round.passedBlocks?.length) return []
  const done = new Set(round.handledStopIds)
  return blockOthers(
    occs,
    round.passedBlocks.filter((k) => done.has(k)),
  )
}

/**
 * The keys of the stops done in a round, as a set: those kept with it, and every pass a block driven past settles (see `settledByBlocks`),
 * among `occs`. So a pass of such a block that starts to alert part way through the round, after a change of side, is done already, and the
 * block does not come up again.
 */
export function roundDone(round: Pick<RoundState, 'handledStopIds' | 'passedBlocks'>, occs: readonly Pick<Occurrence, 'key' | 'stop'>[]): Set<string> {
  const settled = settledByBlocks(round, occs)
  return new Set(settled.length ? [...round.handledStopIds, ...settled] : round.handledStopIds)
}

/**
 * The round with every pass settled by a block driven past (see `settledByBlocks`) among the stops done. Use it when the stops done have been
 * rebuilt by a restart, a skip or a carry-on, which count the passes before a spot as done and the rest as not: a block driven past before the
 * spot stays thrown, so its later passes do not come up again. One driven past after the spot is no longer among the stops done, so it is
 * forgotten (see `reconcile`) and every pass of it comes up again. A new round is returned; the same one when nothing changes.
 */
export function settleBlocks(round: RoundState, occs: readonly Pick<Occurrence, 'key' | 'stop'>[]): RoundState {
  const done = new Set(round.handledStopIds)
  const more = settledByBlocks(round, occs).filter((k) => !done.has(k))
  return more.length ? { ...round, handledStopIds: [...round.handledStopIds, ...more] } : round
}
