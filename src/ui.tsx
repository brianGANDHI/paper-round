import { useRef, type ReactNode, type Ref } from 'react'
import { Icon } from './Icon'
import { nextSheetSize, SHEET_SIZES, SWIPE_PX, tapGrows, type SheetSize } from './setupView'

interface SegmentedProps<T extends string> {
  value: T
  options: { value: T; label: ReactNode; ariaLabel?: string }[]
  onChange: (value: T) => void
  /** Describes the control to screen readers. */
  label: string
  /** Use tab semantics when the control switches between pages of content. */
  tabs?: boolean
}

/** iOS-style segmented control: a grey track with a raised thumb under the chosen option. */
export function Segmented<T extends string>({ value, options, onChange, label, tabs }: SegmentedProps<T>) {
  return (
    <div className={options.length > 3 ? 'segmented many' : 'segmented'} role={tabs ? 'tablist' : 'group'} aria-label={label}>
      {options.map((o) => {
        const on = value === o.value
        return (
          <button
            key={o.value}
            type="button"
            role={tabs ? 'tab' : undefined}
            aria-selected={tabs ? on : undefined}
            aria-pressed={tabs ? undefined : on}
            aria-label={o.ariaLabel}
            data-on={on || undefined}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )
}

interface SheetProps {
  /** How tall it is: just the grabber and the header (`peek`), medium (`half`) or tall (`full`). */
  size: SheetSize
  onSizeChange: (size: SheetSize) => void
  /** The sizes it can be, smallest first: all three unless said. */
  sizes?: readonly SheetSize[]
  /** A swipe up or down on the header moves the sheet too, as on the grabber. A tap there is left to the header's own buttons. */
  dragHeader?: boolean
  /** Shorter at its medium size, to leave more of the map visible while editing it. */
  compact?: boolean
  /** Stays put while the body scrolls, and is all that shows of the sheet besides the grabber when it is at `peek`. */
  header?: ReactNode
  /** The sheet itself, for measuring how much of the map it covers. */
  sheetRef?: Ref<HTMLElement>
  children: ReactNode
}

/**
 * A bottom sheet over the map. Swipe the grabber (or, with `dragHeader`, the header) up or down to go one size up or down, or tap the grabber:
 * from the smallest size that is one size up, and from any other one down (see `nextSheetSize`). At `peek` the body is hidden but kept, so
 * what is typed in it stays.
 */
export function Sheet({ size, onSizeChange, sizes = SHEET_SIZES, dragHeader = false, compact, header, sheetRef, children }: SheetProps) {
  const startY = useRef<number | null>(null)
  const headY = useRef<number | null>(null)
  /** The last touch of the header was a swipe, so a click that comes of it is not a tap on one of its buttons. */
  const swiped = useRef(false)
  const grows = tapGrows(size, sizes)
  const tap = () => onSizeChange(nextSheetSize(size, 0, sizes))

  return (
    <section ref={sheetRef} className={`sheet${compact ? ' compact' : ''}${size === 'full' ? ' expanded' : ''}${size === 'peek' ? ' peek' : ''}`}>
      <button
        className="sheet-grab"
        aria-label={grows ? 'Show more' : 'Show less'}
        aria-expanded={!grows}
        onPointerDown={(e) => {
          startY.current = e.clientY
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerUp={(e) => {
          const dy = e.clientY - (startY.current ?? e.clientY)
          startY.current = null
          onSizeChange(nextSheetSize(size, dy, sizes))
        }}
        onPointerCancel={() => {
          startY.current = null
        }}
        // Pointer taps are handled above; a click with no pointer is the keyboard.
        onClick={(e) => {
          if (e.detail === 0) tap()
        }}
      >
        <span />
      </button>
      {header &&
        (dragHeader ? (
          <div
            className="sheet-head drag"
            onPointerDown={(e) => {
              headY.current = e.clientY
              swiped.current = false
            }}
            onPointerUp={(e) => {
              if (headY.current === null) return
              const dy = e.clientY - headY.current
              headY.current = null
              // Anything shorter is a tap, for the button under it.
              if (Math.abs(dy) <= SWIPE_PX) return
              swiped.current = true
              onSizeChange(nextSheetSize(size, dy, sizes))
            }}
            onPointerCancel={() => {
              headY.current = null
            }}
            onClickCapture={(e) => {
              if (!swiped.current) return
              swiped.current = false
              e.preventDefault()
              e.stopPropagation()
            }}
          >
            {header}
          </div>
        ) : (
          <div className="sheet-head">{header}</div>
        ))}
      <div className="sheet-body">{children}</div>
    </section>
  )
}

/** The route in use. Tapping it opens the list of routes to change it. */
export function RouteChip({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button className="route-chip" onClick={onClick} aria-label={`Route: ${name}. Tap to change route`}>
      <span>{name}</span>
      <Icon name="chevron-right" size={16} strokeWidth={2.4} />
    </button>
  )
}

export function Banner({ kind = 'info', children }: { kind?: 'info' | 'warn'; children: ReactNode }) {
  return (
    <p className={`banner ${kind}`} role="status">
      <Icon name={kind === 'warn' ? 'alert' : 'info'} size={18} />
      <span>{children}</span>
    </p>
  )
}

/** Shown where a screen has nothing to work with yet. */
export function Empty({ icon, title, children, action }: { icon: ReactNode; title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  )
}
