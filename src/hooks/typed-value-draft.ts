import { createSignal } from 'solid-js'

type TypedValueOptions = {
  min: number
  max: number
  unit: string
}

type UseTypedValueDraftOptions = {
  parse: (text: string) => number | null
  onCommit: (value: number) => void
  onDraftChange?: (draft: string | null | ((current: string | null) => string | null)) => void
  disabled?: () => boolean
}

// What a typed time unit is worth in the knob's own time unit.
const timeUnitFactor = (knobUnit: string, typedUnit: string) => {
  if (knobUnit === 'ms' && typedUnit === 's') return 1000

  return knobUnit === 's' && typedUnit === 'ms' ? 0.001 : undefined
}

// A number with an optional k (x1000, for knobs in Hz or without a unit) and an optional unit: the knob's own, or s/ms on a time knob.
export function parseTypedValue(text: string, options: TypedValueOptions): number | null {
  const match = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*(k?)\s*([a-z%]*)$/i.exec(text.trim())

  if (!match) return null
  const [, digits = '', kilo, suffix = ''] = match
  const unit = options.unit.toLowerCase()
  const kiloAllowed = unit === '' || unit === 'hz'

  if (kilo && !kiloAllowed) return null
  const typedUnit = suffix.toLowerCase()
  const unitFactor = typedUnit === '' || typedUnit === unit ? 1 : timeUnitFactor(unit, typedUnit)

  if (unitFactor === undefined) return null
  const value = Number(digits) * (kilo ? 1000 : 1) * unitFactor

  if (!Number.isFinite(value)) return null

  return Math.max(options.min, Math.min(options.max, value))
}

// The unit a knob's value label ends in, when it names the knob's own unit: Hz labels switch to kHz, dB labels do not change.
// Time labels switch between ms and s whatever the knob stores, so they name no unit.
export const unitFromValueLabel = (label: string | undefined) => {
  if (/hz$/i.test(label ?? '')) return 'Hz'

  return /db$/i.test(label ?? '') ? 'dB' : ''
}

// A fraction shown as a percentage: "50", "50%" and "50 %" all mean 0.5.
export function parsePercentValue(text: string, range: { min: number, max: number }): number | null {
  const percent = parseTypedValue(text, { min: range.min * 100, max: range.max * 100, unit: '%' })

  return percent === null ? null : percent / 100
}

export function useTypedValueDraft(options: UseTypedValueDraftOptions) {
  const [draft, setDraft] = createSignal<string | null>(null)

  const updateDraft = (value: string | null) => {
    setDraft(value)
    options.onDraftChange?.(value)
  }

  const commitDraft = () => {
    const value = options.parse(draft() ?? '')

    if (value !== null) options.onCommit(value)
    updateDraft(null)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (options.disabled?.() || event.metaKey || event.ctrlKey || event.altKey) return false

    if (/^(?:[\d.+% -]|[A-Za-z])$/.test(event.key)) {
      event.preventDefault()
      const append = (current: string | null) => (current ?? '') + event.key
      setDraft(append)
      options.onDraftChange?.(append)

      return true
    }

    if (draft() === null) return false

    if (event.key === 'Backspace') {
      event.preventDefault()
      const removeLast = (current: string | null) => current?.slice(0, -1) ?? null
      setDraft(removeLast)
      options.onDraftChange?.(removeLast)

      return true
    }

    if (event.key === 'Enter') {
      event.preventDefault()
      commitDraft()

      return true
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      updateDraft(null)

      return true
    }

    return false
  }

  return {
    draft,
    // Leaving the control by Tab or a click commits what was typed, as Ableton does; Escape is the way to discard.
    onBlur: () => {
      if (draft() !== null) commitDraft()
    },
    onKeyDown,
  }
}
