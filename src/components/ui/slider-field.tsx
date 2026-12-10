import { Show } from 'solid-js'
import { useMidiMapMode } from '~/context/midi-map-mode'
import { useSteppedValueControl } from '~/hooks/useSteppedValueControl'
import { parseTypedValue, unitFromValueLabel, useTypedValueDraft } from '~/hooks/typed-value-draft'
import { cn } from '~/lib/utils'
import { knobValueFromDrag, valueToKnobFraction } from './knob'

type SliderFieldProps = {
  value: number
  min: number
  max: number
  step: number
  // The value the fill grows from: min for a level, 0 for a pan.
  fillFrom: number
  valueLabel: string
  // A short name shown at the field's left edge, like a send's letter.
  prefix?: string
  ariaLabel: string
  title?: string
  resetValue: number
  parseValue?: (text: string) => number | null
  disabled: boolean
  automated?: boolean
  automationRange?: { min: number; max: number }
  onAutomationSelect?: () => void
  onValueChange: (value: number) => void
}

// The field covers its range in 120 px of drag, horizontal or vertical (up is more), where a knob takes 240 px.
const FIELD_DRAG_GAIN = 2

// Ableton's arrangement-header slider: a rectangular box showing the value as text over a fill bar. It takes the knob's
// gestures (drag, Shift for fine, arrows, wheel, typing, double-click reset) from the same controls the knob uses.
export default function SliderField(props: SliderFieldProps) {
  const mapMode = useMidiMapMode()
  let field: HTMLDivElement | undefined
  const mapAssignable = () => mapMode.active() && props.onAutomationSelect !== undefined && !props.disabled
  const fraction = (value: number) => valueToKnobFraction(value, props.min, props.max, false)

  const control = useSteppedValueControl({
    value: () => props.value,
    min: () => props.min,
    max: () => props.max,
    step: () => props.step,
    disabled: () => props.disabled,
    onValueChange: (value) => props.onValueChange(value),
    valueFromDrag: ({ startValue, startPosition, currentPosition, fine }) => knobValueFromDrag(
      startValue,
      (currentPosition.x - startPosition.x + startPosition.y - currentPosition.y) * FIELD_DRAG_GAIN,
      props.min,
      props.max,
      false,
      fine,
    ),
  })

  const typedValue = useTypedValueDraft({
    parse: (text) => props.parseValue
      ? props.parseValue(text)
      : parseTypedValue(text, { min: props.min, max: props.max, unit: unitFromValueLabel(props.valueLabel) }),
    onCommit: control.commitTypedValue,
    disabled: () => props.disabled || mapMode.active(),
  })

  const displayValue = () => typedValue.draft() ?? props.valueLabel
  const fillStart = () => Math.min(fraction(props.fillFrom), fraction(control.visualValue()))
  const fillEnd = () => Math.max(fraction(props.fillFrom), fraction(control.visualValue()))

  return (
    <div
      role="slider"
      tabindex={props.disabled ? undefined : 0}
      title={props.title}
      aria-label={props.ariaLabel}
      aria-disabled={props.disabled ? 'true' : 'false'}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      aria-valuenow={control.visualValue()}
      aria-valuetext={displayValue()}
      ref={(el) => (field = el)}
      data-midi-map-assignable={mapAssignable() ? '' : undefined}
      data-midi-map-selected={mapAssignable() && mapMode.anchor() === field ? '' : undefined}
      class={cn(
        'relative flex h-5 w-14 shrink-0 select-none items-center justify-center overflow-hidden border-[0.5px] border-border bg-timeline-background text-xs tabular-nums leading-none text-foreground touch-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary',
        props.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        mapAssignable() && 'ring-1 ring-cyan-400/70 data-[midi-map-selected]:ring-2 data-[midi-map-selected]:ring-cyan-300',
        typedValue.draft() !== null && 'underline decoration-primary underline-offset-2',
      )}
      onPointerDown={(event) => {
        if (props.disabled) return
        event.currentTarget.focus({ preventScroll: true })
        props.onAutomationSelect?.()

        if (mapAssignable()) return mapMode.setAnchor(event.currentTarget)
        control.onPointerDown(event)
      }}
      onKeyDown={(event) => {
        if (!typedValue.onKeyDown(event)) control.handleKeyDown(event)
      }}
      onKeyUp={control.handleKeyUp}
      onBlur={() => {
        typedValue.onBlur()
        control.handleBlur()
      }}
      onWheel={control.handleWheel}
      onDblClick={() => {
        if (!props.disabled) control.commitValue(props.resetValue)
      }}
      onContextMenu={(event) => event.preventDefault()}
      onDragStart={(event) => event.preventDefault()}
    >
      <span
        data-slider-fill
        class="pointer-events-none absolute inset-y-0 bg-primary/35"
        style={{ left: `${fillStart() * 100}%`, width: `${(fillEnd() - fillStart()) * 100}%` }}
        aria-hidden="true"
      />
      <Show when={props.automationRange}>
        {(range) => (
          <span
            class="pointer-events-none absolute top-0 h-[3px] bg-automation"
            style={{
              left: `${fraction(Math.min(range().min, range().max)) * 100}%`,
              width: `${(fraction(Math.max(range().min, range().max)) - fraction(Math.min(range().min, range().max))) * 100}%`,
            }}
            aria-hidden="true"
          />
        )}
      </Show>
      <Show when={props.automated}>
        <span class="pointer-events-none absolute right-0 top-0 z-10 h-2 w-2 rounded-full bg-red-500" aria-hidden="true" />
      </Show>
      <Show when={props.prefix}>
        <span class="pointer-events-none absolute inset-y-0 left-1 z-10 flex items-center text-muted-foreground" aria-hidden="true">{props.prefix}</span>
      </Show>
      <output class="pointer-events-none relative z-10 whitespace-nowrap" aria-hidden="true">{displayValue()}</output>
    </div>
  )
}
