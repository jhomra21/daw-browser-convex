import { usesZeroAwareLog, zeroAwareLogFraction, zeroAwareLogValue, ZERO_AWARE_LOG_FLOOR } from '@daw-browser/shared'
import { Show } from 'solid-js'
import { useMidiMapMode } from '~/context/midi-map-mode'
import { useSteppedValueControl } from '~/hooks/useSteppedValueControl'
import { parsePercentValue, parseTypedValue, unitFromValueLabel, useTypedValueDraft } from '~/hooks/typed-value-draft'
import { cn } from '~/lib/utils'

type KnobProps = {
  value: number
  min: number
  max: number
  step?: number
  size?: number
  label?: string
  visibleLabel?: string
  ariaLabel?: string
  valueLabel?: string
  resetValue?: number
  unit?: string
  // The value is a fraction shown as a percentage: typed entry reads 50 or 50% as 0.5.
  percent?: boolean
  parseValue?: (text: string) => number | null
  onValueDraftChange?: (draft: string | null | ((current: string | null) => string | null)) => void
  disabled?: boolean
  onValueChange: (value: number) => void
  logarithmic?: boolean
  zeroAwareLogarithmic?: boolean
  bipolar?: boolean
  automationRange?: { min: number; max: number }
  automated?: boolean
  onAutomationSelect?: () => void
  showValue?: boolean
  class?: string
}

const KNOB_ARC_PATH = 'M 23 75 A 35 35 0 1 1 77 75'
const KNOB_ARC_SWEEP_DEGREES = 260
const KNOB_ARC_START_DEGREES = -130
const KNOB_POINTER_END_Y = 18
const KNOB_CENTER_VALUE = 0
const DEFAULT_DRAG_TRAVERSAL_PIXELS = 240
const FINE_DRAG_MULTIPLIER = 0.1

const clampFraction = (value: number) => Math.max(0, Math.min(1, value))

export function valueToKnobFraction(
  value: number,
  min: number,
  max: number,
  logarithmic: boolean,
  zeroAwareLogarithmic = false,
  zeroFloor = ZERO_AWARE_LOG_FLOOR,
) {
  if (max === min) return 0

  if (logarithmic && zeroAwareLogarithmic && usesZeroAwareLog(min, max, zeroFloor)) {
    return clampFraction(zeroAwareLogFraction(value, max, zeroFloor))
  }

  if (logarithmic && min > 0 && max > 0 && value > 0) {
    const logMin = Math.log(min)
    const logMax = Math.log(max)

    return clampFraction((Math.log(value) - logMin) / (logMax - logMin))
  }

  return clampFraction((value - min) / (max - min))
}

export function knobValueFromDrag(
  startValue: number,
  deltaY: number,
  min: number,
  max: number,
  logarithmic: boolean,
  fine: boolean,
  zeroAwareLogarithmic = false,
  zeroFloor = ZERO_AWARE_LOG_FLOOR,
) {
  const deltaFraction = deltaY / DEFAULT_DRAG_TRAVERSAL_PIXELS * (fine ? FINE_DRAG_MULTIPLIER : 1)

  if (logarithmic && zeroAwareLogarithmic && usesZeroAwareLog(min, max, zeroFloor)) {
    const startFraction = valueToKnobFraction(startValue, min, max, true, true, zeroFloor)

    return zeroAwareLogValue(clampFraction(startFraction + deltaFraction), max, zeroFloor)
  }

  if (logarithmic && min > 0 && max > 0 && startValue > 0) {
    const startFraction = valueToKnobFraction(startValue, min, max, true)
    const fraction = clampFraction(startFraction + deltaFraction)

    return Math.exp(Math.log(min) + fraction * (Math.log(max) - Math.log(min)))
  }

  return startValue + deltaFraction * (max - min)
}

export default function Knob(props: KnobProps) {
  const mapMode = useMidiMapMode()
  let slider: HTMLDivElement | undefined
  const mapAssignable = () => mapMode.active() && props.onAutomationSelect !== undefined && !props.disabled
  const size = () => props.size ?? 36
  const step = () => props.step ?? 0.1
  const bipolar = () => props.bipolar ?? false

  const control = useSteppedValueControl({
    value: () => props.value,
    min: () => props.min,
    max: () => props.max,
    step,
    disabled: () => props.disabled ?? false,
    onValueChange: (value) => props.onValueChange(value),
    valueFromDrag: ({ startValue, startPosition, currentPosition, fine }) => {
      const deltaY = startPosition.y - currentPosition.y

      return knobValueFromDrag(
        startValue,
        deltaY,
        props.min,
        props.max,
        props.logarithmic ?? false,
        fine,
        props.zeroAwareLogarithmic ?? false,
      )
    },
  })

  const typedValue = useTypedValueDraft({
    parse: (text) => props.parseValue
      ? props.parseValue(text)
      : props.percent
        ? parsePercentValue(text, props)
        : parseTypedValue(text, { min: props.min, max: props.max, unit: props.unit ?? unitFromValueLabel(props.valueLabel) }),
    onCommit: control.commitTypedValue,
    onDraftChange: (draft) => props.onValueDraftChange?.(draft),
    disabled: () => (props.disabled ?? false) || mapMode.active(),
  })

  const visualValue = control.visualValue
  const displayValue = () => typedValue.draft() ?? props.valueLabel ?? formatValue()
  
  const getAngle = () => {
    return valueToArcFraction(visualValue()) * KNOB_ARC_SWEEP_DEGREES + KNOB_ARC_START_DEGREES
  }

  const valueToArcFraction = (value: number) => {
    return valueToKnobFraction(
      value,
      props.min,
      props.max,
      props.logarithmic ?? false,
      props.zeroAwareLogarithmic ?? false,
    )
  }

  const centerArcFraction = () => bipolar() ? valueToArcFraction(KNOB_CENTER_VALUE) : 0
  const fillArcFraction = () => valueToArcFraction(visualValue())

  const arcDashArray = () => {
    if (bipolar()) {
      const visible = Math.abs(fillArcFraction() - centerArcFraction()) * 100

      return `${visible} ${100 - visible}`
    }

    const visible = Math.max(0, Math.min(100, fillArcFraction() * 100))

    return `${visible} ${100 - visible}`
  }

  const arcDashOffset = () => {
    if (!bipolar()) return undefined
    const center = centerArcFraction() * 100
    const fill = fillArcFraction() * 100

    return `${fill < center ? -fill : -center}`
  }

  const automationArcDashArray = () => {
    const range = props.automationRange

    if (!range) return '0 100'
    const start = valueToArcFraction(Math.min(range.min, range.max)) * 100
    const end = valueToArcFraction(Math.max(range.min, range.max)) * 100
    const visible = Math.max(0, end - start)

    return `${visible} ${100 - visible}`
  }

  const automationArcDashOffset = () => {
    const range = props.automationRange

    if (!range) return '0'

    return `${-valueToArcFraction(Math.min(range.min, range.max)) * 100}`
  }

  const formatValue = () => {
    const unit = props.unit ?? ''
    const value = visualValue()
    
    if (bipolar() && value > 0) {
      return `+${value.toFixed(1)}${unit}`
    }
    
    return `${value.toFixed(1)}${unit}`
  }

  const handleDoubleClick = () => {
    if (props.disabled) return
    
    control.commitValue(props.resetValue ?? (bipolar() ? (props.min + props.max) / 2 : props.min))
  }

  return (
    <div class={cn('flex flex-col items-center gap-0.5', props.class)}>
      <Show when={props.label}>
        <div class="text-xs font-medium leading-none text-muted-foreground">{props.visibleLabel ?? props.label}</div>
      </Show>
      
      <div
        role="slider"
        tabindex={props.disabled ? undefined : 0}
        aria-label={props.ariaLabel ?? props.label ?? 'Knob'}
        aria-disabled={props.disabled === undefined ? undefined : props.disabled ? "true" : "false"}
        aria-valuemin={props.min}
        aria-valuemax={props.max}
        aria-valuenow={visualValue()}
        aria-valuetext={displayValue()}
        ref={(el) => (slider = el)}
        data-midi-map-assignable={mapAssignable() ? '' : undefined}
        data-midi-map-selected={mapAssignable() && mapMode.anchor() === slider ? '' : undefined}
        class={["relative select-none transition-transform duration-100", {
          'cursor-not-allowed opacity-50': props.disabled,
          'cursor-pointer': !props.disabled,
          'rounded-full ring-1 ring-cyan-400/70 data-[midi-map-selected]:bg-cyan-400/25 data-[midi-map-selected]:ring-2 data-[midi-map-selected]:ring-cyan-300': mapAssignable(),
        }]}
        style={{ 
          width: `${size() + 12}px`, 
          height: `${size() + 12}px`,
          padding: '6px',
          'user-select': 'none',
          '-webkit-user-select': 'none',
          'touch-action': 'none',
        }}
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
        onDblClick={handleDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
        onDragStart={(e) => e.preventDefault()}
      >
        <Show when={props.automated}>
          <span class="absolute right-0 top-0 z-10 h-2 w-2 rounded-full bg-red-500 shadow-[0_0_6px_rgba(239,68,68,0.75)]" />
        </Show>
        <svg
          class="absolute inset-1.5 h-full w-full"
          style={{ width: `${size()}px`, height: `${size()}px` }}
          viewBox="0 0 100 100"
          aria-hidden="true"
        >
          <path
            class="stroke-border"
            d={KNOB_ARC_PATH}
            fill="none"
            stroke-width="4"
            stroke-linecap="round"
            pathLength="100"
          />
          <Show when={props.automationRange}>
            <path
              class="stroke-red-500"
              d={KNOB_ARC_PATH}
              fill="none"
              stroke-width="7"
              stroke-linecap="round"
              pathLength="100"
              stroke-dasharray={automationArcDashArray()}
              stroke-dashoffset={automationArcDashOffset()}
            />
          </Show>
          
          <path
            class={{
              'stroke-sky-300': control.isDragging(),
              'stroke-cyan-400': !control.isDragging(),
            }}
            d={KNOB_ARC_PATH}
            fill="none"
            stroke-width="4"
            stroke-linecap="round"
            pathLength="100"
            stroke-dasharray={arcDashArray()}
            stroke-dashoffset={arcDashOffset()}
          />
          <line
            x1="50"
            y1="50"
            x2="50"
            y2={KNOB_POINTER_END_Y}
            class={{
              'stroke-sky-100': control.isDragging(),
              'stroke-foreground': !control.isDragging(),
            }}
            stroke-width="5"
            stroke-linecap="round"
            transform={`rotate(${getAngle()} 50 50)`}
          />
        </svg>
      </div>
      
      {props.showValue !== false && (
        <div
          class={["max-w-full w-full whitespace-nowrap text-center font-mono leading-none text-foreground transition-colors duration-150", {
            'text-[11px]': displayValue().length > 6,
            'text-xs': displayValue().length <= 6,
            // The typed text replaces the value until Enter, so mark it as an edit in progress.
            'underline decoration-primary underline-offset-2': typedValue.draft() !== null,
          }]}
          style={{ 'word-spacing': '-0.18em' }}
        >
          {displayValue()}
        </div>
      )}
    </div>
  )
}
