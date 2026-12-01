import { describe, expect, it, vi } from 'vitest'
import { blocksToUsual, papersFilled, papersFor, parseQty, unusualBlocks, USUAL_BLOCK_PAPERS, usualBlock } from './routeEdit'
import { StopsTab } from './StopsTab'
import type { Route, Stop, StopType } from './types'
import { Segmented } from './ui'

/*
 * The Papers boxes of the Stops step, as `StopsTab` wires them, are played here too: nothing is mounted (the tests have no page), React's hooks are
 * played by the test, as in loadCard.test.ts, the tab is called as a plain function that keeps its state from one call to the next, and its controls
 * are used by calling their handlers. The address service is stood in for. The road and the addresses are made up.
 */
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], at: 0 }))
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  const slot = <T>(make: () => T): T => {
    const i = hooks.at++
    if (!(i in hooks.slots)) hooks.slots[i] = make()
    return hooks.slots[i] as T
  }
  return {
    ...actual,
    useState: <T>(init: T | (() => T)) => {
      const cell = slot(() => ({ value: typeof init === 'function' ? (init as () => T)() : init }))
      return [cell.value, (next: T | ((was: T) => T)) => (cell.value = typeof next === 'function' ? (next as (was: T) => T)(cell.value) : next)]
    },
    useRef: <T>(init: T) => slot(() => ({ current: init })),
    useMemo: <T>(make: () => T) => make(),
    useEffect: () => undefined,
  }
})
vi.mock('./usePhotos', () => ({ usePhotoIds: () => new Set<string>() }))
vi.mock('./geocode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./geocode')>()),
  lookupAddress: async (line: string) => ({ place: { lat: 51.002, lng: 0.0001, name: line, exact: true }, offM: 7, exact: true }),
}))

const stop = (id: string, type: StopType, qty?: number): Stop => ({ id, type, pathIdx: 0, lat: 0, lng: 0, ...(qty === undefined ? {} : { qty }) })

describe('the papers an apartment block usually gets', () => {
  it('is two', () => {
    expect(USUAL_BLOCK_PAPERS).toBe(2)
  })

  it('is what makes a block usual, and nothing else', () => {
    expect(usualBlock(stop('k', 'block', 2))).toBe(true)
    expect(usualBlock(stop('k', 'block', 3))).toBe(false)
    expect(usualBlock(stop('k', 'block', 1))).toBe(false)
    expect(usualBlock(stop('k', 'block'))).toBe(false)
    // A bundle drop with two papers is a bundle drop.
    expect(usualBlock(stop('b', 'bundle', 2))).toBe(false)
  })
})

describe('the Papers box when the kind of stop is changed', () => {
  it('starts at two for an apartment block chosen with the box empty', () => {
    for (const from of ['nothrow', 'bundle', 'request'] as const) {
      expect(papersFor(from, 'block', ''), from).toBe('2')
      expect(papersFor(from, 'block', '  '), from).toBe('2')
      expect(parseQty(papersFor(from, 'block', ''))).toBe(USUAL_BLOCK_PAPERS)
    }
  })

  it('keeps what was typed', () => {
    expect(papersFor('bundle', 'block', '12')).toBe('12')
    expect(papersFor('block', 'bundle', '12')).toBe('12')
    expect(papersFor('nothrow', 'bundle', '')).toBe('')
  })

  it('lets the two it filled in go again when another kind is chosen, as a bundle drop has a count of its own', () => {
    expect(papersFor('block', 'bundle', '2', true)).toBe('')
    expect(papersFor('block', 'nothrow', '2', true)).toBe('')
  })

  it('keeps a two that was typed, as it does any other count', () => {
    // (Before, any two went, so a bundle drop's two typed in, then Apartment Block and back, was emptied.)
    expect(papersFor('bundle', 'block', '2')).toBe('2')
    expect(papersFor('block', 'bundle', '2')).toBe('2')
    expect(papersFor('block', 'bundle', '2', false)).toBe('2')
  })

  it('knows whether what the box holds is the two it filled in', () => {
    expect(papersFilled('nothrow', 'block', '')).toBe(true)
    expect(papersFilled('bundle', 'block', '2')).toBe(false)
    expect(papersFilled('bundle', 'block', '12')).toBe(false)
    expect(papersFilled('block', 'bundle', '2', true)).toBe(false)
    expect(papersFilled('block', 'block', '2', true)).toBe(true)
    expect(papersFilled('block', 'block', '2', false)).toBe(false)
  })

  it('leaves it as it is when the kind does not change, so a block can still have no amount', () => {
    expect(papersFor('block', 'block', '')).toBe('')
    expect(papersFor('block', 'block', '2')).toBe('2')
  })
})

describe('setting every apartment block to two papers', () => {
  const route: Route = {
    points: [],
    sideChanges: [],
    stops: [stop('a', 'block', 2), stop('b', 'block', 6), stop('c', 'block'), stop('d', 'bundle', 6), stop('e', 'nothrow')],
  }

  it('finds the blocks with any other count, and those with none', () => {
    expect(unusualBlocks(route).map((s) => s.id)).toEqual(['b', 'c'])
  })

  it('sets only them, and nothing of any other stop', () => {
    const next = blocksToUsual(route)
    expect(next.stops.map((s) => s.qty)).toEqual([2, 2, 2, 6, undefined])
    expect(next.stops[0]).toBe(route.stops[0])
    expect(next.stops[3]).toBe(route.stops[3])
    expect(unusualBlocks(next)).toEqual([])
  })

  it('gives the same route when there is nothing to change', () => {
    const done = blocksToUsual(route)
    expect(blocksToUsual(done)).toBe(done)
  })
})

describe('the Papers boxes of the Stops step, as the kind of stop is changed', () => {
  const road: Route = {
    points: Array.from({ length: 6 }, (_, i) => ({ lat: 51 + i * 0.001, lng: 0 })),
    sideChanges: [{ idx: 0, side: 'both' }],
    stops: [],
  }
  type El = { type?: unknown; props: Record<string, unknown> & { children?: unknown } }
  function find(node: unknown, test: (n: El) => boolean, found: El[] = []): El[] {
    if (Array.isArray(node)) {
      for (const kid of node) find(kid, test, found)
      return found
    }
    if (!node || typeof node !== 'object' || !('props' in node)) return found
    const el = node as El
    if (test(el)) found.push(el)
    find(el.props.children, test, found)
    return found
  }
  const words = (node: unknown): string => {
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(words).join('')
    return node && typeof node === 'object' && 'props' in node ? words((node as El).props.children) : ''
  }

  /** The Stops step on the made-up road, with the box for placing a stop on the map kept as Setup keeps it. */
  function tab() {
    hooks.slots = []
    const box = { type: 'nothrow' as StopType, qty: '', filled: false }
    const noop = () => undefined
    const draw = () => {
      hooks.at = 0
      return StopsTab({
        route: road,
        type: box.type,
        onType: (t) => (box.type = t),
        qty: box.qty,
        qtyFilled: box.filled,
        onQty: (q, filled = false) => {
          box.qty = q
          box.filled = filled
        },
        note: '',
        onNote: noop,
        label: '',
        onLabel: noop,
        address: '',
        onAddress: noop,
        placing: false,
        onPlacing: noop,
        canMark: false,
        onMarkHere: noop,
        onAdd: () => '',
        onPickSide: noop,
        onEdit: noop,
        onRemove: noop,
        onFocus: noop,
        onNotice: noop,
        onBack: noop,
        onNext: noop,
      })
    }
    const one = (test: (n: El) => boolean) => {
      const [el] = find(draw(), test)
      if (!el) throw new Error('Not there')
      return el
    }
    return {
      box,
      choose: (t: StopType) => (one((n) => n.type === Segmented && n.props.label === 'Type of stop').props.onChange as (t: StopType) => void)(t),
      /** Types in the box for placing a stop on the map. */
      type: (value: string) => (one((n) => n.type === 'input' && n.props.placeholder === 'How many').props.onChange as (e: unknown) => void)({ target: { value } }),
      async lookUp(line: string) {
        ;(one((n) => n.type === 'textarea').props.onChange as (e: unknown) => void)({ target: { value: line } })
        await (one((n) => n.type === 'button' && words(n).includes('Look Up')).props.onClick as () => Promise<void>)()
      },
      /** The Papers box of an address looked up, and typing in it. */
      row: (line: string) => one((n) => n.type === 'input' && n.props['aria-label'] === `Papers for ${line}`),
      typeRow: (line: string, value: string) => (one((n) => n.type === 'input' && n.props['aria-label'] === `Papers for ${line}`).props.onChange as (e: unknown) => void)({ target: { value } }),
    }
  }

  it('keeps a two typed for a bundle drop through Apartment Block and back, and takes out only the two it filled in', () => {
    // (Before, the typed two was emptied too.)
    const t = tab()
    t.choose('bundle')
    t.type('2')
    t.choose('block')
    t.choose('bundle')
    expect(t.box.qty).toBe('2')
    // Filled in for a block chosen with the box empty, the two goes again with another kind.
    t.type('')
    t.choose('block')
    expect(t.box).toMatchObject({ qty: '2', filled: true })
    t.choose('request')
    expect(t.box.qty).toBe('')
    // And once it has been typed over with a two of the driver's own, it stays.
    t.choose('block')
    t.type('2')
    t.choose('bundle')
    expect(t.box.qty).toBe('2')
  })

  it('does the same in the box of each address looked up', async () => {
    const t = tab()
    t.choose('bundle')
    await t.lookUp('1 Made Up Road')
    t.typeRow('1 Made Up Road', '2')
    t.choose('block')
    t.choose('bundle')
    expect(t.row('1 Made Up Road').props.value).toBe('2')
    // Looked up for a block, each box starts at the two it fills in, which goes again with another kind.
    const u = tab()
    u.choose('block')
    await u.lookUp('2 Made Up Road')
    expect(u.row('2 Made Up Road').props.value).toBe('2')
    u.choose('bundle')
    expect(u.row('2 Made Up Road').props.value).toBe('')
  })
})
