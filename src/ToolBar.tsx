import { Icon } from './Icon'

interface Props {
  /** What to do, in a few words (see `toolHint`). */
  hint: string
  /** While drawing: take back the last tap, or (`finding`) stop the road being looked up for it. */
  undo?: { finding: boolean; disabled: boolean; onClick: () => void }
  onDone: () => void
}

/**
 * The bar at the top of Setup's panel while a tool is in use (drawing the route, painting a side, placing a stop or adding a section): the tool's
 * one line and its Done button, with Undo while drawing. It stays when the panel is swiped down to just this bar, so the map gets the screen and
 * the tool can still be finished. The rest of the tool's controls are in the panel under it.
 */
export function ToolBar({ hint, undo, onDone }: Props) {
  return (
    <div className="tool-bar">
      <p className="tool-bar-hint" aria-live="polite">
        {hint}
      </p>
      {undo && (
        <button className="btn secondary small" disabled={undo.disabled} onClick={undo.onClick}>
          <Icon name={undo.finding ? 'x' : 'undo'} size={16} />
          {undo.finding ? 'Cancel' : 'Undo'}
        </button>
      )}
      <button className="btn primary small" onClick={onDone}>
        Done
      </button>
    </div>
  )
}
