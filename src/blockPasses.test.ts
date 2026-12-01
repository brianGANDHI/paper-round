import { describe, expect, it } from 'vitest'
import { blockOthers, blocksUpBehind, keptBefore, passedBlocks, roundDone, settleBlocks, settledByBlocks } from './blockPasses'
import { restartedRound, restartEffect, savedRound } from './bundleFlow'
import { reconcile } from './bundles'
import type { Occurrence } from './geo'
import { normalizeLibrary } from './library'
import { continueFrom } from './resume'
import type { RoundState, Stop, StopType } from './types'

const stop = (id: string, type: StopType): Stop => ({ id, type, pathIdx: 0, lat: 0, lng: 0, qty: 2 })
/** The passes of a stop, at these distances along the route, keyed as `occurrences` keys them. */
const passes = (s: Stop, ...at: number[]): Occurrence[] => at.map((m, i) => ({ key: i === 0 ? s.id : `${s.id}#${i + 1}`, stop: s, idx: 0, at: m, off: 5 }))

// A street driven three times with an apartment block on it, another block passed once, a no-throw house passed twice and a bundle drop passed twice.
const K = stop('K', 'block')
const L = stop('L', 'block')
const H = stop('H', 'nothrow')
const B = stop('B', 'bundle')
const occs: Occurrence[] = [...passes(K, 100, 1100, 2100), ...passes(L, 500), ...passes(H, 200, 1200), ...passes(B, 300, 1300)].sort((a, b) => a.at - b.at)

describe('an apartment block driven past', () => {
  it('is a pass of a block that came up as an alert, among those a fix counts done', () => {
    const done = occs.filter((o) => ['K', 'H', 'B', 'L'].includes(o.key))
    expect(passedBlocks(done, new Set(['K', 'H', 'B', 'L']))).toEqual(['K', 'L'])
  })

  it('is not a pass that never came up: one left behind the car by a change of side over a turn round', () => {
    const done = occs.filter((o) => o.key === 'K' || o.key === 'L')
    expect(passedBlocks(done, new Set(['L']))).toEqual(['L'])
    expect(passedBlocks(done, new Set())).toEqual([])
  })

  it('settles every other pass of its block, before or after it, and nothing of any other stop', () => {
    expect(blockOthers(occs, ['K'])).toEqual(['K#2', 'K#3'])
    expect(blockOthers(occs, ['K#2'])).toEqual(['K', 'K#3'])
    expect(blockOthers(occs, ['L'])).toEqual([])
    expect(blockOthers(occs, [])).toEqual([])
    // Not a house's, nor a bundle's: a bundle's passes are settled by its drop (see `markDropped`).
    expect(blockOthers(occs, ['H', 'B'])).toEqual([])
  })

  it('settles its other passes for as long as it is among the stops done, and no longer', () => {
    const round: RoundState = { handledStopIds: ['K'], passedBlocks: ['K'] }
    expect(settledByBlocks(round, occs)).toEqual(['K#2', 'K#3'])
    expect(roundDone(round, occs)).toEqual(new Set(['K', 'K#2', 'K#3']))
    // A pass kept but no longer done (as a restart before it leaves it) settles nothing.
    expect(settledByBlocks({ handledStopIds: [], passedBlocks: ['K'] }, occs)).toEqual([])
    expect(roundDone({ handledStopIds: ['H'] }, occs)).toEqual(new Set(['H']))
  })

  it('counts a block whose alert is still up, with the car on past it, as driven past by a restart from where the car is', () => {
    const radius = { bundle: 40, nothrow: 40, request: 40, block: 40 }
    const up = occs.filter((o) => ['K#2', 'L', 'H#2', 'B#2'].includes(o.key))
    // The car 20 m past the second pass of K: that pass ends before the spot, less the slack of 15 m, and so does L, long behind.
    expect(blocksUpBehind(up, 1120, 15, radius)).toEqual(['L', 'K#2'])
    // 10 m past it, the pass still counts as ahead after the restart, which keeps its alert up: it is not counted.
    expect(blocksUpBehind(up, 1110, 15, radius)).toEqual(['L'])
    // A block met by where the driver is has no place along the route to be behind the car at.
    const far = { ...passes(stop('F', 'block'), 900)[0], off: 120 }
    expect(blocksUpBehind([far], 1120, 15, radius)).toEqual([])
  })

  it('counts a pass driven past while the round waited as passed by a restart only when it is before the spot', () => {
    const kept = new Set(['K#2', 'L'])
    // From 1,200 m both are written off, so both count; from 600 m the second pass of K is still to come, and comes up again as it would.
    expect(keptBefore(occs, kept, 1200, 15)).toEqual(['L', 'K#2'])
    expect(keptBefore(occs, kept, 600, 15)).toEqual(['L'])
    // Within the slack before the spot, the restart counts it as still ahead.
    expect(keptBefore(occs, kept, 1110, 15)).toEqual(['L'])
    expect(keptBefore(occs, new Set(), 1200, 15)).toEqual([])
  })

  it('counts a pass that starts to alert after a change of side as done, so the block does not come up again', () => {
    // The third pass did not alert when the first was driven past, so it was not saved as done; it is all the same.
    const round: RoundState = { handledStopIds: ['K', 'K#2'], passedBlocks: ['K'] }
    expect(roundDone(round, occs).has('K#3')).toBe(true)
  })
})

describe('the round kept with the blocks driven past', () => {
  it('keeps them through a save, adding those just driven past, and only while they are among the stops done', () => {
    const first = savedRound({ handledStopIds: [] }, ['K', 'K#2', 'K#3'], 200, 0, [], ['K'])
    expect(first.passedBlocks).toEqual(['K'])
    const next = savedRound(first, ['K', 'K#2', 'K#3', 'H'], 300, 0)
    expect(next.passedBlocks).toEqual(['K'])
    expect(reconcile({ handledStopIds: ['L'], passedBlocks: ['K', 'L', 'L', 3 as unknown as string] }).passedBlocks).toEqual(['L'])
    expect('passedBlocks' in reconcile({ handledStopIds: ['L'], passedBlocks: ['K'] })).toBe(false)
  })

  it('is read back from what is stored, kept only while among the stops done', () => {
    const lib = normalizeLibrary({
      routes: [{ id: 'r', name: 'R', route: { points: [], sideChanges: [], stops: [] }, round: { handledStopIds: ['K', 'K#2'], passedBlocks: ['K', 'X', 7] }, updatedAt: 0 }],
      activeId: 'r',
    })
    expect(lib?.routes[0].round.passedBlocks).toEqual(['K'])
  })

  it('keeps a block driven past before a skip forward thrown: its later passes stay done', () => {
    const round: RoundState = { handledStopIds: ['K', 'K#2', 'K#3'], passedBlocks: ['K'], furthest: 200 }
    const skipped = restartedRound(round, occs, 700, 15)
    expect(skipped.passedBlocks).toEqual(['K'])
    expect(new Set(skipped.handledStopIds)).toEqual(new Set(['K', 'H', 'B', 'L', 'K#2', 'K#3']))
    // And what the question before the skip says agrees: nothing comes up again.
    expect(restartEffect(round, occs, roundDone(round, occs), 700, 15).back).toBe(0)
  })

  it('keeps it so through a carry-on from where the driver came back onto the route', () => {
    const round: RoundState = { handledStopIds: ['K', 'K#2', 'K#3'], passedBlocks: ['K'] }
    const carried = restartedRound(round, occs, 1150, 15, false, true)
    expect(carried.handledStopIds).toContain('K#3')
    expect(carried.passedBlocks).toEqual(['K'])
  })

  it('forgets one driven past after the spot skipped back to: every pass of it comes up again', () => {
    const round: RoundState = { handledStopIds: ['K', 'K#2', 'K#3', 'H'], passedBlocks: ['K'], furthest: 250 }
    const back = restartedRound(round, occs, 50, 15)
    expect(back.passedBlocks).toBeUndefined()
    expect(back.handledStopIds).toEqual([])
  })

  it('silences nothing for a block the spot counts done without it being driven past', () => {
    // Skipped past its first pass, it was never seen: the later passes still alert.
    const skipped = restartedRound({ handledStopIds: [] }, occs, 700, 15)
    expect(skipped.handledStopIds).toContain('K')
    expect(skipped.handledStopIds).not.toContain('K#2')
    expect(skipped.passedBlocks).toBeUndefined()
  })

  it('starts afresh with none', () => {
    const round: RoundState = { handledStopIds: ['K', 'K#2', 'K#3'], passedBlocks: ['K'] }
    expect(restartedRound(round, occs, 0, 15)).toEqual({ handledStopIds: [] })
    expect(restartedRound(round, occs, 700, 15, true).passedBlocks).toBeUndefined()
  })

  it('leaves a round with nothing to settle as it is', () => {
    const round: RoundState = { handledStopIds: ['K'] }
    expect(settleBlocks(round, occs)).toBe(round)
  })
})

describe('where a round with a block driven past carries on from', () => {
  it('goes by the pass driven past, not the later passes it settled, which say nothing of where the car is', () => {
    const round: RoundState = { handledStopIds: ['K', 'K#2', 'K#3'], passedBlocks: ['K'] }
    expect(continueFrom(round, occs, roundDone(round, occs))).toBe(100)
    // Without that it would carry on from the third pass, 2 km on.
    const unmarked: RoundState = { handledStopIds: ['K', 'K#2', 'K#3'] }
    expect(continueFrom(unmarked, occs, new Set(unmarked.handledStopIds))).toBe(2100)
  })
})
