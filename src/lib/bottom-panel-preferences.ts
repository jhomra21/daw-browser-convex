import { createStoredValue } from '~/lib/stored-value'
import { FX_PANEL_HEIGHT_PX } from '~/lib/timeline-utils'

const BOTTOM_PANEL_MIN_HEIGHT_PX = 200
const BOTTOM_PANEL_HEIGHT_KEY_PREFIX = 'bottom-panel-height:'

export const clampBottomPanelHeight = (heightPx: number, viewportHeightPx: number) => {
  const safeHeightPx = Number.isFinite(heightPx) ? heightPx : FX_PANEL_HEIGHT_PX
  const maxHeight = Math.max(BOTTOM_PANEL_MIN_HEIGHT_PX, Math.floor(viewportHeightPx * 0.5))

  return Math.min(maxHeight, Math.max(BOTTOM_PANEL_MIN_HEIGHT_PX, Math.round(safeHeightPx)))
}

// The devices are laid out for FX_PANEL_HEIGHT_PX; only a window too short to spare it gets less, and then the panel scrolls them.
export const defaultBottomPanelHeight = (viewportHeightPx: number) => clampBottomPanelHeight(FX_PANEL_HEIGHT_PX, viewportHeightPx)

const bottomPanelHeight = createStoredValue<number>({
  key: (scopeId) => `${BOTTOM_PANEL_HEIGHT_KEY_PREFIX}${scopeId}`,
  // Unset reads as NaN, which the clamp turns into the window's default height.
  fallback: () => Number.NaN,
  parse: Number,
  serialize: String,
})

export const loadBottomPanelHeight = (scopeId: string, viewportHeightPx: number) => (
  clampBottomPanelHeight(bottomPanelHeight.read(scopeId), viewportHeightPx)
)

export const saveBottomPanelHeight = (scopeId: string, heightPx: number, viewportHeightPx: number) => {
  const clamped = clampBottomPanelHeight(heightPx, viewportHeightPx)

  bottomPanelHeight.write(scopeId, clamped)

  return clamped
}
