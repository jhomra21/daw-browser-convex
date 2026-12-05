import type { Component } from 'solid-js'
import { Button } from '~/components/ui/button'
import type { TransportControlsProps } from '~/hooks/transport-types'

const Chevron: Component<{ direction: 'previous' | 'next' }> = (props) => (
  <svg viewBox="0 0 20 20" class="h-4 w-4" aria-hidden="true">
    <path
      d={props.direction === 'previous' ? 'M12 4 6 10l6 6' : 'M8 4l6 6-6 6'}
      fill="none"
      stroke="currentColor"
      stroke-width="2"
    />
  </svg>
)

const navigationClass = 'h-7 w-7 text-muted-foreground hover:bg-timeline-surface-muted hover:text-foreground'

// Live's locator controls: Set Locator (Delete Locator while the playhead sits on one) with Previous and Next beside it.
// Viewers can still jump; only the edit is closed to them.
export const LocatorTransportButtons: Component<{ locators: TransportControlsProps['locators'] }> = (props) => (
  <div role="group" aria-label="Locators" class="flex items-center gap-0.5">
    <Button
      variant="ghost"
      size="sm"
      disabled={!props.locators.canEdit}
      aria-label={props.locators.atPlayhead ? 'Delete locator' : 'Set locator'}
      class="h-7 px-2 text-xs text-muted-foreground hover:bg-timeline-surface-muted hover:text-foreground"
      onClick={() => props.locators.atPlayhead ? props.locators.onDelete() : props.locators.onSet()}
    >
      {props.locators.atPlayhead ? 'Delete' : 'Set'}
    </Button>
    <Button variant="ghost" size="icon" aria-label="Previous locator" class={navigationClass} onClick={props.locators.onPrevious}>
      <Chevron direction="previous" />
    </Button>
    <Button variant="ghost" size="icon" aria-label="Next locator" class={navigationClass} onClick={props.locators.onNext}>
      <Chevron direction="next" />
    </Button>
  </div>
)
