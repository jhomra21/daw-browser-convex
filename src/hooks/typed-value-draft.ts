import { createSignal } from 'solid-js'

type TypedValueOptions = {
  min: number
  max: number
  unit: string
}

type UseTypedValueDraftOptions = {
  parse: (text: string) => number | null
  onCommit: (value: number) => void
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

export function useTypedValueDraft(options: UseTypedValueDraftOptions) {
  const [draft, setDraft] = createSignal<string | null>(null)

  const onKeyDown = (event: KeyboardEvent) => {
    if (options.disabled?.() || event.metaKey || event.ctrlKey || event.altKey) return false

    if (/^(?:[\d.+%-]|[A-Za-z])$/.test(event.key)) {
      event.preventDefault()
      setDraft((current) => (current ?? '') + event.key)

      return true
    }

    if (draft() === null) return false

    if (event.key === 'Backspace') {
      event.preventDefault()
      setDraft((current) => current?.slice(0, -1) ?? null)

      return true
    }

    if (event.key === 'Enter') {
      event.preventDefault()
      const value = options.parse(draft() ?? '')

      if (value !== null) options.onCommit(value)
      setDraft(null)

      return true
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      setDraft(null)

      return true
    }

    return false
  }

  return {
    draft,
    onBlur: () => setDraft(null),
    onKeyDown,
  }
}
