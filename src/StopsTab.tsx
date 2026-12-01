import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { addedOffRouteNote } from './addedStops'
import { onlyInTransit, quietable, quietHouseIds, quietNote, quietReachFor, quietText, sideGuessed, stopOffRoute, stopQuietReasons, stopRoadSides, unthrownBlockIds, type RoadSide } from './alerts'
import { BundleOrderEditor } from './BundleOrderEditor'
import { setupBundles } from './bundles'
import { STOP_COLOR } from './colors'
import { occurrences } from './geo'
import { lookupAddress, shortPlaceName, type Match } from './geocode'
import { Icon } from './Icon'
import {
  cleanAddress,
  cleanLabel,
  cleanNote,
  formatDistance,
  hasPapers,
  MAX_ADDRESS,
  MAX_LABEL,
  MAX_NOTE,
  papersFilled,
  papersFor,
  parseQty,
  qtyProblem,
  stopAt,
  stopDetail,
  stopIncomplete,
  stopName,
  stopWhere,
  unusualBlocks,
  USUAL_BLOCK_PAPERS,
} from './routeEdit'
import { PhotoDialog } from './PhotoDialog'
import { StopDialog } from './StopDialog'
import { loadAlertDistance } from './storage'
import { Empty, Segmented } from './ui'
import { usePhotoIds } from './usePhotos'
import type { Pt, Route, Stop, StopType } from './types'
import './block.css'

/** Matches closer than this to the route are ticked automatically. */
const AUTO_SELECT_M = 120

const TYPE_OPTIONS: { value: StopType; label: string }[] = [
  { value: 'nothrow', label: 'No-Throw' },
  { value: 'bundle', label: 'Bundle Drop' },
  { value: 'request', label: 'Special Request' },
  { value: 'block', label: 'Apartment Block' },
]

/** What each kind of stop is called when it is counted: "Add 2 Bundle Drops". */
const NOUN: Record<StopType, string> = { nothrow: 'No-Throw House', bundle: 'Bundle Drop', request: 'Special Request', block: 'Apartment Block' }

interface Row {
  line: string
  status: 'waiting' | 'looking' | 'found' | 'none' | 'error'
  match?: Match
  selected: boolean
  /** What it is called, how many papers a bundle drop gets or are thrown at an apartment block and what a special request says, as typed. The address is the line that was looked up. */
  name: string
  qty: string
  /** Whether `qty` is the two filled in for an apartment block, not typed in since (see `papersFor`): only that two goes when another kind is chosen. */
  filled?: boolean
  note: string
}

interface Props {
  route: Route
  type: StopType
  onType: (t: StopType) => void
  /** What the Papers box for placing a stop on the map holds, and whether that is the two filled in for an apartment block, not typed in since (see `papersFor`). */
  qty: string
  qtyFilled?: boolean
  /** The Papers box changed: typed in (`filled` left out), or filled in or emptied by a change of kind. */
  onQty: (q: string, filled?: boolean) => void
  note: string
  onNote: (n: string) => void
  label: string
  onLabel: (l: string) => void
  address: string
  onAddress: (a: string) => void
  placing: boolean
  onPlacing: (on: boolean) => void
  canMark: boolean
  onMarkHere: () => void
  /** Adds the stops, and says what to tell the driver about any whose side of the road couldn't be told, and any apartment block on no side thrown. */
  onAdd: (stops: Stop[]) => string
  onPickSide: (id: string) => void
  /** A stop's name, address, papers and note changed. Anything left out is taken off the stop. */
  onEdit: (id: string, change: { label?: string; address?: string; qty?: number; note?: string }) => void
  onRemove: (id: string) => void
  onFocus: (p: Pt) => void
  onNotice: (message: string | null) => void
  /** Sets every apartment block to the usual two papers, once the driver has said yes to it (see `blocksToUsual`). Left out, the button for it isn't shown. */
  onBlocksToUsual?: () => void
  /** The order the driver drops the bundles in (stop ids), and a change to it: set under the list of stops, once there are two or more. Left out, the order isn't shown. */
  bundleOrder?: readonly string[]
  onBundleOrder?: (order: string[]) => void
  onBack: () => void
  /** On to naming parts of the route, the last step. */
  onNext: () => void
}

const SIDE_WORD: Record<RoadSide, string> = { left: 'Port', right: 'Starboard' }

/** The side of the road a stop is on for each pass: "Port", "Port, then Starboard" on a street driven both ways. */
function sidesText(sides: (RoadSide | null)[]): string {
  if (sides.every((x) => x === null)) return 'side not known'
  return sides.map((x) => (x ? SIDE_WORD[x] : '?')).join(', then ')
}

function describe(r: Row): string {
  switch (r.status) {
    case 'waiting':
      return 'Waiting...'
    case 'looking':
      return 'Looking up...'
    case 'none':
      return 'Not found. Check the spelling, add the town or postcode, or place it by tapping the map.'
    case 'error':
      return 'Could not reach the address service. Lookups need an internet connection.'
    case 'found': {
      const m = r.match!
      const notes = [`${formatDistance(m.offM)} from your route`]
      if (!m.exact) notes.push('only the street or area was found, so the position is approximate')
      else if (m.offM > AUTO_SELECT_M) notes.push('far from your route, check it is the right place')
      return `${shortPlaceName(m.place.name)}. ${notes.join('; ')}.`
    }
  }
}

function tone(r: Row): string {
  if (r.status === 'none' || r.status === 'error') return 'bad'
  if (r.status === 'found' && (!r.match!.exact || r.match!.offM > AUTO_SELECT_M)) return 'warn'
  return ''
}

export function StopsTab(p: Props) {
  const [text, setText] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [busy, setBusy] = useState(false)
  /** The stop whose name, address and papers are being changed. */
  const [editing, setEditing] = useState<string | null>(null)
  /** The stop whose photo is up. */
  const [picturing, setPicturing] = useState<string | null>(null)
  const photoIds = usePhotoIds()
  const abort = useRef<AbortController | null>(null)
  const isBundle = p.type === 'bundle'
  const isBlock = p.type === 'block'
  const isRequest = p.type === 'request'
  // A bundle drop and an apartment block both have a number of papers.
  const counted = hasPapers(p.type)
  // The distance from the route at which a no-throw house is met by where the driver is and not along the route, so is never quiet: it goes with the alert distance, which is set on the round.
  const [reachM] = useState(() => quietReachFor(loadAlertDistance()))
  // A stop on a road driven twice is passed on more than one side, so the list shows each.
  const occs = useMemo(() => occurrences(p.route), [p.route])
  // What the list says of each stop, worked out once per route and not on every keystroke in the boxes above it: the side
  // on each pass, whether a no-throw house alerts on each, and whether it is off the route.
  const listed = useMemo(
    () =>
      new Map(
        p.route.stops.map((s) => {
          const guessed = sideGuessed(p.route, occs, s.id)
          return [
            s.id,
            {
              // A no-throw house on the line of the road alerts as if it were on the side thrown, but the map can't say which side it is on:
              // the list says so, and asks for a side, on a Port or Starboard stretch as on Both, instead of showing the side thrown as its own.
              sides: stopRoadSides(p.route, occs, s.id).map((side, i) => (guessed[i] ? null : side)),
              reasons: stopQuietReasons(p.route, occs, s.id, reachM),
              // Nothing is thrown where it is only transit, so a no-throw house there never alerts and needs no side, and an apartment block
              // there alerts once, on its first pass, and is flagged for that, not for its side.
              transitOnly: quietable(s.type) && onlyInTransit(p.route, occs, s.id, reachM),
              // A stop off the route is told so, with how far off it is.
              off: stopOffRoute(occs, s.id),
              offM: occs.find((o) => o.stop.id === s.id)?.off ?? 0,
              // One further than the reach is met by where the driver is, at the alert distance in use: it has no side of the route's
              // to be on, and its alert comes up when you are near it. One within it, even more than 60 m out, is met along the route,
              // and has the side its alert shows (and that keeps a no-throw house quiet or not) to set.
              far: occs.some((o) => o.stop.id === s.id && o.off > reachM),
            },
          ]
        }),
      ),
    [p.route, occs, reachM],
  )
  // The no-throw houses that never alert, as they are in transit or on the side that isn't thrown, and the apartment blocks on no side
  // thrown, which alert on their first pass anyway.
  const quietCount = useMemo(() => quietHouseIds(p.route, occs, reachM).size, [p.route, occs, reachM])
  const unthrownCount = useMemo(() => unthrownBlockIds(p.route, occs, reachM).size, [p.route, occs, reachM])
  // The apartment blocks that do not have the usual two papers, for the button that sets them all to it.
  const unusual = unusualBlocks(p.route).length
  // The bundle drops, each once in the order the route first reaches it, for putting them in the order they are delivered.
  const bundles = useMemo(() => setupBundles(occs), [occs])
  const noun = NOUN[p.type]

  // Leaving the tab mid-lookup must not keep calling the address service.
  useEffect(() => () => abort.current?.abort(), [])

  if (p.route.points.length < 2) {
    return (
      <Empty
        icon={<Icon name="pin" size={26} />}
        title="Draw Your Route First"
        action={
          <button className="btn primary" onClick={p.onBack}>
            Go to Route
          </button>
        }
      >
        Stops are matched to your route, so it needs to be on the map before you add them.
      </Empty>
    )
  }

  const patch = (i: number, change: Partial<Row>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...change } : r)))

  const lookup = async () => {
    const lines = [...new Set(text.split('\n').map((l) => l.trim()).filter(Boolean))]
    if (!lines.length) return
    p.onNotice(null)
    const ctl = new AbortController()
    abort.current = ctl
    setBusy(true)
    // An apartment block starts at the usual two papers, as nearly every one gets: the box can be changed, or emptied for no amount.
    setRows(lines.map((line) => ({ line, status: 'waiting', selected: false, name: '', qty: isBlock ? String(USUAL_BLOCK_PAPERS) : '', filled: isBlock, note: '' })))
    for (let i = 0; i < lines.length; i++) {
      if (ctl.signal.aborted) break
      patch(i, { status: 'looking' })
      try {
        const match = await lookupAddress(lines[i], p.route, ctl.signal)
        patch(i, match ? { status: 'found', match, selected: match.exact && match.offM <= AUTO_SELECT_M } : { status: 'none' })
      } catch {
        if (ctl.signal.aborted) break
        patch(i, { status: 'error' })
      }
    }
    setBusy(false)
  }

  /**
   * Another kind of stop is chosen: an apartment block chosen with the Papers box empty starts at the usual two, and that two goes again when
   * another kind is chosen, unless it has been typed in since (see `papersFor`), in the box for placing one on the map and in the box of each
   * address looked up.
   */
  const chooseType = (t: StopType) => {
    const papers = papersFor(p.type, t, p.qty, p.qtyFilled)
    const filled = papersFilled(p.type, t, p.qty, p.qtyFilled)
    if (papers !== p.qty || filled !== !!p.qtyFilled) p.onQty(papers, filled)
    setRows((rs) => rs.map((r) => ({ ...r, qty: papersFor(p.type, t, r.qty, r.filled), filled: papersFilled(p.type, t, r.qty, r.filled) })))
    p.onType(t)
  }

  const cancel = () => {
    abort.current?.abort()
    setBusy(false)
    setRows((rs) => rs.filter((r) => r.status !== 'waiting' && r.status !== 'looking'))
  }

  const chosen = rows.filter((r) => r.selected && r.match)
  const finished = rows.filter((r) => r.status !== 'waiting' && r.status !== 'looking').length
  // A stop is added with the name (and papers) typed beside it, and the address that was looked up.
  const badQty = counted && chosen.some((r) => qtyProblem(r.qty))
  const editingStop = editing ? p.route.stops.find((s) => s.id === editing) : undefined
  const picturingStop = picturing ? p.route.stops.find((s) => s.id === picturing) : undefined

  const addChosen = () => {
    const hits = chosen.flatMap((r) => {
      const hit = stopAt(p.route, r.match!.place, p.type, {
        label: isRequest ? undefined : cleanLabel(r.name),
        address: cleanAddress(r.line),
        qty: counted ? parseQty(r.qty) : undefined,
        note: isRequest ? cleanNote(r.note) : undefined,
      })
      return hit ? [hit] : []
    })
    const stops = hits.map((h) => h.stop)
    // Stops a long way from the route are added as they are, and the note says how they alert: by where you are beyond the reach, as you
    // drive past nearer than that (not of a house that is quiet all the same, as it never alerts).
    const note = [p.onAdd(stops), addedOffRouteNote(p.route, hits, reachM)].filter(Boolean).join(' ')
    const added = new Set(chosen.map((r) => r.line))
    setRows((rs) => rs.filter((r) => !added.has(r.line)))
    setText((t) => t.split('\n').filter((l) => !added.has(l.trim())).join('\n'))
    p.onNotice(`Added ${stops.length} ${noun.toLowerCase()}${stops.length === 1 ? '' : 's'}.${note ? ` ${note}` : ''}`)
  }

  return (
    <>
      <div className="stop-types">
        <Segmented label="Type of stop" value={p.type} options={TYPE_OPTIONS} onChange={chooseType} />
      </div>

      <div className="section-label">Add by address</div>
      <div className="group">
        <textarea
          className="textarea"
          aria-label="Addresses, one per line"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'12 Oak Road, Lewes\n14 Oak Road, Lewes'}
          autoCapitalize="words"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>
      <p className="footnote">
        One address per line. Include the town or postcode for the best match.{' '}
        {isBundle
          ? 'Once one is found, give it a business name and the number of papers it gets: the alert shows both, with the address under the name.'
          : isBlock
            ? 'Once one is found, add how many papers to throw there, and a name if you like: the alert shows the count and which side of the road it is on, with the address under the name.'
            : isRequest
              ? 'Once one is found, add a note saying what to do, such as Blue gate, deliver by hand: the alert shows the note, with the house number beside it.'
              : 'Once one is found you can give it a name too: the alert shows it, with the address under it.'}
      </p>

      {busy ? (
        <div className="group">
          <div className="row">
            <span className="spinner" />
            <div className="grow">
              <div className="title">
                Looking up {Math.min(finished + 1, rows.length)} of {rows.length}
              </div>
            </div>
            <button className="btn plain small" onClick={cancel}>
              Stop
            </button>
          </div>
        </div>
      ) : (
        <button className="btn primary block" disabled={!text.trim()} onClick={lookup}>
          Look Up Addresses
        </button>
      )}

      {rows.length > 0 && (
        <>
          <ul className="group">
            {rows.map((r, i) => (
              <li className="row" key={r.line}>
                <input
                  type="checkbox"
                  className="check"
                  checked={r.selected}
                  disabled={r.status !== 'found'}
                  onChange={() => patch(i, { selected: !r.selected })}
                  aria-label={`Add ${r.line}`}
                />
                <div className="grow">
                  <div className="title">{r.line}</div>
                  <div className={`sub ${tone(r)}`}>{describe(r)}</div>
                  {r.status === 'found' && (
                    <div className="row-fields">
                      {isRequest ? (
                        <input
                          className="mini-input name"
                          value={r.note}
                          maxLength={MAX_NOTE}
                          placeholder="Note, e.g. Blue gate, deliver by hand"
                          aria-label={`Note for ${r.line}`}
                          enterKeyHint="done"
                          autoCapitalize="sentences"
                          autoCorrect="on"
                          onChange={(e) => patch(i, { note: e.target.value })}
                        />
                      ) : (
                        <input
                          className="mini-input name"
                          value={r.name}
                          maxLength={MAX_LABEL}
                          placeholder={isBundle ? 'Business name' : 'Name (optional)'}
                          aria-label={`${isBundle ? 'Business name' : 'Name'} for ${r.line}`}
                          enterKeyHint={isBundle ? 'next' : 'done'}
                          autoCapitalize="words"
                          autoCorrect="off"
                          spellCheck={false}
                          onChange={(e) => patch(i, { name: e.target.value })}
                        />
                      )}
                      {counted && (
                        <input
                          className="mini-input qty"
                          value={r.qty}
                          inputMode="numeric"
                          pattern="[0-9]*"
                          placeholder="Papers"
                          aria-label={`Papers for ${r.line}`}
                          aria-invalid={!!qtyProblem(r.qty)}
                          enterKeyHint="done"
                          onChange={(e) => patch(i, { qty: e.target.value, filled: false })}
                        />
                      )}
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {badQty && <p className="footnote bad">Papers must be a whole number from 1 to 9999.</p>}
          <button className="btn primary block" disabled={!chosen.length || badQty} onClick={addChosen}>
            Add {chosen.length} {noun}
            {chosen.length === 1 ? '' : 's'}
          </button>
        </>
      )}

      <div className="section-label">Or place it on the map</div>
      <div className="group">
        {!isRequest && (
          <label className="row field">
            <span className="title">{isBundle ? 'Business name' : 'Name'}</span>
            <input
              value={p.label}
              maxLength={MAX_LABEL}
              onChange={(e) => p.onLabel(e.target.value)}
              placeholder={isBundle ? "e.g. Joe's Cafe" : isBlock ? 'e.g. Lakeside Apartments' : 'Optional'}
              autoCapitalize="words"
              autoCorrect="off"
              spellCheck={false}
            />
          </label>
        )}
        <label className="row field">
          <span className="title">Address</span>
          <input
            value={p.address}
            maxLength={MAX_ADDRESS}
            onChange={(e) => p.onAddress(e.target.value)}
            placeholder="Optional, e.g. 12 Oak Road"
            autoCapitalize="words"
            autoCorrect="off"
            spellCheck={false}
          />
        </label>
        {isRequest && (
          <label className="row field">
            <span className="title">Note</span>
            <input
              value={p.note}
              maxLength={MAX_NOTE}
              onChange={(e) => p.onNote(e.target.value)}
              placeholder="e.g. Blue gate"
              autoCapitalize="sentences"
              autoCorrect="on"
            />
          </label>
        )}
        {counted && (
          <label className="row field">
            <span className="title">Papers</span>
            <input
              value={p.qty}
              inputMode="numeric"
              pattern="[0-9]*"
              onChange={(e) => p.onQty(e.target.value)}
              placeholder="How many"
              aria-invalid={!!qtyProblem(p.qty)}
            />
          </label>
        )}
        <button className="row" onClick={() => p.onPlacing(!p.placing)} aria-pressed={p.placing}>
          <span className="icon-tint">
            <Icon name="pin" size={22} />
          </span>
          <span className="grow title">{p.placing ? 'Tap the map to place it' : 'Tap on the Map'}</span>
          {p.placing && (
            <span className="icon-tint">
              <Icon name="check" size={20} strokeWidth={2.6} />
            </span>
          )}
        </button>
        <button className="row" disabled={!p.canMark} onClick={p.onMarkHere}>
          <span className="icon-tint">
            <Icon name="navigation" size={22} />
          </span>
          <span className="grow title">Use My Current Location</span>
        </button>
      </div>

      {p.route.stops.length > 0 && (
        <>
          <div className="section-label">On your route</div>
          <ul className="group">
            {p.route.stops.map((s) => {
              const { sides, reasons, transitOnly, off, offM, far } = listed.get(s.id)!
              const unknown = sides.every((x) => x === null)
              // Why a no-throw house or an apartment block won't alert, on every pass or on some: in transit, or on the side that isn't thrown.
              const why = quietText(reasons, s.type)
              const quietAll = reasons.length > 0 && reasons.every((r) => r !== null)
              // An apartment block on no side thrown alerts on its first pass anyway, and is shown in orange: its side, or a stretch's, is likely wrong.
              const anyway = s.type === 'block' && quietAll
              return (
                <li className="row stop-row" key={s.id}>
                  <span className="dot" style={{ background: STOP_COLOR[s.type] }} />
                  <button className="grow rowbtn" onClick={() => p.onFocus(s)}>
                    <div className="title">{stopName(s)}</div>
                    {/* The address is under the name only when there is a name: with none, the address is the name. */}
                    {stopWhere(s) && <div className="sub">{stopWhere(s)}</div>}
                    <div className="sub">
                      {/* A bundle drop or apartment block with no amount, or a request with no note, says so, since its alert can't say what to do. */}
                      <span className={stopIncomplete(s) ? 'warn-text' : undefined}>{stopDetail(s)}</span> ·{' '}
                      {/* A house that is quiet is told so before it is told to be off the route: it can be a little further than the route's width and still be kept quiet. */}
                      {anyway ? <span className="warn-text">{why}</span> : quietAll ? why : off ? `off the route (${formatDistance(offM)})` : why ? `${sidesText(sides)}, ${why}` : sidesText(sides)}
                    </div>
                  </button>
                  {!far && (
                    <button
                      className="chip-btn"
                      data-warn={(unknown && !transitOnly) || (anyway && !transitOnly) || undefined}
                      aria-label={`Side of the road: ${sidesText(sides)}. Tap to change.`}
                      onClick={() => p.onPickSide(s.id)}
                    >
                      {unknown ? 'Set side' : SIDE_WORD[sides.find((x) => x) as RoadSide]}
                    </button>
                  )}
                  <button
                    className="icon-btn edit photo"
                    data-on={photoIds.has(s.id) || undefined}
                    aria-label={`${photoIds.has(s.id) ? 'Photo' : 'Add a photo'} of ${stopName(s)}, and Street View`}
                    onClick={() => setPicturing(s.id)}
                  >
                    <Icon name="camera" size={20} />
                  </button>
                  <button className="icon-btn edit" aria-label={`Edit ${stopName(s)}`} onClick={() => setEditing(s.id)}>
                    <Icon name="edit" size={20} />
                  </button>
                  <button className="icon-btn" aria-label={`Delete ${stopName(s)}`} onClick={() => p.onRemove(s.id)}>
                    <Icon name="trash" size={20} />
                  </button>
                </li>
              )
            })}
          </ul>
          {(quietCount > 0 || unthrownCount > 0) && <p className="footnote">{quietNote(quietCount, unthrownCount)}</p>}
          {unusual > 0 && p.onBlocksToUsual && (
            <button className="btn secondary block" onClick={p.onBlocksToUsual}>
              Set every apartment block to {USUAL_BLOCK_PAPERS} papers
            </button>
          )}
        </>
      )}

      {bundles.length > 1 && p.onBundleOrder && (
        <>
          <div className="section-label">Order of bundle drops</div>
          <BundleOrderEditor bundles={bundles} order={p.bundleOrder} onChange={p.onBundleOrder} />
        </>
      )}

      {p.route.points.length > 1 && (
        <button className="btn primary block" onClick={p.onNext}>
          Next: Name Sections
        </button>
      )}

      {editingStop && (
        <StopDialog
          key={editingStop.id}
          stop={editingStop}
          onSave={(change) => {
            p.onEdit(editingStop.id, change)
            setEditing(null)
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {/* On the page itself: in the sheet it would have only the sheet's height, which is too little for a photo and its buttons. */}
      {picturingStop && createPortal(<PhotoDialog key={picturingStop.id} stop={picturingStop} points={p.route.points} onClose={() => setPicturing(null)} />, document.body)}
    </>
  )
}
