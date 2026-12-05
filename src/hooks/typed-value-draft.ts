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

export function parseTypedValue(text: string, options: TypedValueOptions): number | null {
  const unit = options.unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const expression = new RegExp(`^([+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+))\\s*${unit ? `(?:${unit})?` : ''}$`)
  const match = expression.exec(text.trim())
  const value = match?.[1] === undefined ? Number.NaN : Number(match[1])

  if (!Number.isFinite(value)) return null

  return Math.max(options.min, Math.min(options.max, value))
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
      const value = options.parse(draft() ?? '')

      if (value !== null) options.onCommit(value)
      updateDraft(null)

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
    onBlur: () => updateDraft(null),
    onKeyDown,
  }
}
